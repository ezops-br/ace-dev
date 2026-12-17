import assert from "node:assert/strict";
import { test } from "node:test";
import { type Pr, type PrState, prLabel, prStateTag } from "./api.ts";

const pr = (id: number, state: PrState | null): Pr => ({ id, url: `https://github.com/acme/api/pull/${id}`, state });

test("the state tag is null when no state is known", () => {
  assert.equal(prStateTag([]), null);
  assert.equal(prStateTag([pr(1, null)]), null);
});

test("the state tag is the word the PRs share", () => {
  assert.equal(prStateTag([pr(1, "open")]), "Open");
  assert.equal(prStateTag([pr(1, "merged"), pr(2, "merged")]), "Merged");
});

test("some PRs merged and not all: a count, and a PR with no state counts in the second number", () => {
  assert.equal(prStateTag([pr(1, "merged"), pr(2, "open")]), "1 of 2 merged");
  assert.equal(prStateTag([pr(1, "merged"), pr(2, null)]), "1 of 2 merged");
});

test("mixed states without a merge: the first of Open, Draft, Closed", () => {
  assert.equal(prStateTag([pr(1, "closed"), pr(2, "draft")]), "Draft");
  assert.equal(prStateTag([pr(1, "closed"), pr(2, "open")]), "Open");
});

test("a PR label names the repository and the number", () => {
  assert.equal(prLabel("https://github.com/acme/api/pull/151"), "api #151");
  assert.equal(prLabel("https://git.example.com/x/pull/9"), "PR #9");
  assert.equal(prLabel("https://example.com/other"), "Pull request");
});
