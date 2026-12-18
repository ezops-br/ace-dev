import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

// Standalone installer/daemon smoke test. Only the loopback ACE server replies are fixtures.
// From the repo root: node backend/test/install/connect.mjs backend
const backend = resolve(process.argv[2] ?? "backend");
const { daemonCommand } = await import(pathToFileURL(resolve(backend, "../frontend/src/pages/people-commands.ts")));
const windows = process.platform === "win32";
const platform = windows ? "windows" : process.platform === "darwin" ? "macos" : "linux";
const script = windows ? "connect.ps1" : "connect.sh";
const names = [script, "daemon.mjs"];
const assets = new Map(await Promise.all(names.map(async (name) => [
  `/api/install/${name}`,
  await readFile(join(backend, name === "daemon.mjs" ? "dist" : "install", name)),
])));
// The daemon travels alone, so the copy served to a computer must carry the Zod license.
const zodLicense = await readFile(join(backend, "node_modules/zod/LICENSE"), "utf8");
const daemon = assets.get("/api/install/daemon.mjs").toString().replaceAll("\r\n", "\n");
assert.ok(daemon.includes(zodLicense.trim().replaceAll("\r\n", "\n")), "missing Zod license");
const token = randomUUID();
let revoked = false;
const events = [];
const fixture = createServer((req, res) => {
  const path = (req.url ?? "").split("?")[0];
  if (req.method === "GET" && assets.has(path)) {
    assert.equal(req.headers.authorization, undefined, "public downloads use no token");
    events.push(path);
    res.writeHead(200, { "Content-Type": path.endsWith(".ps1") ? "text/plain; charset=utf-8" : "application/javascript" });
    res.end(assets.get(path));
    return;
  }
  const response = {
    "/api/daemon/runs/fail-running": { failed: [] },
    "/api/daemon/runs/take": { run: null },
    "/api/daemon/planning/take": { request: null },
  }[path];
  if (req.method !== "POST" || response === undefined) {
    res.writeHead(404).end();
    return;
  }
  if (req.headers.authorization !== `Bearer ${token}` || revoked) {
    events.push(`${path}:401`);
    res.writeHead(401, { "Content-Type": "application/json" }).end('{"error":"Unauthorized"}');
    return;
  }
  events.push(path);
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(response));
});

const scratch = await mkdtemp(join(tmpdir(), "ace connect "));
const home = join(scratch, "home");
const folder = join(scratch, "blank");
const standardEnv = /^(comspec|programfiles(?:\(x86\))?|programdata|os|pathext|processor_architecture|processor_architew6432|systemdrive|systemroot|windir)$/i;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => standardEnv.test(key)));
Object.assign(env, {
  HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, "local"), APPDATA: join(home, "appdata"),
  TEMP: join(home, "temp"), TMP: join(home, "temp"), TMPDIR: join(home, "temp"),
  // A readiness check can start a persistent Herdr Core. Give this test its own session.
  HC_SESSION: "ace-" + randomUUID().slice(0, 8), XDG_RUNTIME_DIR: scratch,
  XDG_STATE_HOME: join(home, "state"), XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"),
  POWERSHELL_TELEMETRY_OPTOUT: "1",
});

let child;
let childOutput = "";
let exited = false;
let launchError;
let exitCode;
const system32 = windows ? join(process.env.SystemRoot, "System32") : "";
const shell = windows ? join(system32, "WindowsPowerShell", "v1.0", "powershell.exe") : "/bin/sh";
env.PATH = windows ? system32 : join(scratch, "bin");
const until = async (predicate, milliseconds) => {
  const end = Date.now() + milliseconds;
  do {
    if (predicate()) return true;
    if (launchError) throw new Error(`Shell launch failed (${launchError.code ?? "unknown"})`);
    if (exited) return false;
    await sleep(100);
  } while (Date.now() < end);
  return predicate();
};

try {
  await Promise.all([folder, env.LOCALAPPDATA, env.APPDATA, env.TEMP].map((path) => mkdir(path, { recursive: true })));
  // Exclude host Node, Herdr and agent accounts. Make Unix child tools fail if the token leaks.
  if (!windows) {
    // macOS can have a long TMPDIR and a 103-byte limit on Unix socket paths.
    env.HC_SOCKET = join(scratch, "hc.sock");
    await mkdir(env.PATH);
    for (const name of ["curl", "tar", "gzip", "shasum", "sha256sum", "mkdir", "mktemp", "mv", "rm", "uname", "sh", "env"]) {
      const found = spawnSync("/bin/sh", ["-c", "command -v " + name], { encoding: "utf8" });
      if (found.status !== 0) continue;
      const target = join(env.PATH, name);
      if (name === "sh" || name === "env") await symlink(found.stdout.trim(), target);
      else await writeFile(target,
        '#!/bin/sh\nif [ -n "${ACE_TOKEN:-}" ]; then echo "Unexpected credential inheritance" >&2; exit 91; fi\nexec "' +
        found.stdout.trim() + '" "$@"\n', { mode: 0o700 });
    }
  }
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const base = `http://127.0.0.1:${fixture.address().port}`;
  const command = daemonCommand(platform, base, token);
  assert.ok(command.includes(`${base}/api/install/${script}`) && !command.includes("\n"), "expected one local command");
  const commandPath = join(scratch, script);
  await writeFile(commandPath, command + (windows ? "\nexit $LASTEXITCODE\n" : "\n"), { mode: 0o600 });
  const flags = windows ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"] : [];
  child = spawn(shell, [...flags, commandPath], {
    env, cwd: folder, detached: process.platform !== "win32", windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  child.on("error", (error) => { launchError = error; });
  child.on("exit", (code) => { exitCode = code; exited = true; });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { childOutput += chunk; });
  assert.ok(await until(() => events.filter((event) => event === "/api/daemon/runs/take").length >= 2, 150_000),
    "expected repeated authorized polls from the real bundled daemon");
  assert.equal(events[0], "/api/install/" + script);
  const nodeVersion = childOutput.match(/Installing Node\.js (v\d+\.\d+\.\d+) for /)?.[1];
  assert.ok(nodeVersion, "must provision Node.js on this clean path");
  if (!windows) {
    const license = await readFile(join(home, ".ace", "runtime", `node-${nodeVersion}.LICENSE`), "utf8");
    assert.match(license, /Copyright Node\.js contributors/i);
  }
  assert.ok(childOutput.includes("Installing Herdr Core"), "must provision Herdr Core");
  assert.ok(events.includes("/api/install/daemon.mjs"));
  assert.ok(events.includes("/api/daemon/runs/fail-running"));
  revoked = true;
  assert.ok(await until(() => exited, 15_000), "daemon/launcher must stop after revocation");
  assert.ok(events.some((event) => event.endsWith(":401")), "daemon must observe revocation");
  assert.equal(exitCode, 1, "launcher must preserve revoked daemon exit status");
  console.log(JSON.stringify({ os: process.platform, arch: process.arch,
    runnerNode: process.version, proof: "real frontend command, installer, and daemon with fixture ACE replies", events, exitCode }));
} catch (error) {
  console.error(JSON.stringify({ os: process.platform, arch: process.arch, events, exitCode,
    error: String(error).replaceAll(token, "[redacted]"), childOutput: childOutput.replaceAll(token, "[redacted]") }));
  process.exitCode = 1;
} finally {
  if (child?.pid && !exited) {
    if (process.platform === "win32") spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    else try { process.kill(-child.pid, "SIGTERM"); } catch (error) { if (error.code !== "ESRCH") throw error; }
  }
  fixture.closeAllConnections();
  fixture.close();
  // On Windows the core keeps the launch folder and its executable locked after the daemon exits.
  const core = childOutput.match(/^Herdr Core for this computer: (.+)$/m)?.[1];
  if (core?.startsWith(join(home, ".ace", "runtime", "herdr-"))) {
    const stopped = spawnSync(core, ["server", "stop"], { env, cwd: home, windowsHide: true, timeout: 15_000 });
    assert.equal(stopped.status, 0, "could not stop the installer's isolated Herdr Core");
  }
  await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
}
