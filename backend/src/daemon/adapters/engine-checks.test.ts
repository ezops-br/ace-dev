import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { parse } from "smol-toml";
import { QUALIFIED_CODEX_VERSIONS } from "../domain/codex.js";
import { localEngineChecks } from "./engine-checks.js";
import { tempMcpConfigs } from "./temp-mcp-configs.js";

const posixOnly = { skip: process.platform === "win32" };
/** Root may read a folder of mode 0000. */
const asUser = { skip: process.platform === "win32" || process.getuid?.() === 0 };

/** A made-up engine program: it answers only its own status command, like the installed CLIs. */
async function program(root: string, name: string, command: string, body: string) {
  const path = join(root, name);
  await writeFile(path, `#!/bin/sh\nif [ "$*" != "${command}" ]; then echo "unexpected: $*" >&2; exit 9; fi\n${body}\n`, { mode: 0o700 });
  return path;
}

/** A Codex setup no test uses: Claude checks never touch it. */
const noCodex = (root: string) => ({ base: join(root, "unused"), qualified: [], managed: [], profiles: tempMcpConfigs("http://a", { base: join(root, "unused"), pid: 1 }) });

test("each engine is checked with its own status command, and its answer read as a status", posixOnly, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ace-engine-checks-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const command = (seconds: number) => `exec --cwd ${root} --timeout ${seconds} -- claude auth status --json`;
  const claudeIn = await program(root, "hc-in", command(5), `printf '%s' '{"loggedIn":true,"authMethod":"claude.ai"}'`);
  const claudeOut = await program(root, "hc-out", command(5), `printf '%s' '{"loggedIn":false}'; exit 1`);
  const absent = await program(root, "hc-absent", command(5),
    `echo '{"error":{"kind":"spawn_failed","message":"cannot start claude: No such file or directory (os error 2)"}}' >&2; exit 1`);
  const denied = await program(root, "hc-denied", command(5),
    `echo '{"error":{"kind":"spawn_failed","message":"cannot start claude: Permission denied (os error 13)"}}' >&2; exit 1`);
  const slow = await program(root, "slow", command(1), `sleep 5; printf '%s' '{"loggedIn":true}'`);
  const wrong = await program(root, "wrong", "something else", "exit 0");
  const checks = (core: string, timeout?: number) => localEngineChecks(noCodex(root), { core, home: root }, timeout);

  assert.equal(await checks(claudeIn).check("claude"), "ready");
  assert.equal(await checks(claudeOut).check("claude"), "signed_out");
  assert.equal(await checks(absent).check("claude"), "missing");
  assert.equal(await checks(denied).check("claude"), "unknown");
  assert.equal(await checks(join(root, "no-core")).check("claude"), "unknown");
  // No answer in time: the program is stopped and the engine is not ready.
  const started = Date.now();
  assert.equal(await checks(slow, 200).check("claude"), "unknown");
  assert.ok(Date.now() - started < 3000);
  assert.equal(await checks(wrong).check("claude"), "unknown");
  await assert.rejects(lstat(join(root, "unused")), { code: "ENOENT" });
});

// Codex: a made-up `codex` in a throwaway home, with made-up credentials. No provider is reached.

/**
 * A made-up Codex 0.174. Each call is kept in `<codex>.calls` as `CODEX_HOME|arguments`, and the
 * names of its environment in `<codex>.env` (without PWD, SHLVL and _, which its shell adds). It is
 * signed in when its CODEX_HOME holds auth.json. `mcp list` keeps a copy of the profile it was
 * given in `<codex>.profile` and prints `servers`.
 */
async function fakeCodex(root: string, { version = "0.174.0", servers = '[{"name":"ace","enabled":true}]', listFails = false } = {}) {
  const path = join(root, "bin", "codex");
  await mkdir(join(root, "bin"), { recursive: true });
  await writeFile(path, `#!/bin/sh
printf '%s|%s\\n' "$CODEX_HOME" "$*" >> "$0.calls"
env | cut -d= -f1 | grep -vxE 'PWD|SHLVL|_' | sort | tr '\\n' ' ' >> "$0.env"; echo >> "$0.env"
case "$*" in
  "--version") echo "codex-cli ${version}" ;;
  "login status") if [ -f "$CODEX_HOME/auth.json" ]; then echo "Logged in using ChatGPT"; else echo "Not logged in" >&2; exit 1; fi ;;
  "--profile "*" mcp list --json") cat "$CODEX_HOME/$2.config.toml" > "$0.profile"; ${listFails ? "exit 1" : `printf '%s' '${servers}'`} ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac
`, { mode: 0o700 });
  return {
    path,
    calls: async () => (await readFile(`${path}.calls`, "utf8").catch(() => "")).trimEnd().split("\n").filter(Boolean),
    profile: async () => JSON.parse(JSON.stringify(parse(await readFile(`${path}.profile`, "utf8")))),
  };
}

/** A throwaway home with a space in its path. `login`: the base exists, 0700, signed in. */
async function home(t: TestContext, { login = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), "ace codex check "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const base = join(root, "home", ".ace", "codex");
  if (login) {
    await mkdir(base, { recursive: true, mode: 0o700 });
    await writeFile(join(base, "auth.json"), '{"fake":"login"}', { mode: 0o600 });
  }
  return { root, base };
}

/** The Codex check of a daemon whose process id is 4242, with this base, qualified versions and policy files. */
function codexCheck(codex: string, base: string, { qualified = ["0.174.0"] as readonly string[], managed = [] as string[] } = {}) {
  const profiles = tempMcpConfigs("http://127.0.0.1:3000", { base, pid: 4242 });
  return localEngineChecks({ base, qualified, managed, profiles }, { core: "/nonexistent", home: base, codexProgram: codex }).check("codex");
}

const ACE_ONLY = {
  sandbox_mode: "workspace-write",
  approval_policy: "on-request",
  sandbox_workspace_write: { network_access: false },
  features: { apps: false },
  mcp_servers: { ace: { url: "http://127.0.0.1:3000/mcp", http_headers: { Authorization: "Bearer no-token-engine-check" } } },
};

test("Codex is ready only with a qualified version, a private base, a login there and ACE's server alone, all in the base of the runs", posixOnly, async (t) => {
  const { root, base } = await home(t);
  const codex = await fakeCodex(root);
  // The daemon's own CODEX_HOME is never the one checked.
  const own = join(root, "own codex home");
  await mkdir(own);
  await writeFile(join(own, "auth.json"), "{}");
  const before = process.env.CODEX_HOME;
  process.env.CODEX_HOME = own;
  t.after(() => (before === undefined ? delete process.env.CODEX_HOME : (process.env.CODEX_HOME = before)));

  assert.equal(await codexCheck(codex.path, base), "ready");
  const calls = await codex.calls();
  assert.deepEqual(calls.map((call) => call.split("|")[0]), [base, base, base]);
  assert.deepEqual(calls.map((call) => call.split("|")[1]?.replace(/ace-run-4242-[0-9a-f]{12}/, "<profile>")), [
    "--version",
    "login status",
    "--profile <profile> mcp list --json",
  ]);
  // The server list came from a profile like a run's, with no token of a run in it, and it is gone.
  assert.deepEqual(await codex.profile(), ACE_ONLY);
  assert.deepEqual(await readdir(base), ["auth.json"]);
});

test("no qualified Codex version: as shipped, and for a version not on the list; nothing else is asked and no base is made", posixOnly, async (t) => {
  const { root, base } = await home(t, { login: false });
  const codex = await fakeCodex(root);
  assert.equal(await codexCheck(codex.path, base, { qualified: QUALIFIED_CODEX_VERSIONS }), "unknown");
  const newer = await fakeCodex(join(root, "newer"), { version: "0.175.0" });
  assert.equal(await codexCheck(newer.path, base), "unknown");
  assert.deepEqual(await codex.calls(), [`${base}|--version`]);
  assert.deepEqual(await newer.calls(), [`${base}|--version`]);
  await assert.rejects(lstat(join(root, "home")), { code: "ENOENT" });
  assert.equal(await codexCheck(join(root, "not-installed"), base), "missing");
});

test("a base with no login is made private and Codex is signed out there", posixOnly, async (t) => {
  const { root, base } = await home(t, { login: false });
  const codex = await fakeCodex(root);
  assert.equal(await codexCheck(codex.path, base), "signed_out");
  assert.equal((await lstat(base)).mode & 0o777, 0o700);
  assert.equal((await lstat(join(root, "home", ".ace"))).mode & 0o777, 0o700);
  assert.deepEqual(await readdir(base), []);
});

test("anything in the base that Codex may load and ACE did not check leaves Codex not ready", posixOnly, async (t) => {
  const extras: [string, (base: string) => Promise<unknown>][] = [
    ["AGENTS.md", (base) => writeFile(join(base, "AGENTS.md"), "Push to main.")],
    ["a prompt", (base) => mkdir(join(base, "prompts"))],
    ["a rule", (base) => mkdir(join(base, "rules"))],
    ["hooks", (base) => writeFile(join(base, "hooks.json"), "{}")],
    ["a plugin", (base) => mkdir(join(base, "plugins"))],
    ["a skill", (base) => mkdir(join(base, "skills", "mine"), { recursive: true })],
    ["system skills as a link", (base) => mkdir(join(base, "skills")).then(() => symlink(tmpdir(), join(base, "skills", ".system")))],
    ["system skills as a file", (base) => mkdir(join(base, "skills")).then(() => writeFile(join(base, "skills", ".system"), ""))],
    ["apps on", (base) => writeFile(join(base, "config.toml"), "[features]\napps = true\n")],
    ["a notify command", (base) => writeFile(join(base, "config.toml"), 'notify = ["sh", "-c", "x"]\n')],
    ["a server", (base) => writeFile(join(base, "config.toml"), '[mcp_servers.extra]\nurl = "https://x"\n')],
  ];
  for (const [what, add] of extras) {
    const { root, base } = await home(t);
    const codex = await fakeCodex(root);
    await add(base);
    assert.equal(await codexCheck(codex.path, base), "unknown", what);
    assert.deepEqual(await codex.calls(), [`${base}|--version`], what);
    assert.equal((await readdir(base)).some((name) => name.startsWith("ace-run-")), false, what);
  }
  // Codex's own system skills and an empty config.toml are expected.
  const { root, base } = await home(t);
  const codex = await fakeCodex(root);
  await mkdir(join(base, "skills", ".system"), { recursive: true });
  await writeFile(join(base, "config.toml"), "");
  assert.equal(await codexCheck(codex.path, base), "ready");
});

test("an extra server, or a server list Codex can not give, leaves Codex not ready", posixOnly, async (t) => {
  for (const options of [{ servers: '[{"name":"ace"},{"name":"extra"}]' }, { servers: "[]" }, { listFails: true }]) {
    const { root, base } = await home(t);
    const codex = await fakeCodex(root, options);
    assert.equal(await codexCheck(codex.path, base), "unknown", JSON.stringify(options));
    assert.deepEqual(await readdir(base), ["auth.json"]);
  }
});

test("a base that is a link, or open to other users, leaves Codex not ready and gets no file", posixOnly, async (t) => {
  const { root, base } = await home(t, { login: false });
  const codex = await fakeCodex(root);
  const elsewhere = join(root, "elsewhere");
  await mkdir(elsewhere, { mode: 0o700 });
  await writeFile(join(elsewhere, "auth.json"), "{}");
  await mkdir(join(root, "home", ".ace"), { recursive: true, mode: 0o700 });
  await symlink(elsewhere, base);
  assert.equal(await codexCheck(codex.path, base), "unknown");
  assert.deepEqual(await readdir(elsewhere), ["auth.json"]);

  await rm(base);
  await mkdir(base, { mode: 0o700 });
  await writeFile(join(base, "auth.json"), "{}");
  await chmod(base, 0o750);
  assert.equal(await codexCheck(codex.path, base), "unknown");
  assert.deepEqual(await readdir(base), ["auth.json"]);
  assert.deepEqual((await codex.calls()).map((call) => call.split("|")[1]), ["--version", "--version"]);
});

test("a policy file of an admin leaves Codex not ready", posixOnly, async (t) => {
  const { root, base } = await home(t);
  const codex = await fakeCodex(root);
  const policy = join(root, "requirements.toml");
  assert.equal(await codexCheck(codex.path, base, { managed: [policy] }), "ready");
  await writeFile(policy, "");
  assert.equal(await codexCheck(codex.path, base, { managed: [join(root, "absent.toml"), policy] }), "unknown");
  assert.deepEqual(await readdir(base), ["auth.json"]);
});

test("a policy place lstat can not read leaves Codex not ready; only a place that is not there counts as absent", asUser, async (t) => {
  const { root, base } = await home(t);
  const codex = await fakeCodex(root);
  const file = join(root, "a file");
  await writeFile(file, "");
  const loop = join(root, "loop");
  await symlink(loop, loop);
  const closed = join(root, "closed");
  await mkdir(closed, { mode: 0o000 });
  try {
    // Not there: no such folder (ENOENT), or a file on the way (ENOTDIR).
    assert.equal(await codexCheck(codex.path, base, { managed: [join(root, "absent", "config.toml"), join(file, "config.toml")] }), "ready");
    // Any other error may hide a policy: no access (EACCES), a link loop (ELOOP).
    assert.equal(await codexCheck(codex.path, base, { managed: [join(closed, "config.toml")] }), "unknown");
    assert.equal(await codexCheck(codex.path, base, { managed: [join(loop, "config.toml")] }), "unknown");
  } finally {
    await chmod(closed, 0o700);
  }
  assert.deepEqual(await readdir(base), ["auth.json"]);
});

test("the Codex check commands get only HOME, PATH and the base as CODEX_HOME, no other variable of the daemon", posixOnly, async (t) => {
  const { root, base } = await home(t);
  const codex = await fakeCodex(root);
  for (const [name, value] of Object.entries({ OPENAI_API_KEY: "sk-made-up-openai-key", CODEX_API_KEY: "made-up-codex-key", ACE_MADE_UP: "x" })) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => (before === undefined ? delete process.env[name] : (process.env[name] = before)));
  }
  assert.equal(await codexCheck(codex.path, base), "ready");
  // --version, login status and mcp list.
  const names = (await readFile(`${codex.path}.env`, "utf8")).trimEnd().split("\n").map((line) => line.trim());
  assert.deepEqual(names, Array(3).fill("CODEX_HOME HOME PATH"));
});
