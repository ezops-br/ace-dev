import { spawn } from "node:child_process";
import { lstat, readFile, readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { EngineStatus } from "../../identity/domain/engine.js";
import type { EngineChecks, McpConfigs } from "../application/ports.js";
import { type BaseEntry, checkEnv, isAbsent, isQualified, onlyAce, profileNameOf, unexpectedInBase } from "../domain/codex.js";
import { CHECK_TIMEOUT_MS, type CheckAnswer, STATUS_COMMANDS, STATUS_OF, codexStatus } from "../domain/engine.js";

/** More output than a status command gives: the answer is not one to read. */
const MAX_OUTPUT = 64 * 1024;

/**
 * Runs one status command, with no shell and no input, for at most `timeoutMs`: then it is killed
 * and gives no answer at once, even if a program it started still holds its output open. Its
 * output stays here.
 */
function answerOf(program: string, args: string[], timeoutMs: number, env?: NodeJS.ProcessEnv): Promise<CheckAnswer> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let done = false;
    const child = spawn(program, args, { stdio: ["ignore", "pipe", "pipe"], env });
    const finish = (answer: CheckAnswer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (answer.kind !== "exited") child.kill("SIGKILL");
      resolve(answer);
    };
    const timer = setTimeout(() => finish({ kind: "no_answer" }), timeoutMs);
    const read = (add: (text: string) => void) => (chunk: Buffer) => {
      add(chunk.toString("utf8"));
      if (stdout.length + stderr.length > MAX_OUTPUT) finish({ kind: "no_answer" });
    };
    child.stdout.on("data", read((text) => (stdout += text)));
    child.stderr.on("data", read((text) => (stderr += text)));
    child.on("error", (error: NodeJS.ErrnoException) => finish(error.code === "ENOENT" ? { kind: "missing" } : { kind: "no_answer" }));
    child.on("close", (code) => finish({ kind: "exited", code, stdout, stderr }));
  });
}

/** The entries of a folder. A link is "other": never followed. */
async function entriesOf(folder: string): Promise<BaseEntry[]> {
  return (await readdir(folder, { withFileTypes: true })).map((entry) => ({
    name: entry.name,
    kind: entry.isFile() ? "file" : entry.isDirectory() ? "folder" : "other",
  }));
}

/** The entries at the top of the base and in its skills folder, and the text of its config.toml. */
async function baseOf(base: string): Promise<{ entries: BaseEntry[]; skills: BaseEntry[]; config: string | null }> {
  const entries = await entriesOf(base);
  const kindOf = (name: string) => entries.find((entry) => entry.name === name)?.kind;
  return {
    entries,
    skills: kindOf("skills") === "folder" ? await entriesOf(join(base, "skills")) : [],
    config: kindOf("config.toml") === "file" ? await readFile(join(base, "config.toml"), "utf8") : null,
  };
}

/** What the Codex check needs: the private base, the qualified versions, the admin policy files, and the profile writer of the runs. */
export type CodexSetup = { base: string; qualified: readonly string[]; managed: readonly string[]; profiles: McpConfigs };

/** The token of the profile the check lists the servers with: not a token of any run. */
const CHECK_TOKEN = "no-token-engine-check";

/**
 * Codex is ready only when each of these holds, checked in this order without asking Codex to do
 * any work, with CODEX_HOME set to the base the runs use (never the daemon's own) and no other
 * variable of the daemon but HOME and PATH: its version is qualified; no admin policy is, or may
 * be, on this computer; the base is private and holds only what Codex and ACE make there; it is
 * signed in there; and with a run's profile it lists ACE's server and no other. No output of a
 * command leaves this function.
 */
async function codexCheck(codex: CodexSetup, program: string, timeoutMs: number): Promise<EngineStatus> {
  const env = checkEnv(process.env, codex.base);
  const ask = (args: string[]) => answerOf(program, args, timeoutMs, env);
  const version = await ask(["--version"]);
  if (version.kind === "missing") return "missing";
  if (version.kind !== "exited" || version.code !== 0 || !isQualified(version.stdout, codex.qualified)) return "unknown";
  const absent = await Promise.all(codex.managed.map((path) =>
    lstat(path).then(() => false, (error: NodeJS.ErrnoException) => isAbsent(error.code))));
  if (absent.includes(false)) return "unknown";
  // The profile is written the way a run's is, so the base is made and checked the same way.
  let profile: string;
  try {
    profile = await codex.profiles.write("codex", CHECK_TOKEN, []);
  } catch {
    return "unknown";
  }
  try {
    const base = await baseOf(codex.base);
    if (unexpectedInBase(base.entries, base.skills, base.config).length > 0) return "unknown";
    const login = codexStatus(await ask(STATUS_COMMANDS.codex));
    if (login !== "ready") return login;
    const listed = await ask(["--profile", String(profileNameOf(basename(profile))), "mcp", "list", "--json"]);
    return listed.kind === "exited" && listed.code === 0 && onlyAce(listed.stdout) ? "ready" : "unknown";
  } catch {
    return "unknown";
  } finally {
    // It holds no token of a run: a file left here goes with the leftovers when the daemon starts again.
    await codex.profiles.remove(profile).catch(() => {});
  }
}

/**
 * Herdr terminals use the core's environment, which can differ from the daemon's. Ask that same
 * core to run the status command, without a terminal, in the user's home outside any project.
 * Plain hc exec preserves the program's output and exit code. No credential goes in its arguments.
 */
async function claudeCheck(core: string, home: string, timeoutMs: number): Promise<CheckAnswer> {
  const seconds = Math.ceil(timeoutMs / 1000);
  const answer = await answerOf(core, [
    "exec", "--cwd", home, "--timeout", String(seconds), "--", "claude", ...STATUS_COMMANDS.claude,
  ], timeoutMs);
  // A missing core or an unsupported exec command tells us nothing about Claude's installation.
  if (answer.kind !== "exited") return { kind: "no_answer" };
  if (answer.code === 1 && !answer.stdout) {
    try {
      const error = JSON.parse(answer.stderr)?.error;
      if (error?.kind === "spawn_failed" && error.message?.endsWith("(os error 2)")) return { kind: "missing" };
    } catch {
      // Unrecognized core errors leave the status unknown.
    }
  }
  return answer;
}

export function localEngineChecks(
  codex: CodexSetup,
  { core, home, codexProgram = "codex" }: { core: string; home: string; codexProgram?: string },
  timeoutMs = CHECK_TIMEOUT_MS,
): EngineChecks {
  return {
    check: async (engine) => engine === "codex"
      ? codexCheck(codex, codexProgram, timeoutMs)
      : STATUS_OF[engine](await claudeCheck(core, home, timeoutMs)),
  };
}
