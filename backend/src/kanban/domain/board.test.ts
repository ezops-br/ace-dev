import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReviewer, placedOrder, reviewStatus } from "./board.js";

test("only a human can review, with a reason tied to the open occurrence", () => {
  assert.throws(() => checkReviewer({ kind: "agent", role: "owner", userId: 7 }), /Only a human/);
  for (const decision of ["approve", "request_changes"] as const) {
    const input = { decision, occurrence: 2, reason: "Checked the fixture." };
    assert.throws(() => reviewStatus({ ...input, reason: "   " }, 1, undefined, "review", 2), /reason/);
    assert.throws(() => reviewStatus(input, 1, undefined, "review", 3), /review has ended/);
    assert.throws(() => reviewStatus(input, 1, undefined, "done", 2), /review has ended/);
    assert.equal(reviewStatus(input, 1, undefined, "review", 2), decision === "approve" ? "done" : "in_progress");
  }
});

test("relative placement keeps other tickets in order, including hidden ones", () => {
  const ids = [11, 20, 14, 19];
  assert.deepEqual(placedOrder(ids, { cardId: 19, anchorId: 20, side: "before" }), [11, 19, 20, 14]);
  assert.deepEqual(placedOrder(ids, { cardId: 11, anchorId: 14, side: "after" }), [20, 14, 11, 19]);
});
