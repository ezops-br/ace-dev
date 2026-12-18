#!/usr/bin/env node
// `ace-local start` copies ACE from this package to one folder of the user, then runs ./start.sh
// there. The script does the rest (README.md, "Start"). This file uses only Node's own modules and
// asks the network for nothing.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { constants, homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const own = JSON.parse(readFileSync(new URL("package.json", import.meta.url), "utf8"));
const payload = fileURLToPath(new URL("payload", import.meta.url));
// The Compose project of the installation. A cloned copy keeps the project of its own folder.
const project = "ace-local";
// Written in the folder last, with the version: a folder without it was not made here.
const marker = "ace-local.json";

const fail = (...lines) => {
  console.error(lines.join("\n"));
  process.exit(1);
};
// A path the way a shell reads it back.
const quote = (path) => (/^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`);

if (process.argv.length !== 3 || process.argv[2] !== "start") {
  fail(`Usage: ${project} start`, "Copies ACE to a folder of yours, then starts it with Docker.");
}
if (process.platform !== "darwin" && process.platform !== "linux") fail("ACE runs on macOS and Linux only.");
if (Number(process.versions.node.split(".")[0]) < 24) {
  fail(`ACE needs Node.js 24 or newer. This is Node.js ${process.versions.node}.`);
}
const me = process.geteuid();
if (me === 0) fail("Do not run ACE as root. Run this command as your own user, without sudo.");
for (const name of ["COMPOSE_PROJECT_NAME", "COMPOSE_FILE"]) {
  if (process.env[name] && process.env[name] !== project) {
    fail(`${name} is set. It changes the Compose project of ACE. Unset it, then run this command again.`);
  }
}

const home = realpathSync(homedir());
if (lstatSync(home).uid !== me) fail(`Your home folder ${home} belongs to another user.`);
const dir = join(home, ".ace-local");

// The version installed in dir, or null when there is no dir. It stops on a folder ACE did not make.
function installed() {
  let folder;
  try {
    folder = lstatSync(dir);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const moveIt = "ACE does not use it. Move it away, then run this command again.";
  if (folder.isSymbolicLink()) fail(`${dir} is a symbolic link. ${moveIt}`);
  if (!folder.isDirectory()) fail(`${dir} is not a folder. ${moveIt}`);
  if (folder.uid !== me) fail(`${dir} belongs to another user. ${moveIt}`);
  if ((folder.mode & 0o777) !== 0o700) {
    fail(`Other users can open ${dir}, which holds the database password. Run: chmod 700 ${quote(dir)}`);
  }
  let version;
  try {
    ({ version } = JSON.parse(readFileSync(join(dir, marker), "utf8")));
  } catch {}
  if (typeof version !== "string") fail(`${dir} is not an ACE installation. ${moveIt}`);
  return version;
}

// A link or a device in the package could lead the copy out of the folder.
function plain(path) {
  const entry = lstatSync(path);
  if (entry.isFile() || entry.isDirectory()) return true;
  throw new Error(`The package holds ${path}, which is neither a file nor a folder.`);
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

// The first run builds the whole tree beside dir, then moves it into place in one step. A run that
// was stopped leaves no half tree in dir. When two first runs race, the second one keeps the tree of
// the first.
function install() {
  for (const name of readdirSync(home)) {
    const pid = /^\.ace-local-stage-(\d+)$/.exec(name)?.[1];
    if (pid && !alive(Number(pid))) rmSync(join(home, name), { recursive: true, force: true });
  }
  const stage = join(home, `.ace-local-stage-${process.pid}`);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage);
  try {
    chmodSync(stage, 0o700);
    cpSync(payload, stage, { recursive: true, filter: plain });
    // Compose reads this file beside compose.yaml, so `docker compose` in dir finds the same project.
    writeFileSync(join(stage, "compose.override.yaml"), `# The Compose project of this folder.\nname: ${project}\n`);
    writeFileSync(join(stage, marker), `${JSON.stringify({ version: own.version })}\n`);
    renameSync(stage, dir);
  } catch (error) {
    // Another first run moved its tree into place first: this run uses that tree.
    if (error.syscall !== "rename" || (error.code !== "EEXIST" && error.code !== "ENOTEMPTY")) throw error;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

let version = installed();
if (version === null) {
  install();
  version = installed();
}
const again = `npx ${own.name}@${version} start`;
if (version !== own.version) {
  fail(
    `ACE ${version} is installed in ${dir}. This is ${own.name} ${own.version}, which does not change it.`,
    "Start the installed version with:",
    `  ${again}`,
    "or, in its folder:",
    `  cd ${quote(dir)} && ./start.sh`,
  );
}

// Compose labels each container with the folder of its project. A container of the project ace-local
// from another folder belongs to something else. When Docker does not answer, ./start.sh says so.
const containers = spawnSync(
  "docker",
  ["ps", "-a", "--filter", `label=com.docker.compose.project=${project}`, "--format", '{{.Label "com.docker.compose.project.working_dir"}}'],
  { encoding: "utf8" },
);
if (containers.status === 0) {
  const others = [...new Set(containers.stdout.split("\n"))].filter((folder) => folder && folder !== dir);
  if (others.length > 0) {
    fail(
      `Docker already has a Compose project named ${project}, from ${others.join(", ")}.`,
      "ACE does not start over it. Stop and remove that project, then run this command again.",
    );
  }
}

console.log(`ACE ${version} is in ${dir}. Starting it with ./start.sh there.\n`);
// The script's output goes straight to the terminal and nowhere else: it shows the first password.
const child = spawn("sh", ["start.sh"], { cwd: dir, stdio: "inherit", env: { ...process.env, PWD: dir } });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
child.on("error", (error) => fail(`Could not run sh: ${error.message}`));
child.on("exit", (code, signal) => {
  const inDir = `cd ${quote(dir)} &&`;
  if (code === 0) {
    console.log(
      [
        "",
        `ACE is installed in ${dir}.`,
        `Stop it:          ${inDir} docker compose stop`,
        `Its logs:         ${inDir} docker compose logs`,
        `Lost password:    ${inDir} docker compose logs app   (the newest reset link, see README.md)`,
        `Start it again:   ${again}`,
      ].join("\n"),
    );
  } else {
    console.error(`\nACE is installed in ${dir}. Fix the problem above, then run this command again.`);
  }
  process.exit(code ?? 128 + constants.signals[signal]);
});
