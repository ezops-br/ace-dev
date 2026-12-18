import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_HERDR_VERSION } from "../domain/herdr-version.js";
import { firstMessage, HC_MISSING } from "./cli.js";

test("the missing Herdr message pins the install command and directs Windows users to Connect a computer", () => {
  assert.ok(HC_MISSING.includes(`| HC_VERSION=${MIN_HERDR_VERSION} sh`));
  assert.match(HC_MISSING, /On Windows, .*"Connect a computer"/);
});

const CARD = "Your card is 12 in ACE. Read it and its comments with the ACE tools, then follow the hints the tools give you.";

test("the first message names each folder, its repository and the card's branch", () => {
  assert.equal(
    firstMessage(12, ["acme/api", "acme/web"]),
    `${CARD} Your folder holds the repositories of the project: api (acme/api), web (acme/web). ` +
      "Each one is a git worktree on the branch ace/card-12. Commit and push that branch. " +
      "Never push to the default branch. Open one pull request for each repository you changed.",
  );
});

test("a project with no repository: the first message says the folder is empty", () => {
  assert.equal(firstMessage(12, []), `${CARD} This project has no repository: your folder is empty.`);
});
