import { execFile } from "node:child_process";
import { access, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Checkouts } from "../application/ports.js";
import { checkoutKind, cloneUrl, couldNotGet, folderOf, leftovers, startOf } from "../domain/checkout.js";

/** The longest one git call may take. The first clone of a big repository is the slowest. */
const GIT_MINUTES = 10;

/**
 * Runs git with an argument list, never through a shell. Returns what it printed, or throws its
 * last line. Git uses the dev's own login, and must fail instead of waiting for a password that
 * nobody types: no terminal prompt, and SSH in batch mode unless the dev set their own SSH command.
 */
function git(args: string[]): Promise<string> {
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
  };
  return new Promise((resolve, reject) => {
    execFile("git", args, { env, timeout: GIT_MINUTES * 60_000 }, (error, stdout, stderr) => {
      if (error === null) return resolve(stdout);
      if (error.killed) return reject(new Error(`git took more than ${GIT_MINUTES} minutes.`));
      const last = stderr.split("\n").map((line) => line.trim()).filter((line) => line !== "").at(-1);
      reject(new Error(last ?? error.message));
    });
  });
}

/** True while process `pid` runs. EPERM: it runs, as another user. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const exists = (path: string) => access(path).then(() => true, () => false);

/**
 * Run folders with git checkouts, under `root` (~/.ace):
 * - `repos/<owner>/<name>`: one clone of each repository, shared by the runs and daemons of this computer;
 * - `runs/<pid>/<run id>`: the folder of one run of the daemon with process id `pid`. It holds a
 *   worktree of the shared clone, or for a Codex run a clone with its own git data.
 */
export function gitCheckouts(root: string, pid: number, log: (line: string) => void): Checkouts {
  const runs = join(root, "runs");
  const runFolder = (runId: number) => join(runs, String(pid), String(runId));
  const cloneOf = (repo: string) => join(root, "repos", repo);

  /** The clone of a repository, made the first time a run needs it. */
  async function cloned(repo: string, run: string): Promise<string> {
    const clone = cloneOf(repo);
    if (await exists(clone)) return clone;
    // Under a temporary name in the run folder: a clone that does not finish goes with that folder.
    const temp = join(run, `.clone-${folderOf(repo)}`);
    log(`Cloning ${repo} into ${clone}`);
    await git(["clone", "--no-checkout", "--", cloneUrl(repo), temp]);
    await mkdir(dirname(clone), { recursive: true });
    await rename(temp, clone);
    return clone;
  }

  return {
    async removeLeftovers() {
      const names = await readdir(runs).catch(() => []);
      for (const name of leftovers(names, pid, alive)) {
        await rm(join(runs, name), { recursive: true, force: true });
        log(`Removed ${join(runs, name)}: the daemon that made it is gone.`);
      }
    },

    async make(runId, engine, repos, branch, reviewImage) {
      const run = runFolder(runId);
      // Mode 0700: what this makes under the dev's home, ~/.ace included, is the dev's only.
      await mkdir(run, { recursive: true, mode: 0o700 });
      for (const repo of repos) {
        try {
          const clone = await cloned(repo, run);
          await git(["-C", clone, "fetch", "--prune", "origin"]);
          // Forget the worktrees whose folders are gone, so the card's branch is free again.
          await git(["-C", clone, "worktree", "prune"]);
          const pushed = await git(["-C", clone, "for-each-ref", "--format=%(refname)", `refs/remotes/origin/${branch}`]);
          // No upstream: the branch the run starts from is never the one a plain `git push` updates.
          const start = startOf(branch, pushed.trim() !== "");
          const path = join(run, folderOf(repo));
          if (checkoutKind(engine) === "worktree") {
            await git(["-C", clone, "worktree", "add", "--no-track", "-B", branch, path, start]);
          } else {
            // Git copies the objects through its own protocol, as from a remote: no hardlink, no
            // alternates and no worktree link point back to the shared clone. So the agent can not
            // write there, and a prune or gc there can not break this clone. Origin is the real
            // remote, with no credential, and has the remote branches of the shared clone.
            await git(["init", "--quiet", path]);
            await git(["-C", path, "remote", "add", "origin", cloneUrl(repo)]);
            await git(["-C", path, "fetch", "--quiet", "--", clone, "+refs/remotes/origin/*:refs/remotes/origin/*"]);
            // The default branch, when the shared clone knows it. A clone that lost it can still
            // start a retry from the pushed card branch.
            const head = (await git(["-C", clone, "for-each-ref", "--format=%(symref)", "refs/remotes/origin/HEAD"])).trim();
            if (head !== "") await git(["-C", path, "symbolic-ref", "refs/remotes/origin/HEAD", head]);
            await git(["-C", path, "checkout", "--quiet", "--no-track", "-B", branch, start]);
          }
        } catch (error) {
          throw new Error(couldNotGet(repo, error instanceof Error ? error.message : String(error)));
        }
      }
      if (reviewImage) {
        await mkdir(join(run, "@review"), { mode: 0o700 });
        await writeFile(join(run, "@review", "image.png"), Buffer.from(reviewImage, "base64"), { mode: 0o600, flag: "wx" });
      }
      return run;
    },

    async remove(runId, repos) {
      await rm(runFolder(runId), { recursive: true, force: true });
      // The shared clones forget the worktrees that were in it. `make` prunes again, so a failure here changes nothing.
      for (const repo of repos) await git(["-C", cloneOf(repo), "worktree", "prune"]).catch(() => {});
    },
  };
}
