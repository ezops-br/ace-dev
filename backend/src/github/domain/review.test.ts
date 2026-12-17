import assert from "node:assert/strict";
import { test } from "node:test";
import { conflictStateOf, reviewStateOf, type ReviewAnswer } from "./review.js";

const review = (login: string, state: ReviewAnswer["state"]): ReviewAnswer => ({ login, state });

test("no review, a comment or a pending review is a wait", () => {
  assert.equal(reviewStateOf([]), "waiting");
  assert.equal(reviewStateOf([review("ana", "COMMENTED")]), "waiting");
  assert.equal(reviewStateOf([review("ana", "PENDING")]), "waiting");
  assert.equal(reviewStateOf([review("ana", "COMMENTED"), review("bo", "PENDING")]), "waiting");
});

test("one reviewer's approval is approved, and the last review of that reviewer decides", () => {
  assert.equal(reviewStateOf([review("ana", "APPROVED")]), "approved");
  // GitHub lists the reviews oldest first: a later comment does not take the approval away.
  assert.equal(reviewStateOf([review("ana", "APPROVED"), review("ana", "COMMENTED")]), "approved");
  assert.equal(reviewStateOf([review("ana", "APPROVED"), review("ana", "CHANGES_REQUESTED")]), "changes_requested");
  assert.equal(reviewStateOf([review("ana", "CHANGES_REQUESTED"), review("ana", "APPROVED")]), "approved");
  assert.equal(reviewStateOf([review("ana", "APPROVED"), review("ana", "DISMISSED")]), "waiting");
});

test("a request for changes wins over an approval, from any reviewer", () => {
  assert.equal(reviewStateOf([review("ana", "APPROVED"), review("bo", "CHANGES_REQUESTED")]), "changes_requested");
  assert.equal(reviewStateOf([review("ana", "CHANGES_REQUESTED"), review("bo", "APPROVED")]), "changes_requested");
  assert.equal(reviewStateOf([review("ana", "APPROVED"), review("bo", "DISMISSED")]), "approved");
});

test("GitHub's mergeable field: true, false, or null while it computes", () => {
  assert.equal(conflictStateOf(true), "none");
  assert.equal(conflictStateOf(false), "conflicts");
  assert.equal(conflictStateOf(null), "checking");
});
