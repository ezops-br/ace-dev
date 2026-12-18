import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { z } from "zod";
import type { PlanningHarness } from "../application/ports.js";
import { PlanningError, planningResult, type PlanningClaim } from "../domain/planning.js";

// A CLI missing a restriction fails closed.
// Claude Code 2.1.339 loads these user-scope plugins from its own binary even with an empty HOME,
// and lists them in system/init. No flag turns them off; the flag settings can. A version with
// another built-in plugin lists it, and the init check fails closed. The managed, locked security
// plugin enforces the organization's policy, so it is never turned off here.
const builtinPlugins = ["agents-md", "telemetry", "privacy", "plugin-authoring", "verbs", "you-should-know"]
  .map((name) => `cc-plugin-${name}@builtin`);
const planningSettings = JSON.stringify({
  disableAllHooks: true,
  forceLoginMethod: "claudeai",
  enabledPlugins: Object.fromEntries(builtinPlugins.map((plugin) => [plugin, false])),
});
const planningArgs = [
  "--safe-mode", "--restricted", "--setting-sources", "", "--settings", planningSettings,
  "--tools", "", "--disallowedTools", "*", "--permission-mode", "dontAsk", "--permission-prompts", "none",
  "--disable-slash-commands", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
  "--no-chrome", "--no-session-persistence",
  "--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
  "--max-turns", "1", "--system-prompt",
] as const;

// Only the flag settings may affect this process. Unknown effective settings fail closed.
const settingsReply = z.object({
  served_settings_state: z.literal("ok"),
  applied: z.object({
    apiProvider: z.literal("firstParty"), model: z.string().optional(), effort: z.string().optional(),
    advisor: z.null().optional(), ultracode: z.boolean().optional(), ultracodeRequested: z.boolean().optional(),
    ultracodeAvailable: z.boolean().optional(), ultrathinkAvailable: z.boolean().optional(),
    outsideFileToolReadsBlocked: z.boolean().optional(), outsideFileToolWritesBlocked: z.boolean().optional(),
    outsideBlocksCountLaunchFoldersOnly: z.boolean().optional(), launchEnvLeftOwnFilesInPlace: z.boolean().optional(),
  }).strict(),
  sources: z.tuple([z.object({ source: z.literal("flagSettings") })]),
  effective: z.object({
    disableAllHooks: z.literal(true),
    forceLoginMethod: z.literal("claudeai"),
    enabledPlugins: z.record(z.string(), z.literal(false)).optional(),
    permissions: z.object({ allow: z.tuple([]).optional() }).strict().optional(),
  }).strict(),
});

/** Resolve the locally installed executable before dropping the operator's environment. */
async function executable(searchPath: string): Promise<string> {
  for (const directory of searchPath.split(delimiter).filter(isAbsolute)) {
    const path = join(directory, "claude");
    try {
      await access(path, constants.X_OK);
      return await realpath(path);
    } catch { /* Try the next installation on this computer. */ }
  }
  throw new PlanningError("agent_failed");
}

type Account = { homedir: string; username: string };
type Session = { binary: string; cwd: string; env: NodeJS.ProcessEnv; ownerHome: string };
type Prompt = { system: string; input: string; image?: string };

const ownerStatus = z.object({
  loggedIn: z.literal(true), authMethod: z.literal("claude.ai"), apiProvider: z.literal("firstParty"),
  email: z.string().min(1), orgId: z.string().min(1), orgName: z.string(),
  storedClaudeAiLogin: z.literal(true), storedLoginOrganizationUuid: z.string().min(1),
  subscriptionType: z.string().min(1), planTier: z.string().min(1),
  analyticsDisabled: z.boolean(), consoleProfileSignInOffered: z.boolean(), loginExpiresAt: z.string(),
  projectsDirectory: z.string(), configDirectory: z.string(),
}).strict();

// Native macOS can omit email while discovering the account. Wait for a provable match.
const macAccount = z.object({ email: z.string().min(1), apiProvider: z.literal("firstParty"), subscriptionType: z.string().min(1) }).strict();
// plugins is the exact init inventory of the pair. The Team row was qualified once, on 2.1.339.
type Qualification = { platform: NodeJS.Platform; ownerTier: string; childTier: string; account: z.ZodType; plugins: readonly string[] };
const qualifiedPairs: readonly Qualification[] = [
  { platform: "darwin", ownerTier: "team", childTier: "Claude Team", account: macAccount, plugins: ["cc-plugin-sec-default@builtin"] },
];

function changesProvider(env: NodeJS.ProcessEnv): boolean {
  return Object.keys(env).some(name =>
    /^(HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NODE_EXTRA_CA_CERTS)$/i.test(name) ||
    /^(ANTHROPIC_(.*API_KEY|.*AUTH_TOKEN|.*BASE_URL|CUSTOM_HEADERS|.*MODEL)|CLAUDE_CONFIG_DIR|CLAUDE_CODE_(USE_.*|PROVIDER_MANAGED_BY_HOST|SIMPLE|OAUTH_TOKEN.*|.*API_KEY.*|.*BASE_URL|.*AUTH_TOKEN))$/.test(name));
}

async function withSession<T>(environment: NodeJS.ProcessEnv, account: Account, platform: NodeJS.Platform,
  disable: () => void, use: (session: Session) => Promise<T>): Promise<T> {
  if (changesProvider(environment)) throw new PlanningError("agent_failed");
  const binary = await executable(environment.PATH ?? "");
  const root = await mkdtemp(join(tmpdir(), "ace-planning-"));
  const home = join(root, "home");
  let credentialLink: string | undefined;
  try {
    const cwd = join(root, "work");
    await mkdir(cwd);
    await mkdir(home);
    if (platform === "darwin") {
      await mkdir(join(home, "Library"));
      await symlink(join(account.homedir, "Library", "Keychains"), join(home, "Library", "Keychains"));
    } else if (platform === "linux") {
      await mkdir(join(home, ".claude"));
      const link = join(home, ".claude", ".credentials.json");
      await symlink(join(account.homedir, ".claude", ".credentials.json"), link);
      credentialLink = link;
    } else throw new PlanningError("agent_failed");
    const env = {
      HOME: home, USER: account.username, TMPDIR: root,
      PATH: ["/usr/bin", "/bin", dirname(process.execPath)].join(delimiter),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: "1", CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: "1",
    };
    return await use({ binary, cwd, env, ownerHome: account.homedir });
  } finally {
    const replaced = credentialLink && !(await lstat(credentialLink).catch(() => null))?.isSymbolicLink();
    if (replaced) {
      disable();
      console.log("Planning unavailable: native login link replaced");
    }
    await rm(root, { recursive: true, force: true });
    if (replaced) throw new PlanningError("agent_failed");
  }
}

/** Verify the effective policy, login and MCP connections in this exact process before releasing private input. */
async function run(session: Session, signal: AbortSignal, pairs: readonly Qualification[], prompt?: Prompt): Promise<string | null> {
  const command = promisify(execFile)(session.binary, ["--setting-sources", "user", "auth", "status", "--json"], {
    cwd: session.cwd, env: { ...session.env, HOME: session.ownerHome }, signal, killSignal: "SIGKILL", maxBuffer: 32_768,
  });
  const closed = new Promise<void>(resolve => command.child.once("close", () => resolve()));
  const status = await command.finally(() => closed);
  const login = ownerStatus.parse(JSON.parse(status.stdout));
  if (login.orgId !== login.storedLoginOrganizationUuid) throw new PlanningError("agent_failed");
  if (!pairs.some(pair => pair.ownerTier === login.subscriptionType)) throw new PlanningError("agent_failed");
  return new Promise((resolve, reject) => {
    const pending = new Set(["initialize", "get_settings", "mcp_status"]);
    let failure: PlanningError | null = null;
    let result: string | null = null;
    let toolsChecked = false;
    let row: Qualification | undefined;
    const child = spawn(session.binary, [...planningArgs, prompt?.system ?? "Check local planning availability."], {
      cwd: session.cwd, env: session.env, signal, killSignal: "SIGKILL",
    });
    child.on("error", () => { failure ??= new PlanningError("agent_failed"); });
    // Abort emits "error" before the OS has reaped the child. Remove its private home only after close.
    child.once("close", (code) => {
      if (failure) reject(failure);
      else if (code !== 0 || pending.size) reject(new PlanningError("agent_failed"));
      else if (prompt && result === null) reject(new PlanningError("invalid_output"));
      else resolve(result);
    });
    const refuse = (reason: "agent_failed" | "invalid_output") => {
      failure = new PlanningError(reason);
      child.kill("SIGKILL");
    };
    child.stdin.on("error", () => {});
    child.stderr.resume(); // Diagnostics may contain private data.
    let bytes = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 4 * 1024 * 1024 && !failure) refuse("invalid_output");
    });
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (failure || signal.aborted) return;
      try {
        const msg = JSON.parse(line);
        if (result !== null && ["assistant", "result"].includes(msg.type)) return refuse("agent_failed");
        if (msg.type === "control_response") {
          const reply = msg.response;
          const id = reply.request_id;
          if (!pending.has(id) || reply.subtype !== "success") return refuse("agent_failed");
          const info = reply.response;
          if (id === "initialize") {
            const account = info.account;
            row = pairs.find(pair => pair.ownerTier === login.subscriptionType &&
              pair.childTier === account?.subscriptionType && pair.account.safeParse(account).success);
            if (info.current_permission_mode !== "dontAsk" || !row ||
                account.email !== login.email || (account.orgId !== undefined && account.orgId !== login.orgId)) {
              return refuse("agent_failed");
            }
          }
          // Managed hooks survive --safe-mode and user-level disableAllHooks. Unknown sources fail closed.
          if (id === "get_settings" && !settingsReply.safeParse(info).success) {
            return refuse("agent_failed");
          }
          if (id === "mcp_status" && (!Array.isArray(info.mcpServers) || info.mcpServers.length)) return refuse("agent_failed");
          pending.delete(id);
          if (!pending.size) {
            const content = prompt?.image ? [
              { type: "text", text: prompt.input },
              { type: "image", source: { type: "base64", media_type: "image/png", data: prompt.image } },
            ] : prompt?.input;
            const message = { type: "user", message: { role: "user", content } };
            child.stdin.end(prompt ? JSON.stringify(message) + "\n" : undefined);
          }
        } else if (msg.type === "system" && msg.subtype === "init") {
          const sources: unknown[] | null = Array.isArray(msg.plugins) ? msg.plugins.map((plugin: { source?: unknown } | null) => plugin?.source) : null;
          const expected = row?.plugins;
          const inventory = !!expected && !!sources && sources.length === expected.length && sources.every((source, i) => source === expected[i]);
          if (!inventory) {
            // A CLI update can bring a new built-in plugin. Its name is no secret and says what to turn off.
            const names = (sources ?? []).filter((name): name is string => typeof name === "string" && /^cc-plugin-[a-z0-9-]{1,80}@builtin$/.test(name)).slice(0, 20);
            if (names.length) console.log("Planning refused: the CLI lists plugins " + names.join(", "));
          }
          if (!prompt || pending.size || !inventory || !Array.isArray(msg.tools) || msg.tools.length || !Array.isArray(msg.mcp_servers) || msg.mcp_servers.length) {
            return refuse("agent_failed");
          }
          toolsChecked = true;
          if (typeof msg.claude_code_version === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(msg.claude_code_version)) {
            console.log("Planning CLI version " + msg.claude_code_version);
          }
        } else if (msg.type === "assistant" && (!toolsChecked || msg.error || msg.message?.content?.some((part: { type: string }) =>
          part.type === "tool_use" || part.type === "server_tool_use"))) {
          return refuse("agent_failed");
        } else if (msg.type === "result") {
          if (!prompt || pending.size || !toolsChecked || msg.subtype !== "success" || msg.is_error !== false) return refuse("agent_failed");
          if (typeof msg.result !== "string") return refuse("invalid_output");
          result = msg.result;
        }
      } catch { refuse("invalid_output"); }
    });
    for (const id of pending) {
      child.stdin.write(JSON.stringify({ type: "control_request", request_id: id, request: { subtype: id } }) + "\n");
    }
  });
}

export function claudePlanning(
  environment: NodeJS.ProcessEnv,
  account: Account,
  buildPrompt: (claim: PlanningClaim) => Prompt,
  platform: NodeJS.Platform = process.platform,
  qualifications = qualifiedPairs,
): PlanningHarness {
  const pairs = qualifications.filter(pair => pair.platform === platform);
  let disabled = false;
  function session<T>(use: (session: Session) => Promise<T>): Promise<T> {
    if (!pairs.length || disabled) return Promise.reject(new PlanningError("agent_failed"));
    return withSession(environment, account, platform, () => { disabled = true; }, use);
  }
  let checked = -Infinity;
  let capable = false;
  return {
    async available(stop) {
      if (Date.now() - checked >= 30_000) {
        const timeout = AbortSignal.timeout(10_000);
        const signal = stop ? AbortSignal.any([stop, timeout]) : timeout;
        capable = await session(s => run(s, signal, pairs)).then(() => true, () => false);
        checked = Date.now();
      }
      return capable && !disabled;
    },

    async answer(request, stop) {
      const timeout = AbortSignal.timeout(180_000);
      const signal = AbortSignal.any([stop, timeout]);
      try {
        return await session(async s => {
          const output = await run(s, signal, pairs, buildPrompt(request));
          if (output === null) throw new PlanningError("invalid_output");
          return planningResult(request, output, randomUUID);
        });
      } catch (error) {
        if (stop.aborted) throw new PlanningError("interrupted");
        if (timeout.aborted) throw new PlanningError("timeout");
        throw error instanceof PlanningError ? error : new PlanningError("agent_failed");
      }
    },
  };
}
