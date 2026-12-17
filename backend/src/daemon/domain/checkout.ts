import type { Engine } from "../../identity/domain/engine.js";

// The folder of a run: one checkout of each repository of the card's project, written owner/name.
// Two repositories of one project never share a name (the server refuses it), so each one gets
// the folder of its name.

/**
 * How a run gets each repository. A git worktree keeps its git data in the shared clone, outside
 * the run folder, and the Codex sandbox lets the agent write only in the run folder. So a Codex
 * run gets a clone with its own git data in the run folder; a Claude Code run gets a worktree.
 */
export function checkoutKind(engine: Engine): "worktree" | "clone" {
  return engine === "codex" ? "clone" : "worktree";
}

/** The branch of a card in each repository. A second run on the card goes on from it. */
export function branchOf(cardId: number): string {
  return `ace/card-${cardId}`;
}

/**
 * Where the card's branch starts in a repository. When an earlier run pushed it, the new run goes
 * on from there, so its pushes update the same pull request. Else from the default branch.
 */
export function startOf(branch: string, pushed: boolean): string {
  return pushed ? `origin/${branch}` : "origin/HEAD";
}

/** The folder of a repository in the run folder: its name, without the owner. */
export function folderOf(repo: string): string {
  return repo.slice(repo.indexOf("/") + 1);
}

/** Where git gets a repository. The dev's own git setup signs in. */
export function cloneUrl(repo: string): string {
  return `https://github.com/${repo}.git`;
}

/** Why a run can not start: git could not get a repository. `gitLine` is the last line git wrote. */
export function couldNotGet(repo: string, gitLine: string): string {
  const line = gitLine.trim().replace(/\.*$/, ".");
  return `Could not get ${repo} with the git login of this computer: ${line} Check that \`git clone ${cloneUrl(repo)}\` works on this computer.`;
}

/**
 * The folders in `runs` that a daemon removes when it starts. Each daemon keeps its runs in a
 * folder named by its process id. A folder is left over when that process is no longer alive, or
 * when it is this daemon's own id: then an earlier daemon had the same id and is gone.
 */
export function leftovers(names: string[], self: number, alive: (pid: number) => boolean): string[] {
  return names.filter((name) => /^\d+$/.test(name) && (Number(name) === self || !alive(Number(name))));
}
