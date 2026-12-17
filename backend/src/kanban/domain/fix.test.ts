import assert from "node:assert/strict";
import { test } from "node:test";
import { failedWorkflow } from "./fix.js";

const PR = "https://github.com/acme/api/pull/151";
const SHA = "3f2a91c" + "0".repeat(33);
const run = (id: number, result: "running" | "passed" | "failed" | "cancelled" | null) => ({
  id,
  name: "Build and deploy",
  url: `https://github.com/acme/api/actions/runs/${id}`,
  result,
});

test("a failed run of a merged PR, with its merge commit, is the run a fix card is made from", () => {
  const facts = failedWorkflow([{ url: PR, mergeSha: SHA, workflows: [run(1, "passed"), run(7, "failed")] }], 7);
  assert.deepEqual(facts, { workflow: run(7, "failed"), prUrl: PR, mergeSha: SHA });
});

test("a run ACE did not list, or one that is not failed now, makes no fix card", () => {
  const runs = [{ url: PR, mergeSha: SHA, workflows: [run(1, "running"), run(2, "passed"), run(3, "cancelled"), run(4, null)] }];
  assert.equal(failedWorkflow(runs, 99), null);
  for (const id of [1, 2, 3, 4]) assert.equal(failedWorkflow(runs, id), null);
});

test("a failed run whose merge commit ACE does not know makes no fix card", () => {
  assert.equal(failedWorkflow([{ url: PR, workflows: [run(7, "failed")] }], 7), null);
});

test("the run is found on any merged PR of the card", () => {
  const other = "https://github.com/acme/web/pull/9";
  const facts = failedWorkflow([
    { url: PR, mergeSha: SHA, workflows: [] },
    { url: other, mergeSha: SHA, workflows: [run(7, "failed")] },
  ], 7);
  assert.equal(facts?.prUrl, other);
});
