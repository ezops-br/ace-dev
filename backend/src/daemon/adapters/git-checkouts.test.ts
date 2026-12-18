import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { gitCheckouts } from "./git-checkouts.js";

// Local git only. Each test has a throwaway HOME whose git config sends https://github.com/ to
// local bare remotes: `origin` keeps the real URL, and nothing leaves this computer.

const BRANCH = "ace/card-5";
const FETCH = "remote.origin.fetch=+refs/heads/*:refs/remotes/origin/*";

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
}

/** The repository's own git config, without the core lines git init writes. */
function localConfig(repo: string): string[] {
  const plain = /^core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks)=/;
  return git(repo, "config", "--local", "--list").split("\n").filter((line) => !plain.test(line));
}

/** The folders git knows as worktrees of a clone, the clone's own first. */
function worktrees(clone: string): string[] {
  return git(clone, "worktree", "list", "--porcelain").split("\n").flatMap((line) => (line.startsWith("worktree ") ? [line.slice(9)] : []));
}

function commit(repo: string, file: string): void {
  writeFileSync(join(repo, file), "work\n");
  git(repo, "add", file);
  git(repo, "commit", "--quiet", "-m", `Add ${file}`);
}

async function world(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ace-checkouts-test-")));
  const saved = { ...process.env };
  for (const key of Object.keys(process.env)) if (key.startsWith("GIT_") || key === "XDG_CONFIG_HOME") delete process.env[key];
  process.env.HOME = dir;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  await writeFile(
    join(dir, ".gitconfig"),
    `[user]\n\tname = ACE Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n` +
      `[url "file://${dir}/remotes/"]\n\tinsteadOf = https://github.com/\n`,
  );
  t.after(async () => {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, saved);
    await rm(dir, { recursive: true, force: true });
  });
  const root = join(dir, "ace");
  return {
    root,
    checkouts: gitCheckouts(root, process.pid, () => {}),
    bare: (repo: string) => join(dir, "remotes", `${repo}.git`),
    shared: (repo: string) => join(root, "repos", repo),
    /** A remote for `repo` with one commit on main. Returns that commit. */
    remote(repo: string): string {
      const seed = join(dir, "seeds", repo);
      git(dir, "init", "--quiet", "--bare", join(dir, "remotes", `${repo}.git`));
      git(dir, "init", "--quiet", seed);
      writeFileSync(join(seed, "README.md"), `# ${repo}\n`);
      git(seed, "add", "README.md");
      git(seed, "commit", "--quiet", "-m", "First commit");
      git(seed, "push", "--quiet", join(dir, "remotes", `${repo}.git`), "HEAD:refs/heads/main");
      return git(seed, "rev-parse", "HEAD");
    },
  };
}

test("a Codex run gets a clone with its own git data: the real remote as origin, the card's branch at the default branch, no credential and no link to the shared clone", async (t) => {
  const w = await world(t);
  const main = w.remote("acme/api");
  const folder = await w.checkouts.make(1, "codex", ["acme/api"], BRANCH);
  const repo = join(folder, "api");
  assert.ok((await stat(join(repo, ".git"))).isDirectory());
  assert.equal(git(repo, "rev-parse", "--git-common-dir"), ".git");
  // The whole config: no credential, no hooks path, no upstream, no other remote.
  assert.deepEqual(localConfig(repo), ["remote.origin.url=https://github.com/acme/api.git", FETCH]);
  await assert.rejects(stat(join(repo, ".git", "objects", "info", "alternates")), { code: "ENOENT" });
  // No hardlink either: no file of its git data is also a file of the shared clone.
  for (const file of await readdir(join(repo, ".git", "objects"), { recursive: true })) {
    const found = await stat(join(repo, ".git", "objects", file));
    if (found.isFile()) assert.equal(found.nlink, 1, file);
  }
  assert.equal(git(repo, "symbolic-ref", "HEAD"), `refs/heads/${BRANCH}`);
  assert.equal(git(repo, "rev-parse", "HEAD"), main);
  assert.equal(git(repo, "symbolic-ref", "refs/remotes/origin/HEAD"), "refs/remotes/origin/main");
  assert.equal(await readFile(join(repo, "README.md"), "utf8"), "# acme/api\n");
  assert.equal(git(repo, "status", "--porcelain"), "");
  assert.deepEqual(worktrees(w.shared("acme/api")), [w.shared("acme/api")]);
});

test("a Codex run survives prune, gc and the loss of the shared clone, then commits and pushes the exact commit on the card's branch", async (t) => {
  const w = await world(t);
  w.remote("acme/api");
  const repo = join(await w.checkouts.make(1, "codex", ["acme/api"], BRANCH), "api");
  const shared = w.shared("acme/api");
  git(shared, "worktree", "prune");
  git(shared, "gc", "--quiet", "--prune=now");
  await rm(shared, { recursive: true, force: true });
  git(repo, "fsck", "--full", "--no-dangling");
  commit(repo, "codex.txt");
  const made = git(repo, "rev-parse", "HEAD");
  git(repo, "push", "--quiet", "origin", BRANCH);
  const bare = w.bare("acme/api");
  assert.equal(git(bare, "rev-parse", `refs/heads/${BRANCH}`), made);
  assert.deepEqual(git(bare, "for-each-ref", "--format=%(refname)", "refs/heads").split("\n"), [`refs/heads/${BRANCH}`, "refs/heads/main"]);
});

test("a second Codex run of the card starts from the card's branch that the first run pushed", async (t) => {
  const w = await world(t);
  const main = w.remote("acme/api");
  const first = join(await w.checkouts.make(1, "codex", ["acme/api"], BRANCH), "api");
  commit(first, "one.txt");
  git(first, "push", "--quiet", "origin", BRANCH);
  const pushed = git(first, "rev-parse", "HEAD");
  await w.checkouts.remove(1, ["acme/api"]);
  const second = join(await w.checkouts.make(2, "codex", ["acme/api"], BRANCH), "api");
  assert.notEqual(pushed, main);
  assert.equal(git(second, "rev-parse", "HEAD"), pushed);
  assert.equal(git(second, "symbolic-ref", "HEAD"), `refs/heads/${BRANCH}`);
  assert.equal(git(second, "rev-parse", "refs/remotes/origin/main"), main);
  assert.deepEqual(localConfig(second), ["remote.origin.url=https://github.com/acme/api.git", FETCH]);

  // The shared clone lost origin/HEAD: the retry still starts from the pushed card branch.
  await w.checkouts.remove(2, ["acme/api"]);
  // git 2.48+ makes origin/HEAD again on fetch unless told not to; older git ignores this key.
  git(w.shared("acme/api"), "config", "remote.origin.followRemoteHEAD", "never");
  git(w.shared("acme/api"), "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
  const third = join(await w.checkouts.make(3, "codex", ["acme/api"], BRANCH), "api");
  assert.equal(git(third, "rev-parse", "HEAD"), pushed);
  assert.equal(git(third, "symbolic-ref", "HEAD"), `refs/heads/${BRANCH}`);
  assert.equal(git(third, "for-each-ref", "--format=%(refname)", "refs/remotes/origin/HEAD"), "");
});

test("a Codex run of a project with two repositories gets each one in the folder of its name, with its own git data and real origin, beside the review image", async (t) => {
  const w = await world(t);
  w.remote("acme/api");
  w.remote("acme/web");
  const image = Buffer.from("review image bytes").toString("base64");
  const folder = await w.checkouts.make(1, "codex", ["acme/api", "acme/web"], BRANCH, image);
  assert.deepEqual((await readdir(folder)).sort(), ["@review", "api", "web"]);
  for (const name of ["api", "web"]) {
    const repo = join(folder, name);
    assert.ok((await stat(join(repo, ".git"))).isDirectory());
    assert.deepEqual(localConfig(repo), [`remote.origin.url=https://github.com/acme/${name}.git`, FETCH]);
    assert.equal(git(repo, "symbolic-ref", "HEAD"), `refs/heads/${BRANCH}`);
    assert.equal(await readFile(join(repo, "README.md"), "utf8"), `# acme/${name}\n`);
  }
  assert.equal(await readFile(join(folder, "@review", "image.png"), "base64"), image);
  assert.equal((await stat(join(folder, "@review", "image.png"))).mode & 0o777, 0o600);
});

test("the folder of a Codex run goes with remove, also when make stopped half way, and a later daemon removes one left over", async (t) => {
  const w = await world(t);
  w.remote("acme/api");
  const done = await w.checkouts.make(1, "codex", ["acme/api"], BRANCH);
  await w.checkouts.remove(1, ["acme/api"]);
  await assert.rejects(stat(done), { code: "ENOENT" });

  // acme/gone has no remote: make stops after it made the clone of acme/api in the run folder.
  await assert.rejects(w.checkouts.make(2, "codex", ["acme/api", "acme/gone"], BRANCH), { message: /^Could not get acme\/gone with the git login/ });
  const half = join(w.root, "runs", String(process.pid), "2");
  assert.ok((await stat(join(half, "api", ".git"))).isDirectory());
  await w.checkouts.remove(2, ["acme/api", "acme/gone"]);
  await assert.rejects(stat(half), { code: "ENOENT" });

  const left = await w.checkouts.make(3, "codex", ["acme/api"], BRANCH);
  // A new daemon with the same process id: the run folders of that id are left over.
  await gitCheckouts(w.root, process.pid, () => {}).removeLeftovers();
  await assert.rejects(stat(left), { code: "ENOENT" });
  assert.deepEqual(worktrees(w.shared("acme/api")), [w.shared("acme/api")]);
});

test("a Claude Code run still gets a worktree of the shared clone, on the card's branch with no upstream, that the shared clone forgets on remove", async (t) => {
  const w = await world(t);
  const main = w.remote("acme/api");
  const folder = await w.checkouts.make(1, "claude", ["acme/api"], BRANCH);
  const repo = join(folder, "api");
  assert.ok((await stat(join(repo, ".git"))).isFile());
  assert.equal(git(repo, "symbolic-ref", "HEAD"), `refs/heads/${BRANCH}`);
  assert.equal(git(repo, "rev-parse", "HEAD"), main);
  assert.throws(() => git(repo, "rev-parse", "--abbrev-ref", "@{upstream}"));
  assert.deepEqual(worktrees(w.shared("acme/api")), [w.shared("acme/api"), repo]);
  await w.checkouts.remove(1, ["acme/api"]);
  await assert.rejects(stat(folder), { code: "ENOENT" });
  assert.deepEqual(worktrees(w.shared("acme/api")), [w.shared("acme/api")]);
});
