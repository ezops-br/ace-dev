import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { EngineReport } from "../identity/domain/engine.js";
import { daemon } from "./application/daemon.js";
import type { Ace, Checkouts, EngineChecks, McpConfigs, TakenRun, Terminals } from "./application/ports.js";
import type { AceState } from "./domain/run.js";
import { engineAdapters, envSecrets } from "./wiring.js";

test("the daemon hides the tokens, credentials and provider keys of its env that are set, and nothing else", () => {
  const env = {
    GH_TOKEN: "gh-made-up",
    CLAUDE_CODE_OAUTH_TOKEN: "oauth-made-up",
    ANTHROPIC_AUTH_TOKEN: "auth-made-up",
    ANTHROPIC_API_KEY: "anthropic-key-made-up",
    OPENAI_API_KEY: "openai-key-made-up",
    CODEX_API_KEY: "codex-key-made-up",
    AWS_ACCESS_KEY_ID: "aws-id-made-up",
    AWS_SECRET_ACCESS_KEY: "aws-secret-made-up",
    AWS_SESSION_TOKEN: "aws-session-made-up",
    HOME: "/home/dev",
    PATH: "/usr/bin",
  };
  assert.deepEqual(envSecrets(env), [
    "gh-made-up",
    "oauth-made-up",
    "auth-made-up",
    "anthropic-key-made-up",
    "openai-key-made-up",
    "codex-key-made-up",
    "aws-id-made-up",
    "aws-secret-made-up",
    "aws-session-made-up",
  ]);
  assert.deepEqual(envSecrets({ OPENAI_API_KEY: "o", CODEX_API_KEY: "c", ANTHROPIC_API_KEY: "a" }), ["a", "o", "c"]);
  assert.deepEqual(envSecrets({ HOME: "/home/dev" }), []);
});

const posixOnly = { skip: process.platform === "win32" };
const TOKEN = "made-up-run-token";
const codexRun: TakenRun = { id: 7, cardId: 42, engine: "codex", token: TOKEN, repos: [], mcpServers: [] };

/**
 * A throwaway home, with a space in its path, and a made-up hc. hc keeps each call in `<hc>.calls`;
 * `hc get` prints `<hc>.get`; `hc run` fails when `<hc>.fail` is there.
 */
async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "ace wiring "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const hc = join(root, "hc");
  await writeFile(hc, `#!/bin/sh
printf '%s\\n' "$*" >> "$0.calls"
case "$1" in
  --version) exit 0 ;;
  exec)
    if [ -f "$0.signed-in" ]; then echo '{"loggedIn":true}'; exit 0; fi
    echo '{"loggedIn":false}'; exit 1 ;;
  run) if [ -f "$0.fail" ]; then echo '{"error":{"kind":"spawn_failed","message":"made-up failure"}}' >&2; exit 1; fi; printf '{"address":"t7"}' ;;
  get) cat "$0.get" ;;
  read) printf '{"text":""}' ;;
  *) printf '{}' ;;
esac
`, { mode: 0o700 });
  const calls = async () => (await readFile(`${hc}.calls`, "utf8").catch(() => "")).trimEnd().split("\n").filter(Boolean);
  return { root, home: join(root, "home"), hc, calls };
}

/** A daemon with these adapters and a made-up ACE that gives `runs`, then stops it. Every ACE call is kept. */
async function runDaemon(terminals: Terminals, configs: McpConfigs, checks: EngineChecks, runs: TakenRun[], states: AceState[]) {
  const events: string[] = [];
  const reports: EngineReport[] = [];
  const next = <T>(list: T[]): T => (list.length > 1 ? list.shift()! : list[0]!);
  const ace: Ace = {
    failRunning: async () => 0,
    take: async (report) => {
      reports.push(report);
      const run = runs.shift() ?? null;
      if (run === null) d.stop();
      return run;
    },
    read: async () => ({ state: next(states), answer: null }),
    wait: async () => {},
    fail: async (id, message) => void events.push(`fail ${id}: ${message}`),
  };
  const checkouts: Checkouts = {
    removeLeftovers: async () => {},
    make: async (runId) => (events.push(`make ${runId}`), join(tmpdir(), "run folder of a test")),
    remove: async (runId) => void events.push(`remove folder ${runId}`),
  };
  const spied: McpConfigs = { ...configs, write: async (...input) => (events.push(`write ${input[0]}`), configs.write(...input)) };
  let now = 0;
  const d = daemon(ace, terminals, checkouts, spied, checks, { now: () => now, sleep: async (ms) => void (now += ms) }, {
    pollMs: 3000, firstMessage: (cardId) => `Your card is ${cardId} in ACE.`, secrets: [], log: () => {},
  });
  assert.equal(await d.run(), "stopped");
  return { events, reports };
}

test("a Claude login seen only by the daemon cannot make its Herdr computer ready", posixOnly, async (t) => {
  const { root, home, hc, calls } = await setup(t);
  // A direct check from the daemon would succeed. Only the core knows the login used by its terminals.
  await writeFile(join(root, "claude"), `#!/bin/sh
echo '{"loggedIn":true}'
`, { mode: 0o700 });
  const path = process.env.PATH;
  process.env.PATH = `${root}:${path}`;
  t.after(() => void (process.env.PATH = path));
  const { checks } = engineAdapters("http://127.0.0.1:3000", hc, home, "dev");
  assert.equal(await checks.check("claude"), "signed_out");
  await writeFile(`${hc}.signed-in`, "");
  assert.equal(await checks.check("claude"), "ready");
  const command = `exec --cwd ${home} --timeout 5 -- claude auth status --json`;
  assert.deepEqual(await calls(), [command, command]);
});

test("as shipped, Codex is not ready, and a Codex run fails before any folder, profile or terminal", posixOnly, async (t) => {
  const { root, home, hc, calls } = await setup(t);
  // A Codex that would pass every other check, and a signed-out Claude Code, first on the PATH.
  const bin = join(root, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "codex"), `#!/bin/sh
printf '%s|%s\\n' "$CODEX_HOME" "$*" >> "$0.calls"
case "$*" in
  "--version") echo "codex-cli 0.174.0" ;;
  "login status") echo "Logged in using ChatGPT" ;;
  *) printf '[{"name":"ace"}]' ;;
esac
`, { mode: 0o700 });
  await writeFile(join(bin, "claude"), `#!/bin/sh\nprintf '{"loggedIn":false}'; exit 1\n`, { mode: 0o700 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => void (process.env.PATH = path));

  const { terminals, configs, checks } = engineAdapters("http://127.0.0.1:3000", hc, home, "dev");
  assert.equal(await checks.check("codex"), "unknown");
  const { events, reports } = await runDaemon(terminals, configs, checks, [codexRun], ["running"]);
  assert.equal(reports[0]?.statuses.codex, "unknown");
  assert.deepEqual(events, ["fail 7: Codex is not ready on this computer."]);
  assert.deepEqual(await calls(), ["--version", `exec --cwd ${home} --timeout 5 -- claude auth status --json`]);
  const base = join(home, ".ace", "codex");
  assert.deepEqual((await readFile(join(bin, "codex.calls"), "utf8")).trimEnd().split("\n"), [`${base}|--version`, `${base}|--version`]);
  // Nothing was made in the home: no ~/.ace, no base, no profile.
  await assert.rejects(lstat(home), { code: "ENOENT" });
});

test("a Codex run with the shipped profile writer and launcher: the profile is there only while the run is, and the base, the login and another run's profile stay", posixOnly, async (t) => {
  const live = JSON.stringify({ state: "live", reason: null, exit_code: null, signal: null, status: { state: "working" }, turn: 0 });
  // One normal ending and a start that fails. daemon.test.ts has the other endings.
  const endings: { name: string; states: AceState[]; startFails?: boolean; failed: boolean }[] = [
    { name: "completed", states: ["running", "completed"], failed: false },
    { name: "start failed", states: ["running"], startFails: true, failed: true },
  ];
  for (const ending of endings) {
    const { home, hc, calls } = await setup(t);
    const base = join(home, ".ace", "codex");
    await mkdir(base, { recursive: true, mode: 0o700 });
    await writeFile(join(base, "auth.json"), "made-up login", { mode: 0o600 });
    // A profile of another daemon's run (process 1 is alive).
    const other = join(base, "ace-run-1-0123456789ab.config.toml");
    await writeFile(other, "another run", { mode: 0o600 });
    await writeFile(`${hc}.get`, live);
    if (ending.startFails) await writeFile(`${hc}.fail`, "");

    const { terminals, configs } = engineAdapters("http://127.0.0.1:3000", hc, home, "dev");
    const atStart: string[] = [];
    const watched: Terminals = {
      ...terminals,
      start: async (input) => {
        const stat = await lstat(input.mcpConfig);
        atStart.push(`${input.mcpConfig.startsWith(`${base}/`)} ${(stat.mode & 0o777).toString(8)}`);
        return terminals.start(input);
      },
    };
    const { events } = await runDaemon(watched, configs, { check: async () => "ready" }, [codexRun], ending.states);

    assert.deepEqual(atStart, ["true 600"], ending.name);
    const failure = "fail 7: The agent run ended without completing the work.";
    assert.deepEqual(events, ["make 7", "write codex", ...(ending.failed ? [failure] : []), "remove folder 7"], ending.name);
    const launched = (await calls()).find((call) => call.startsWith("run "));
    const quoted = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(String(launched), new RegExp(`-- /usr/bin/env CODEX_HOME=${quoted} codex --no-daemon --profile ace-run-${process.pid}-[0-9a-f]{12} Your card is 42 in ACE\\.$`), ending.name);
    assert.equal((await calls()).some((call) => call.includes(TOKEN)), false, ending.name);
    // A start that failed gave no address, so there is no terminal to stop.
    assert.equal((await calls()).includes("kill --json t7"), !ending.startFails, ending.name);
    // Only the run's own profile is gone.
    assert.deepEqual((await readdir(base)).sort(), ["ace-run-1-0123456789ab.config.toml", "auth.json"], ending.name);
    assert.equal(await readFile(join(base, "auth.json"), "utf8"), "made-up login");
    assert.equal(await readFile(other, "utf8"), "another run");
    assert.equal((await lstat(base)).mode & 0o777, 0o700);
  }
});
