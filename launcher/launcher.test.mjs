// The package of HEAD, its content check, and `ace-local start` with a fake home and a Docker that
// does not work: these runs end in ./start.sh, which stops at "Docker Compose is not installed".
// The package comes from HEAD: commit a change before testing it.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const repo = new URL("..", import.meta.url).pathname;
const work = realpathSync(mkdtempSync(join(tmpdir(), "ace-launcher-")));
const stage = join(work, "stage");
const bin = join(work, "bin");
const documents = ["README.md", "LICENSE", "THIRD_PARTY_NOTICES.md"];
let candidate;
let version;

const release = (...args) => spawnSync(process.execPath, [join(repo, "launcher/release.mjs"), ...args], { cwd: repo, encoding: "utf8" });
const npmPack = (folder) => {
  const destination = mkdtempSync(join(work, "tgz-"));
  const packed = spawnSync("npm", ["pack", folder, "--ignore-scripts", "--pack-destination", destination, "--cache", join(work, "npm-cache"), "--silent"], { encoding: "utf8" });
  assert.equal(packed.status, 0, packed.stderr);
  return join(destination, packed.stdout.trim());
};

before(() => {
  const packed = release("pack", stage);
  assert.equal(packed.status, 0, packed.stderr);
  version = JSON.parse(readFileSync(join(stage, "package.json"), "utf8")).version;
  candidate = npmPack(stage);
  // A Docker that answers only "ps", with $FAKE_PS. Everything else fails.
  mkdirSync(bin);
  writeFileSync(join(bin, "docker"), '#!/bin/sh\n[ "$1" = ps ] && [ -n "${FAKE_PS:-}" ] && { printf "%s\\n" "$FAKE_PS"; exit 0; }\nexit 1\n', { mode: 0o755 });
});
after(() => rmSync(work, { recursive: true, force: true }));

const newHome = () => realpathSync(mkdtempSync(join(work, "home-")));
const options = (home, env) => ({ encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, ...env } });
const launch = (home, { env = {}, preload = [] } = {}) =>
  spawnSync(process.execPath, [...preload.flatMap((code) => ["--import", `data:text/javascript,${code}`]), join(stage, "ace-local.mjs"), "start"], options(home, env));
const files = (dir, relative = "") =>
  readdirSync(join(dir, relative)).flatMap((name) => {
    const path = relative ? `${relative}/${name}` : name;
    return lstatSync(join(dir, path)).isDirectory() ? files(dir, path) : [path];
  });
const ranTheScript = (result) => result.stderr.includes("Docker Compose is not installed");

test("the packed candidate passes the content check", () => {
  const checked = release("check", candidate);
  assert.equal(checked.status, 0, checked.stderr);
  const manifest = JSON.parse(readFileSync(join(stage, "package.json"), "utf8"));
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(manifest, {
    name: "@ezops-br/ace",
    version,
    description: "Start ACE on this computer with Docker.",
    ...("private" in manifest ? { private: true } : {}),
    license: "SEE LICENSE IN LICENSE",
    bin: { "ace-local": "ace-local.mjs" },
    files: ["ace-local.mjs", ...documents, "payload/"],
    engines: { node: ">=24" },
  });
  for (const path of documents) {
    assert.deepEqual(readFileSync(join(stage, path)), readFileSync(join(stage, "payload", path)));
  }
});

test("the check rejects missing or altered documents and wrong permissions in the tarball", () => {
  const dir = join(work, "package");
  cpSync(stage, dir, { recursive: true });
  rmSync(join(dir, "LICENSE"));
  rmSync(join(dir, "payload/THIRD_PARTY_NOTICES.md"));
  writeFileSync(join(dir, "THIRD_PARTY_NOTICES.md"), "changed");
  chmodSync(join(dir, "payload/start.sh"), 0o644);
  chmodSync(join(dir, "ace-local.mjs"), 0o644);
  chmodSync(join(dir, "payload/LICENSE"), 0o755);
  // npm pack can restore the bin's executable bit. Keep the tampered modes.
  const tgz = join(work, "tampered.tgz");
  const packed = spawnSync("tar", ["-czf", tgz, "-C", work, "package"], { encoding: "utf8" });
  assert.equal(packed.status, 0, packed.stderr);
  const checked = release("check", tgz);
  assert.equal(checked.status, 1);
  assert.match(checked.stderr, /missing: package\/LICENSE/);
  assert.match(checked.stderr, /missing: package\/payload\/THIRD_PARTY_NOTICES\.md/);
  assert.match(checked.stderr, /not the bytes of HEAD:THIRD_PARTY_NOTICES\.md: package\/THIRD_PARTY_NOTICES\.md/);
  for (const path of ["payload/start.sh", "ace-local.mjs", "payload/LICENSE"]) {
    assert.ok(checked.stderr.includes(`permissions differ from HEAD: package/${path}`), checked.stderr);
  }
});

test("the check fails on a planted node_modules", () => {
  const planted = join(work, "planted");
  cpSync(stage, planted, { recursive: true });
  mkdirSync(join(planted, "payload/frontend/node_modules/left"), { recursive: true });
  writeFileSync(join(planted, "payload/frontend/node_modules/left/index.js"), "");
  const checked = release("check", npmPack(planted));
  assert.equal(checked.status, 1);
  assert.match(checked.stderr, /forbidden path: package\/payload\/frontend\/node_modules/);
  assert.match(checked.stderr, /unexpected path: package\/payload\/frontend\/node_modules\/left\/index.js/);
});

test("the check fails on a dependency or a lifecycle script", () => {
  const changed = join(work, "changed");
  cpSync(stage, changed, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(changed, "package.json"), "utf8"));
  writeFileSync(join(changed, "package.json"), JSON.stringify({ ...manifest, dependencies: { zod: "4" }, scripts: { postinstall: "true" } }));
  const checked = release("check", npmPack(changed));
  assert.equal(checked.status, 1);
  assert.match(checked.stderr, /package.json has "dependencies"/);
  assert.match(checked.stderr, /package.json has "scripts"/);
  assert.match(checked.stderr, /not the bytes of HEAD:launcher\/package.json/);
});

test("a first start installs the whole tree with mode 0700, then runs ./start.sh", () => {
  const home = newHome();
  const result = launch(home);
  const dir = join(home, ".ace-local");
  assert.equal(result.status, 1);
  assert.ok(ranTheScript(result), result.stderr);
  assert.ok(result.stdout.includes(`ACE ${version} is in ${dir}`));
  assert.equal(lstatSync(dir).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "ace-local.json"), "utf8")), { version });
  for (const path of documents) assert.deepEqual(readFileSync(join(dir, path)), readFileSync(join(stage, path)));
  assert.match(readFileSync(join(dir, "compose.override.yaml"), "utf8"), /^name: ace-local$/m);
  assert.ok(lstatSync(join(dir, "start.sh")).mode & 0o100);
  assert.deepEqual(files(dir).sort(), [...files(join(stage, "payload")), "ace-local.json", "compose.override.yaml"].sort());
  assert.deepEqual(readdirSync(home), [".ace-local"]);
});

test("the same version runs the script again and changes nothing", () => {
  const home = newHome();
  launch(home);
  const marker = join(home, ".ace-local/ace-local.json");
  const before = [lstatSync(marker).mtimeMs, files(join(home, ".ace-local")).length];
  const result = launch(home);
  assert.equal(result.status, 1);
  assert.ok(ranTheScript(result));
  assert.deepEqual([lstatSync(marker).mtimeMs, files(join(home, ".ace-local")).length], before);
});

test("another version leaves the installation alone and prints how to start it", () => {
  const home = newHome();
  launch(home);
  const dir = join(home, ".ace-local");
  writeFileSync(join(dir, "ace-local.json"), '{"version":"0.0.9"}\n');
  const result = launch(home);
  assert.equal(result.status, 1);
  assert.ok(!ranTheScript(result));
  assert.ok(result.stderr.includes(`ACE 0.0.9 is installed in ${dir}. This is @ezops-br/ace ${version}, which does not change it`));
  assert.ok(result.stderr.includes("npx @ezops-br/ace@0.0.9 start"));
  assert.ok(result.stderr.includes(`cd ${dir} && ./start.sh`));
  assert.equal(readFileSync(join(dir, "ace-local.json"), "utf8"), '{"version":"0.0.9"}\n');
});

test("a symbolic link, a folder others can open or a folder ACE did not make is refused", () => {
  const linked = newHome();
  const elsewhere = join(linked, "elsewhere");
  mkdirSync(elsewhere, { mode: 0o700 });
  symlinkSync(elsewhere, join(linked, ".ace-local"));
  const link = launch(linked);
  assert.equal(link.status, 1);
  assert.match(link.stderr, /is a symbolic link/);
  assert.deepEqual(readdirSync(elsewhere), []);

  const open = newHome();
  launch(open);
  chmodSync(join(open, ".ace-local"), 0o755);
  const opened = launch(open);
  assert.equal(opened.status, 1);
  assert.match(opened.stderr, /Other users can open .*Run: chmod 700/);

  const foreign = newHome();
  mkdirSync(join(foreign, ".ace-local"), { mode: 0o700 });
  const unknown = launch(foreign);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /is not an ACE installation/);
  assert.deepEqual(readdirSync(join(foreign, ".ace-local")), []);
});

test("root, Windows, an old Node.js and a Compose project name in the environment stop before any write", () => {
  const cases = [
    [{ preload: ["process.geteuid=()=>0"] }, /Do not run ACE as root/],
    [{ preload: ['Object.defineProperty(process,"platform",{value:"win32"})'] }, /macOS and Linux only/],
    [{ preload: ['Object.defineProperty(process.versions,"node",{value:"22.12.0"})'] }, /Node.js 24 or newer. This is Node.js 22.12.0/],
    [{ env: { COMPOSE_PROJECT_NAME: "other" } }, /COMPOSE_PROJECT_NAME is set/],
    [{ env: { COMPOSE_FILE: "compose.yaml" } }, /COMPOSE_FILE is set/],
  ];
  for (const [how, message] of cases) {
    const home = newHome();
    const result = launch(home, how);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.deepEqual(readdirSync(home), []);
  }
});

test("a Compose project ace-local from another folder is refused", () => {
  const home = newHome();
  const refused = launch(home, { env: { FAKE_PS: "/somewhere/else" } });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Docker already has a Compose project named ace-local, from \/somewhere\/else/);
  const own = launch(home, { env: { FAKE_PS: join(home, ".ace-local") } });
  assert.ok(ranTheScript(own));
});

test("two first starts at once end with one tree", async () => {
  const home = newHome();
  const start = () =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [join(stage, "ace-local.mjs"), "start"], { ...options(home), stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("exit", (status) => resolve({ status, stderr }));
    });
  const results = await Promise.all([start(), start(), start()]);
  for (const result of results) {
    assert.equal(result.status, 1);
    assert.ok(ranTheScript(result), result.stderr);
  }
  assert.deepEqual(readdirSync(home), [".ace-local"]);
  assert.equal(files(join(home, ".ace-local")).length, files(join(stage, "payload")).length + 2);
});

test("a stage left by a stopped first start is removed, and the next start installs", () => {
  const home = newHome();
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  mkdirSync(join(home, `.ace-local-stage-${gone}/backend`), { recursive: true });
  writeFileSync(join(home, `.ace-local-stage-${gone}/start.sh`), "half");
  const result = launch(home);
  assert.ok(ranTheScript(result));
  assert.deepEqual(readdirSync(home), [".ace-local"]);
  assert.ok(existsSync(join(home, ".ace-local/ace-local.json")));
});
