import assert from "node:assert/strict";
import { test } from "node:test";
import { NotYours, STATE_MINUTES, checkState, newState } from "./state.js";

const NOW = new Date("2026-11-14T10:00:00.000Z");
const ana = { workspaceId: 1, userId: 7 };
const expected = { ...ana, purposes: ["connect", "link"] as const, now: NOW };
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60 * 1000);

test("a new state names the workspace, the human and the purpose, and lasts 10 minutes", () => {
  assert.equal(STATE_MINUTES, 10);
  assert.deepEqual(newState(ana, "connect", NOW), {
    workspaceId: 1,
    userId: 7,
    purpose: "connect",
    expiresAt: later(10).getTime(),
    choices: [],
  });
  assert.deepEqual(newState(ana, "pick", NOW, [{ id: 5, account: "acme" }]).choices, [{ id: 5, account: "acme" }]);
});

test("the state is accepted for its own workspace, human and purpose, until it expires", () => {
  const state = newState(ana, "link", NOW);
  assert.equal(checkState(state, { ...expected, purposes: ["connect", "link"] }), state);
  assert.equal(checkState(state, { ...expected, purposes: ["link"], now: later(9.99) }), state);
});

test("an expired state is refused", () => {
  const state = newState(ana, "link", NOW);
  assert.throws(() => checkState(state, { ...expected, purposes: ["link"], now: later(10) }), NotYours);
  assert.throws(() => checkState(state, { ...expected, purposes: ["link"], now: later(60) }), NotYours);
});

test("a state of another workspace, another human or another purpose is refused", () => {
  const state = newState(ana, "connect", NOW);
  const refused = (changes: object) => assert.throws(() => checkState(state, { ...expected, purposes: ["connect"], ...changes }), NotYours);
  refused({ workspaceId: 2 });
  refused({ userId: 8 });
  refused({ purposes: ["link"] });
  refused({ purposes: ["pick"] });
});

test("a state whose signature did not match is refused, with the sentence for the web", () => {
  assert.throws(() => checkState(null, { ...expected, purposes: ["link"] }), {
    message: "This GitHub sign-in expired or is not yours. Start again.",
  });
});
