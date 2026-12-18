import assert from "node:assert/strict";
import fs, { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { parse } from "smol-toml";
import { tempMcpConfigs } from "./temp-mcp-configs.js";

const posixOnly = { skip: process.platform === "win32" };
/** Root may write in a folder of mode 0500. */
const asUser = { skip: process.platform === "win32" || process.getuid?.() === 0 };

/** A throwaway home, with a space in its path, and the Codex base under it (not made yet). */
async function home(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "ace codex home "));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, base: join(root, ".ace", "codex") };
}

const mode = async (path: string) => (await lstat(path)).mode & 0o777;

test("the config of a run holds the agent's servers beside ace, only its user reads it, and it is removed with its folder", async t => {
  const configs = tempMcpConfigs("http://localhost:3000", { base: (await home(t)).base, pid: process.pid });
  const path = await configs.write("claude", "made-up-run-token", [
    { name: "docs", url: "https://mcp.example.com/mcp", authorization: null },
    { name: "tracker", url: "https://tracker.example.com/mcp", authorization: "Bearer made-up-server-token" },
    // ACE never sends this name; if it came, ACE's own server would still win.
    { name: "ace", url: "https://other.example.com/mcp", authorization: null },
  ]);
  assert.equal(await readFile(path, "utf8"), JSON.stringify({
    mcpServers: {
      docs: { type: "http", url: "https://mcp.example.com/mcp" },
      tracker: { type: "http", url: "https://tracker.example.com/mcp", headers: { Authorization: "Bearer made-up-server-token" } },
      ace: { type: "http", url: "http://localhost:3000/mcp", headers: { Authorization: "Bearer made-up-run-token" } },
    },
  }));
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await stat(dirname(path))).mode & 0o777, 0o700);
  await configs.remove(path);
  await assert.rejects(stat(dirname(path)), { code: "ENOENT" });
});

/** Makes fs.writeFile, as the config writer imports it, do `fake` for the test. */
function fakeWriteFile(t: TestContext, fake: (write: typeof fs.writeFile, path: string) => Promise<void>) {
  const write = fs.writeFile;
  t.mock.method(fs, "writeFile", (path: string) => fake(write, path));
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

test("an interrupted config write removes its partial file and private folder", async t => {
  let folder: string | undefined;
  fakeWriteFile(t, async (write, path) => {
    folder = dirname(path);
    await write(path, "{", { mode: 0o600 });
    throw new Error("interrupted fixture write");
  });
  await assert.rejects(tempMcpConfigs("http://localhost", { base: (await home(t)).base, pid: 1 }).write("claude", "fixture", []), /interrupted fixture write/);
  assert.ok(folder);
  await assert.rejects(stat(folder), { code: "ENOENT" });
});

// Codex: a profile file in the private base ~/.ace/codex.

test("a Codex profile is real TOML: a token can not change its shape, and it holds only the expected keys", posixOnly, async t => {
  const { root, base } = await home(t);
  const token = 'tok"en\\}\n[features]\napps = true\u0000\u000b\u001e\u007f\u0085 end';
  const serverToken = 'Bearer x" }\r\n[mcp_servers.evil]\ncommand = "sh"\\';
  const path = await tempMcpConfigs("http://127.0.0.1:3000", { base, pid: 4242 }).write("codex", token, [
    { name: "docs", url: "https://docs.example.com/mcp", authorization: null },
    { name: "tracker", url: 'https://tracker.example.com/mcp"]', authorization: serverToken },
  ]);
  assert.equal(dirname(path), base);
  assert.match(basename(path), /^ace-run-4242-[0-9a-f]{12}\.config\.toml$/);
  // The whole parsed object, nothing more: no command, args, env or other key.
  assert.deepEqual(JSON.parse(JSON.stringify(parse(await readFile(path, "utf8")))), {
    sandbox_mode: "workspace-write",
    approval_policy: "on-request",
    sandbox_workspace_write: { network_access: false },
    features: { apps: false },
    mcp_servers: {
      docs: { url: "https://docs.example.com/mcp" },
      tracker: { url: 'https://tracker.example.com/mcp"]', http_headers: { Authorization: serverToken } },
      ace: { url: "http://127.0.0.1:3000/mcp", http_headers: { Authorization: `Bearer ${token}` } },
    },
  });
  assert.equal(await mode(path), 0o600);
  assert.equal(await mode(base), 0o700);
  assert.equal(await mode(join(root, ".ace")), 0o700);
});

test("removing one Codex profile leaves the base, the login and the profile of another run", posixOnly, async t => {
  const { base } = await home(t);
  const configs = tempMcpConfigs("http://127.0.0.1:3000", { base, pid: 4242 });
  const [first, second] = await Promise.all([configs.write("codex", "token-1", []), configs.write("codex", "token-2", [])]);
  assert.notEqual(first, second);
  await writeFile(join(base, "auth.json"), "sentinel login", { mode: 0o600 });
  await configs.remove(first);
  await assert.rejects(lstat(first), { code: "ENOENT" });
  assert.match(await readFile(second, "utf8"), /Bearer token-2/);
  assert.equal(await readFile(join(base, "auth.json"), "utf8"), "sentinel login");
  assert.equal(await mode(base), 0o700);
  // Removed twice: nothing more happens.
  await configs.remove(first);
  assert.deepEqual((await readdir(base)).sort(), ["auth.json", basename(second)].sort());
});

test("an interrupted Codex profile write removes only its own partial file", posixOnly, async t => {
  const { base } = await home(t);
  const configs = tempMcpConfigs("http://127.0.0.1:3000", { base, pid: 4242 });
  const other = await configs.write("codex", "token-other", []);
  await writeFile(join(base, "auth.json"), "sentinel login", { mode: 0o600 });
  let partial: string | undefined;
  fakeWriteFile(t, async (write, path) => {
    partial = path;
    await write(path, 'sandbox_mode = "workspace-write"\n[mcp_servers.ace]\nhttp_headers = { Authorization = "Bearer tok', { flag: "wx", mode: 0o600 });
    throw new Error("interrupted fixture write");
  });
  await assert.rejects(configs.write("codex", "token-new", []), /interrupted fixture write/);
  assert.ok(partial);
  await assert.rejects(lstat(partial), { code: "ENOENT" });
  assert.deepEqual((await readdir(base)).sort(), ["auth.json", basename(other)].sort());
  assert.equal(await mode(base), 0o700);
});

test("a Codex profile is never written over a file that is there, and that file stays", posixOnly, async t => {
  const { base } = await home(t);
  const configs = tempMcpConfigs("http://127.0.0.1:3000", { base, pid: 4242 });
  let taken: string | undefined;
  fakeWriteFile(t, async (write, path) => {
    taken = path;
    await write(path, "not ACE's");
    throw Object.assign(new Error("EEXIST: file already exists"), { code: "EEXIST" });
  });
  await assert.rejects(configs.write("codex", "token", []), { code: "EEXIST" });
  assert.ok(taken);
  assert.equal(await readFile(taken, "utf8"), "not ACE's");
});

test("a Codex base that is a link or open to others gets no profile; a refused server name writes nothing", posixOnly, async t => {
  const { root, base } = await home(t);
  const elsewhere = join(root, "elsewhere");
  await mkdir(elsewhere, { mode: 0o700 });
  await mkdir(dirname(base), { mode: 0o700 });
  await symlink(elsewhere, base);
  await assert.rejects(tempMcpConfigs("http://a", { base, pid: 1 }).write("codex", "token", []), /not private/);
  assert.deepEqual(await readdir(elsewhere), []);

  await rm(base);
  await mkdir(base, { mode: 0o700 });
  await chmod(base, 0o755);
  await assert.rejects(tempMcpConfigs("http://a", { base, pid: 1 }).write("codex", "token", []), /not private/);
  assert.deepEqual(await readdir(base), []);

  const unmade = join(root, "other home", ".ace", "codex");
  const named = (name: string) => tempMcpConfigs("http://a", { base: unmade, pid: 1 }).write("codex", "token", [{ name, url: "https://x", authorization: null }]);
  await assert.rejects(named("ace"));
  await assert.rejects(named("x]\n[features"));
  await assert.rejects(lstat(dirname(unmade)), { code: "ENOENT" });
});

test("on start, leftover Codex profiles go; a link, a folder, the login and a live daemon's profile stay", posixOnly, async t => {
  const { root, base } = await home(t);
  await mkdir(base, { recursive: true, mode: 0o700 });
  const outside = join(root, "outside.config.toml");
  await writeFile(outside, "kept", { mode: 0o600 });
  const dead = 999_999; // above the largest process id
  const put = (name: string) => writeFile(join(base, name), "x", { mode: 0o600 });
  await put(`ace-run-${process.pid}-aa.config.toml`); // this daemon's id: left by an earlier daemon
  await put(`ace-run-${dead}-bb.config.toml`); // its daemon is gone
  await put("ace-run-6b55b5872fd5.config.toml"); // another form: no owner
  await put("ace-run-1-cc.config.toml"); // process 1 is alive
  await put("auth.json");
  await symlink(outside, join(base, `ace-run-${dead}-dd.config.toml`));
  await mkdir(join(base, `ace-run-${dead}-ee.config.toml`));
  await tempMcpConfigs("http://a", { base, pid: process.pid }).removeLeftovers();
  assert.deepEqual((await readdir(base)).sort(), [
    `ace-run-${dead}-dd.config.toml`,
    `ace-run-${dead}-ee.config.toml`,
    "ace-run-1-cc.config.toml",
    "auth.json",
  ].sort());
  assert.equal(await readFile(outside, "utf8"), "kept");

  // A base that is a link is not swept; a base that is not there is not made.
  const linked = join(root, "linked");
  await symlink(base, linked);
  await put(`ace-run-${dead}-ff.config.toml`);
  await tempMcpConfigs("http://a", { base: linked, pid: process.pid }).removeLeftovers();
  assert.ok(await lstat(join(base, `ace-run-${dead}-ff.config.toml`)));
  const none = join(root, "none", ".ace", "codex");
  await tempMcpConfigs("http://a", { base: none, pid: process.pid }).removeLeftovers();
  await assert.rejects(lstat(dirname(none)), { code: "ENOENT" });
});

test("a base of mode 0500 is private, but the start sweep can not remove its leftover profile and fails", asUser, async t => {
  const { base } = await home(t);
  await mkdir(base, { recursive: true, mode: 0o700 });
  const leftover = join(base, "ace-run-999999-aa.config.toml");
  await writeFile(leftover, "x", { mode: 0o600 });
  await chmod(base, 0o500);
  try {
    await assert.rejects(tempMcpConfigs("http://a", { base, pid: process.pid }).removeLeftovers(), { code: "EACCES" });
    assert.equal(await readFile(leftover, "utf8"), "x");
  } finally {
    await chmod(base, 0o700);
  }
});
