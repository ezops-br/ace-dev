import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { daemon } from "../application/daemon.js";
import { hcTerminals } from "./hc-terminals.js";

/** A made-up hc: it keeps its arguments, one per line, in `<hc>.args`, and answers with the address t7. */
async function fakeHc(folder: string) {
  const binary = join(folder, "hc");
  await writeFile(binary, '#!/bin/sh\nprintf "%s\\n" "$@" > "$0.args"\nprintf \'{"address":"t7"}\'\n', { mode: 0o700 });
  return { binary, args: async () => (await readFile(binary + ".args", "utf8")).trimEnd().split("\n") };
}

test("hc launches Claude with the private config path and strict MCP isolation", { skip: process.platform === "win32" }, async t => {
  const folder = await mkdtemp(join(tmpdir(), "ace-hc-fixture-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const hc = await fakeHc(folder);
  const terminals = hcTerminals(hc.binary, join(folder, "codex"));
  const input = { name: "ace-run-7", label: "ace.run=7", folder, mcpConfig: join(folder, "mcp.json"), message: "Read card 42." };
  assert.equal(await terminals.start({ ...input, engine: "claude" }), "t7");
  assert.deepEqual(await hc.args(), [
    "run", "--json", "--bg", "--no-notify", "--name", input.name, "--label", input.label, "--cwd", folder, "--",
    "claude", "--mcp-config", input.mcpConfig, "--strict-mcp-config", input.message,
  ]);
});

test("hc launches Codex with the private base and the run's profile, and no token in any argument", { skip: process.platform === "win32" }, async t => {
  const root = await mkdtemp(join(tmpdir(), "ace hc codex "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const hc = await fakeHc(root);
  const base = join(root, "home with space", ".ace", "codex");
  const folder = join(root, "runs", "123", "7");
  const terminals = hcTerminals(hc.binary, base);
  assert.deepEqual(terminals.engines, ["claude", "codex"]);
  const input = { engine: "codex" as const, name: "ace-run-7", label: "ace.run=7", folder, message: "Your card is 42 in ACE." };
  assert.equal(await terminals.start({ ...input, mcpConfig: join(base, "ace-run-123-0a1b2c3d4e5f.config.toml") }), "t7");
  const args = await hc.args();
  assert.deepEqual(args, [
    "run", "--json", "--bg", "--no-notify", "--name", "ace-run-7", "--label", "ace.run=7", "--cwd", folder, "--",
    "/usr/bin/env", `CODEX_HOME=${base}`, "codex", "--no-daemon", "--profile", "ace-run-123-0a1b2c3d4e5f", "Your card is 42 in ACE.",
  ]);
  assert.equal(args.some((arg) => /token|Bearer/i.test(arg)), false);

  // A profile outside the private base, or not one of ACE's, never starts a terminal.
  await rm(hc.binary + ".args");
  for (const mcpConfig of [join(root, "ace-run-123-0a1b2c3d4e5f.config.toml"), join(base, "config.toml"), join(base, "mcp.json")]) {
    await assert.rejects(terminals.start({ ...input, mcpConfig }), /not in the private base/);
  }
  await assert.rejects(readFile(hc.binary + ".args"), { code: "ENOENT" });
});

/**
 * A fake hc in a folder of its own. It keeps each call's arguments, and answers a command with what
 * `answer` set for it: stdout, an exit code and stderr, as hc does (an error is JSON on stderr).
 */
async function answeringHc(t: { after(fn: () => Promise<void>): void }) {
  const folder = await mkdtemp(join(tmpdir(), "ace-hc-fixture-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const binary = join(folder, "hc");
  await writeFile(
    binary,
    '#!/bin/sh\nprintf "%s\\n" "$@" "" >> "$0.args"\n[ -f "$0.$1.err" ] && cat "$0.$1.err" >&2\n[ -f "$0.$1.out" ] && cat "$0.$1.out"\nexit "$(cat "$0.$1.code" 2>/dev/null || echo 0)"\n',
    { mode: 0o700 },
  );
  return {
    terminals: hcTerminals(binary, join(folder, "codex")),
    calls: async () => (await readFile(binary + ".args", "utf8")).trimEnd().split("\n\n").map(call => call.split("\n")),
    async answer(command: string, out: unknown, code = 0, kind?: string) {
      await writeFile(`${binary}.${command}.out`, out === null ? "" : JSON.stringify(out));
      await writeFile(`${binary}.${command}.code`, String(code));
      await writeFile(`${binary}.${command}.err`, kind ? JSON.stringify({ error: { kind, message: `${kind} from hc` } }) : "");
    },
  };
}

const unix = { skip: process.platform === "win32" };
const input = { engine: "claude" as const, name: "ace-run-7", label: "ace.run=7", folder: "/runs/7", mcpConfig: "/tmp/x/mcp.json", message: "m" };

test("after launch every hc command uses the address from run, including the owner's answer and cleanup", unix, async t => {
  const hc = await answeringHc(t);
  await hc.answer("run", { address: "t23" });
  await hc.answer("get", { state: "live", status: { state: "blocked", msg: "Your answer?" } });
  await hc.answer("read", { text: "Your answer?" });
  await hc.answer("keys", {});
  await hc.answer("kill", {});
  await hc.answer("rm", {});
  let reads = 0;
  const app = daemon({
    failRunning: async () => 0,
    take: async () => {
      if (reads === 0) return { id: 7, cardId: 42, engine: input.engine, token: "fixture", repos: [], mcpServers: [] };
      app.stop();
      return null;
    },
    read: async () => {
      if (++reads === 1) return { state: "running", answer: null };
      if (reads === 2) return { state: "running", answer: { text: "y" } };
      await hc.answer("get", { state: "finished", name: input.name, labels: { "ace.run": "7" } });
      return { state: "completed", answer: null };
    },
    wait: async () => {}, fail: async () => assert.fail("run failed"),
  }, hc.terminals, {
    removeLeftovers: async () => {}, make: async () => input.folder, remove: async () => {},
  }, { removeLeftovers: async () => {}, write: async () => input.mcpConfig, remove: async () => {} }, { check: async () => "ready" },
  { now: Date.now, sleep: async () => {} }, { pollMs: 1, firstMessage: () => input.message, secrets: [], log: () => {} });
  await app.run();
  const get = ["get", "--json", "t23"];
  const read = ["read", "--json", "t23"];
  assert.deepEqual((await hc.calls()).slice(2), [
    get, read, get, read, ["keys", "--json", "t23", "y", "enter"], get,
    ["kill", "--json", "t23"], get, ["rm", "--json", "t23"],
  ]);
});

test("a start without the address of the terminal fails: the run can not be followed to its removal", unix, async t => {
  const hc = await answeringHc(t);
  await hc.answer("run", {});
  await assert.rejects(hc.terminals.start(input), /hc gave no address for the terminal/);
});

test("the terminal at an address: its name, its labels, and whether its program is over; null when it is not there", unix, async t => {
  const hc = await answeringHc(t);
  await hc.answer("get", { address: "t7", name: "ace-run-7", labels: { "ace.run": "7" }, state: "finished", reason: "killed" });
  assert.deepEqual(await hc.terminals.entry("t7"), { name: "ace-run-7", labels: { "ace.run": "7" }, ended: true });
  assert.deepEqual(await hc.calls(), [["get", "--json", "t7"]]);
  await hc.answer("get", { address: "t7", name: null, labels: null, state: "live" });
  assert.deepEqual(await hc.terminals.entry("t7"), { name: null, labels: {}, ended: false });
  await hc.answer("get", null, 3, "not_found");
  assert.equal(await hc.terminals.entry("t7"), null);
  await hc.answer("get", null, 1, "unavailable");
  await assert.rejects(hc.terminals.entry("t7"), /unavailable from hc/);
});

test("a terminal is removed by its address, never by its name; one that is not there is done, and a live one is refused", unix, async t => {
  const hc = await answeringHc(t);
  await hc.answer("rm", { removed: "t7" });
  await hc.terminals.remove("t7");
  assert.deepEqual(await hc.calls(), [["rm", "--json", "t7"]]);
  await hc.answer("rm", null, 3, "not_found");
  await hc.terminals.remove("t7");
  await hc.answer("rm", null, 1, "live");
  await assert.rejects(hc.terminals.remove("t7"), /live from hc/);
  await hc.answer("rm", null, 1, "unavailable");
  await assert.rejects(hc.terminals.remove("t7"), /unavailable from hc/);
});

test("a blocked status with a kind only gives no question, so the card shows the screen; with words it is kind and words, as before", { skip: process.platform === "win32" }, async t => {
  const folder = await mkdtemp(join(tmpdir(), "ace-hc-fixture-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const binary = join(folder, "hc");
  await writeFile(binary, '#!/bin/sh\ncat "$0.get"\n', { mode: 0o700 });
  const terminals = hcTerminals(binary, join(folder, "codex"));
  // The fields hc 0.1.23 gave in M0: Codex run 1 asking to approve a tool, Claude Code run 15 asking with its question tool.
  const look = async (status: object | null) => {
    await writeFile(binary + ".get", JSON.stringify({ state: "live", status, turn: 1, exit_code: null, signal: null, reason: null }));
    return terminals.look("ace-run-7");
  };
  assert.deepEqual(await look({ app: "codex", kind: "permission", state: "blocked" }), {
    ended: false, ending: null, status: "blocked", turn: 1, question: null,
  });
  assert.equal((await look({ app: "claude-code", kind: "question", msg: "answer: Which word? (alpha · beta)", state: "blocked" })).question,
    "question: answer: Which word? (alpha · beta)");
  assert.equal((await look({ app: "claude-code", msg: "Write hello.txt", state: "blocked" })).question, "Write hello.txt");
  assert.equal((await look({ app: "claude-code", msg: "Reading files", state: "working" })).question, null);
  assert.equal((await look(null)).question, null);
});
