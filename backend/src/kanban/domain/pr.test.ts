import assert from "node:assert/strict";
import { test } from "node:test";
import { PR_CHECK_SECONDS, gaveState, isDue, knownMerged, prKey, wordsToSave } from "./pr.js";

const NOW = new Date("2026-11-23T12:00:00.000Z");
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);

test("two addresses are one PR when they differ only in case or in a last slash", () => {
  const key = prKey("https://github.com/acme/web/pull/8");
  assert.equal(prKey("https://GITHUB.COM/ACME/WEB/pull/8/"), key);
  assert.equal(prKey("https://github.com/acme/web/pull/8/"), key);
  assert.notEqual(prKey("https://github.com/acme/web/pull/80"), key);
  assert.notEqual(prKey("https://github.com/acme/web/pull/8/files"), key);
  assert.notEqual(prKey("https://github.com/acme/api/pull/8"), key);
});

test("a PR is due when it was never checked, or none of its rows in the last minute", () => {
  assert.equal(PR_CHECK_SECONDS, 60);
  assert.equal(isDue([{ state: null, checkedAt: null }], NOW), true);
  assert.equal(isDue([{ state: "open", checkedAt: ago(60) }], NOW), true);
  assert.equal(isDue([{ state: "open", checkedAt: ago(59) }], NOW), false);
  assert.equal(isDue([{ state: null, checkedAt: ago(1) }], NOW), false);
});

test("one PR on several cards: one row checked in the last minute makes the whole PR not due", () => {
  assert.equal(isDue([{ state: null, checkedAt: null }, { state: "open", checkedAt: ago(10) }], NOW), false);
  assert.equal(isDue([{ state: null, checkedAt: null }, { state: "open", checkedAt: ago(61) }], NOW), true);
});

test("a PR merged on one card of the workspace is merged on every card that links it; it is never read again", () => {
  assert.equal(isDue([{ state: "merged", checkedAt: null }], NOW), false);
  assert.equal(isDue([{ state: "merged", checkedAt: ago(3600) }, { state: "merged", checkedAt: ago(10) }], NOW), false);
  for (const state of ["open", "draft", "closed"] as const) assert.equal(isDue([{ state, checkedAt: ago(3600) }], NOW), true);
  // A card links it after the merge: its row has no word yet, and it takes "merged" with no read.
  const rows = [{ state: "merged" as const, checkedAt: ago(3600) }, { state: null, checkedAt: null }];
  assert.equal(knownMerged(rows), true);
  assert.equal(isDue(rows, NOW), false);
  assert.equal(knownMerged([{ state: "open" }, { state: null }, { state: "closed" }]), false);
});

test("only a state counts as an answer: not unknown, not unanswered", () => {
  for (const read of ["open", "draft", "merged", "closed"] as const) assert.equal(gaveState(read), true);
  assert.equal(gaveState("unknown"), false);
  assert.equal(gaveState("unanswered"), false);
});

test("after a read: a state is saved, a PR not reached has no word, and one not answered keeps its word", () => {
  assert.deepEqual(
    wordsToSave([
      { id: 1, read: "open" },
      { id: 2, read: "draft" },
      { id: 3, read: "merged" },
      { id: 4, read: "closed" },
      { id: 5, read: "unknown" },
      { id: 6, read: "unanswered" },
    ]),
    [
      { id: 1, state: "open" },
      { id: 2, state: "draft" },
      { id: 3, state: "merged" },
      { id: 4, state: "closed" },
      { id: 5, state: null },
    ],
  );
});
