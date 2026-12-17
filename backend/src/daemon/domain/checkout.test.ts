import assert from "node:assert/strict";
import { test } from "node:test";
import { branchOf, checkoutKind, cloneUrl, couldNotGet, folderOf, leftovers, startOf } from "./checkout.js";

test("a card has one branch in every repository", () => {
  assert.equal(branchOf(12), "ace/card-12");
});

test("a Codex run gets a clone with its own git data, a Claude Code run a worktree of the shared clone", () => {
  assert.equal(checkoutKind("codex"), "clone");
  assert.equal(checkoutKind("claude"), "worktree");
});

test("the card's branch starts from the default branch, and goes on from where an earlier run pushed it", () => {
  assert.equal(startOf("ace/card-12", false), "origin/HEAD");
  assert.equal(startOf("ace/card-12", true), "origin/ace/card-12");
});

test("a repository gets the folder of its name, without the owner", () => {
  assert.equal(folderOf("acme/api"), "api");
  assert.equal(folderOf("acme/my.site"), "my.site");
});

test("git gets a repository from GitHub over https", () => {
  assert.equal(cloneUrl("acme/api"), "https://github.com/acme/api.git");
});

test("a repository git can not get: the sentence names it, gives git's line and the command to try", () => {
  const sentence =
    "Could not get acme/api with the git login of this computer: remote: Repository not found. " +
    "Check that `git clone https://github.com/acme/api.git` works on this computer.";
  assert.equal(couldNotGet("acme/api", "remote: Repository not found."), sentence);
  assert.equal(couldNotGet("acme/api", "remote: Repository not found"), sentence);
});

test("at start, the folders of daemons no longer alive are left over, and so is the daemon's own", () => {
  const alive = (pid: number) => pid === 200;
  assert.deepEqual(leftovers(["100", "200", "300"], 300, alive), ["100", "300"]);
});

test("a folder that is not named by a process id is never removed", () => {
  assert.deepEqual(leftovers(["notes", ".DS_Store", "12a"], 1, () => false), []);
});
