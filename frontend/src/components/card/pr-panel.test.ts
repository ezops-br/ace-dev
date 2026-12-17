import assert from "node:assert/strict";
import { test } from "node:test";
import type { MergeGroup, MergePanel, ReviewGroup } from "../../api.ts";
import { DOWN, LIMITED, POLL_MS, mergePollDelay, panelNote, pullHint, reviewNeedsPerson } from "./pr-panel.ts";

const panel = (edit: Partial<MergePanel>): MergePanel => ({ state: "ready", groups: [], ...edit });
const group = (edit: Partial<MergeGroup>): MergeGroup => ({ id: 1, url: "https://github.com/acme/api/pull/1", ...edit });
const run = (result: "running" | "passed" | "failed" | "cancelled" | null) => ({ id: 1, name: "CI", url: "u", result });

test("a final panel is not read again", () => {
  assert.equal(mergePollDelay(undefined, null), false);
  assert.equal(mergePollDelay(panel({ groups: [group({ workflows: [run("passed"), run("failed")] })] }), null), false);
  assert.equal(mergePollDelay(panel({ state: "no_installation" }), null), false);
});

test("a panel that is not final is read again in 30 seconds", () => {
  assert.equal(mergePollDelay(panel({ state: "temporarily_unavailable" }), null), POLL_MS);
  assert.equal(mergePollDelay(panel({ groups: [group({ temporary: true })] }), null), POLL_MS);
  assert.equal(mergePollDelay(panel({ groups: [group({ workflows: [run("running")] })] }), null), POLL_MS);
});

test("GitHub's longer wait is kept, a shorter one is not used", () => {
  assert.equal(mergePollDelay(panel({ retryAfterMs: 90_000 }), null), 90_000);
  assert.equal(mergePollDelay(panel({ retryAfterMs: 1_000 }), null), POLL_MS);
});

test("a refusal below 500 stops the reads, a failure goes on", () => {
  assert.equal(mergePollDelay(undefined, { status: 403 }), false);
  assert.equal(mergePollDelay(undefined, { status: 502 }), POLL_MS);
  assert.equal(mergePollDelay(undefined, {}), POLL_MS);
});

test("the note of a panel without blocks", () => {
  const none = (edit: Partial<MergePanel>, owner = false) => panelNote({ panel: panel(edit), error: null, owner });
  assert.deepEqual(panelNote({ panel: undefined, error: null, owner: false }), { text: "Loading." });
  assert.match(none({ state: "app_off" })!.text, /no GitHub App/);
  assert.deepEqual(none({ state: "no_installation" }, true), {
    text: "Connect GitHub to see what ran after a merge:",
    connect: true,
  });
  assert.match(none({ state: "no_installation" })!.text, /An owner of this workspace can do it on Integrations\.$/);
  assert.equal(none({ state: "temporarily_unavailable" })!.text, DOWN);
  assert.equal(none({ state: "rate_limited" })!.text, LIMITED);
  assert.equal(none({ state: "ready" }), null);
});

test("a read that failed says the server's sentence below 500 and the GitHub line otherwise", () => {
  assert.equal(panelNote({ panel: undefined, error: { status: 403, message: "Not yours." }, owner: false })!.text, "Not yours.");
  assert.equal(panelNote({ panel: undefined, error: { status: 500, message: "boom" }, owner: false })!.text, DOWN);
  assert.equal(panelNote({ panel: undefined, error: { message: "network" }, owner: false })!.text, DOWN);
});

test("the hint of a PR with no workflow", () => {
  assert.equal(pullHint(group({ note: "A note." })), "A note.");
  assert.equal(pullHint(group({ state: "merged" })), "No workflow has run on this merge yet.");
  assert.equal(pullHint(group({ state: "closed" })), "Closed with no merge. Nothing ran from it.");
  assert.equal(pullHint(group({ state: "open" })), "Its workflows show here after the merge.");
  assert.equal(pullHint(group({})), "Its workflows show here after the merge.");
});

test("changes requested and conflicts need a person; waiting, approved and checking do not", () => {
  const review = (edit: Partial<ReviewGroup>): ReviewGroup => ({
    id: 1,
    url: "u",
    review: "waiting",
    conflicts: "none",
    base: "main",
    ...edit,
  });
  assert.equal(reviewNeedsPerson(review({ review: "changes_requested" })), true);
  assert.equal(reviewNeedsPerson(review({ conflicts: "conflicts" })), true);
  assert.equal(reviewNeedsPerson(review({})), false);
  assert.equal(reviewNeedsPerson(review({ review: "approved", conflicts: "checking" })), false);
});
