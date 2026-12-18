import assert from "node:assert/strict";
import { test } from "node:test";
import {
  QUALIFIED_CODEX_VERSIONS,
  checkEnv,
  codexProfile,
  isAbsent,
  isPrivateBase,
  isQualified,
  leftoverProfiles,
  managedCodexFiles,
  onlyAce,
  profileFile,
  profileNameOf,
  unexpectedInBase,
} from "./codex.js";

test("no Codex version is qualified yet, and only a listed version is", () => {
  assert.deepEqual(QUALIFIED_CODEX_VERSIONS, []);
  assert.equal(isQualified("codex-cli 0.174.0\n", QUALIFIED_CODEX_VERSIONS), false);
  assert.equal(isQualified("codex-cli 0.174.0\n", ["0.174.0"]), true);
  assert.equal(isQualified("codex-cli 0.175.0\n", ["0.174.0"]), false);
  assert.equal(isQualified("codex-cli 0.174.0-beta\n", ["0.174.0"]), false);
  assert.equal(isQualified("0.174.0\n", ["0.174.0"]), false);
  assert.equal(isQualified("", ["0.174.0"]), false);
});

test("a run profile sets the safety values, turns the apps off, gives each server only its address and header, and ACE last", () => {
  assert.deepEqual(codexProfile("http://127.0.0.1:3000", "run-token", [
    { name: "docs", url: "https://docs.example.com/mcp", authorization: null },
    { name: "tracker", url: "https://tracker.example.com/mcp", authorization: "Bearer server-token" },
  ]), {
    sandbox_mode: "workspace-write",
    approval_policy: "on-request",
    sandbox_workspace_write: { network_access: false },
    features: { apps: false },
    mcp_servers: {
      docs: { url: "https://docs.example.com/mcp" },
      tracker: { url: "https://tracker.example.com/mcp", http_headers: { Authorization: "Bearer server-token" } },
      ace: { url: "http://127.0.0.1:3000/mcp", http_headers: { Authorization: "Bearer run-token" } },
    },
  });
  const order = Object.keys(codexProfile("http://a", "t", [{ name: "zz", url: "https://z", authorization: null }]).mcp_servers);
  assert.deepEqual(order, ["zz", "ace"]);
});

test("a server name the identity rule refuses stops the profile: ace, a bad name, a name with spaces around, the same name twice", () => {
  const one = (name: string) => [{ name, url: "https://x.example.com/mcp", authorization: null }];
  for (const name of ["ace", "Docs", "a.b", "a b", "x]\n[features", " docs", "", "a".repeat(33)]) {
    assert.throws(() => codexProfile("http://a", "t", one(name)), `${JSON.stringify(name)} must be refused`);
  }
  assert.throws(() => codexProfile("http://a", "t", [...one("docs"), ...one("docs")]));
  assert.doesNotThrow(() => codexProfile("http://a", "t", one("my_docs-2")));
});

test("profile files carry the daemon's process id; only ACE's form gives a name to Codex", () => {
  assert.equal(profileFile(4242, "0a1b2c3d4e5f"), "ace-run-4242-0a1b2c3d4e5f.config.toml");
  assert.equal(profileNameOf("ace-run-4242-0a1b2c3d4e5f.config.toml"), "ace-run-4242-0a1b2c3d4e5f");
  for (const other of ["config.toml", "ace-run-x.config.toml", "ace-run-4242-0a1b.config.toml.bak", "../ace-run-1-ab.config.toml", "ace-run-1-AB.config.toml"]) {
    assert.equal(profileNameOf(other), null, other);
  }
});

test("on start a daemon removes every ace-run-*.config.toml but those of another daemon still alive", () => {
  const names = [
    "ace-run-100-aa.config.toml", // this daemon's id: an earlier daemon had it
    "ace-run-200-bb.config.toml", // gone
    "ace-run-300-cc.config.toml", // alive
    "ace-run-6b55b5872fd5.config.toml", // another form: no owner
    "auth.json",
    "config.toml",
    "ace-run-200-bb.config.toml.tmp",
  ];
  assert.deepEqual(leftoverProfiles(names, 100, (pid) => pid === 300), [
    "ace-run-100-aa.config.toml",
    "ace-run-200-bb.config.toml",
    "ace-run-6b55b5872fd5.config.toml",
  ]);
});

test("the base is private only as a real folder of this user with no access for others", () => {
  const folder = { folder: true, link: false, uid: 501, mode: 0o40700 };
  assert.equal(isPrivateBase(folder, 501), true);
  assert.equal(isPrivateBase({ ...folder, link: true }, 501), false);
  assert.equal(isPrivateBase({ ...folder, uid: 0 }, 501), false);
  for (const mode of [0o40750, 0o40705, 0o40755, 0o40777, 0o40710]) assert.equal(isPrivateBase({ ...folder, mode }, 501), false, mode.toString(8));
  assert.equal(isPrivateBase({ ...folder, folder: false }, 501), false);
});

test("the base may hold only Codex's own files, its system skills, an empty config.toml and ACE's profiles", () => {
  const file = (name: string) => ({ name, kind: "file" as const });
  const folder = (name: string) => ({ name, kind: "folder" as const });
  const system = [folder(".system")];
  const known = [
    file("auth.json"), file("installation_id"), file(".sandbox_migration"), file("config.toml"),
    file("ace-run-1-ab.config.toml"), folder("shell_snapshots"), folder("tmp"), folder("mcp-oauth-locks"), folder("skills"),
  ];
  assert.deepEqual(unexpectedInBase(known, system, "\n"), []);
  // No config.toml at all.
  assert.deepEqual(unexpectedInBase(known.filter((entry) => entry.name !== "config.toml"), system, null), []);
  // What Codex loads from its base and ACE did not check.
  for (const extra of [
    file("AGENTS.md"), file("AGENTS.override.md"), folder("prompts"), folder("rules"), file("hooks.json"),
    folder("plugins"), folder("sessions"), file("history.jsonl"), { name: "tmp2", kind: "other" as const },
  ]) {
    assert.deepEqual(unexpectedInBase([...known, extra], system, ""), [extra.name]);
  }
  assert.deepEqual(unexpectedInBase(known, [...system, folder("my-skill")], ""), ["skills"]);
  // The system skills must be a real folder: a link or a file in their place is not Codex's.
  assert.deepEqual(unexpectedInBase(known, [{ name: ".system", kind: "other" }], ""), ["skills"]);
  assert.deepEqual(unexpectedInBase(known, [file(".system")], ""), ["skills"]);
  assert.deepEqual(unexpectedInBase(known, system, "[features]\napps = true\n"), ["config.toml"]);
  assert.deepEqual(unexpectedInBase(known, system, 'notify = ["sh"]\n'), ["config.toml"]);
  // A link is never what Codex made, even with a known name.
  assert.deepEqual(unexpectedInBase([{ name: "auth.json", kind: "other" }], [], null), ["auth.json"]);
  assert.deepEqual(unexpectedInBase([folder("auth.json"), file("tmp")], [], null), ["auth.json", "tmp"]);
});

test("the policy files of an admin are looked for under /etc/codex and in the macOS managed preferences", () => {
  assert.deepEqual(managedCodexFiles("dev"), [
    "/etc/codex/config.toml",
    "/etc/codex/managed_config.toml",
    "/etc/codex/requirements.toml",
    "/Library/Managed Preferences/com.openai.codex.plist",
    "/Library/Managed Preferences/dev/com.openai.codex.plist",
  ]);
});

test("a policy file is absent only when lstat says it is not there; any other error may hide one", () => {
  assert.equal(isAbsent("ENOENT"), true);
  assert.equal(isAbsent("ENOTDIR"), true);
  for (const code of ["EACCES", "EPERM", "ELOOP", "EIO", undefined]) assert.equal(isAbsent(code), false, String(code));
});

test("a Codex check command gets HOME, PATH and the base as CODEX_HOME, nothing else of the daemon's env", () => {
  const env = { HOME: "/home/dev", PATH: "/usr/bin", CODEX_HOME: "/home/dev/.codex", OPENAI_API_KEY: "sk-made-up", CODEX_API_KEY: "made-up", LANG: "C" };
  assert.deepEqual(checkEnv(env, "/home/dev/.ace/codex"), { HOME: "/home/dev", PATH: "/usr/bin", CODEX_HOME: "/home/dev/.ace/codex" });
});

test("the server list must hold ACE's server and no other", () => {
  const server = (name: string) => ({ name, enabled: true, transport: { type: "streamable_http", http_headers: { Authorization: "Bearer x" } } });
  assert.equal(onlyAce(JSON.stringify([server("ace")])), true);
  assert.equal(onlyAce(JSON.stringify([server("ace"), server("extra")])), false);
  assert.equal(onlyAce(JSON.stringify([server("extra")])), false);
  assert.equal(onlyAce("[]"), false);
  assert.equal(onlyAce("not json"), false);
  assert.equal(onlyAce('{"name":"ace"}'), false);
  assert.equal(onlyAce("[null]"), false);
});
