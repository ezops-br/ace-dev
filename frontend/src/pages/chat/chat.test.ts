import assert from "node:assert/strict";
import { test } from "node:test";
import type { TurnWork } from "../../api.ts";
import { namedTarget, turnTime, workStatus } from "./chat.ts";

const work = (edit: Partial<TurnWork>): TurnWork => ({
  agentId: 1, agentName: "ace-dev", computerId: 2, computerName: "Sam's MacBook", state: "queued", reason: null, ...edit,
});

test("a target is named with its computer when it has one", () => {
  assert.equal(namedTarget("ace-dev", "Sam's MacBook"), "ace-dev on Sam's MacBook");
  assert.equal(namedTarget("ace-dev", null), "ace-dev");
});

test("a message with no work is only saved", () => {
  assert.deepEqual(workStatus(null), { kind: "grey", text: "Saved." });
});

test("waiting, working and done", () => {
  assert.deepEqual(workStatus(work({ state: "queued" })), { kind: "grey", text: "Waiting for ace-dev on Sam's MacBook." });
  assert.deepEqual(workStatus(work({ state: "running" })), { kind: "run", text: "ace-dev on Sam's MacBook is working on a reply." });
  assert.deepEqual(workStatus(work({ state: "completed" })), { kind: "ok", text: "Reply received from ace-dev on Sam's MacBook." });
});

test("an offline target and the failures that mean the same need a person", () => {
  const unreachable = { kind: "need", text: "Message saved. Could not reach ace-dev on Sam's MacBook." };
  assert.deepEqual(workStatus(work({ state: "offline" })), unreachable);
  for (const reason of ["offline", "agent_unavailable", "computer_unavailable"]) {
    assert.deepEqual(workStatus(work({ state: "failed", reason })), unreachable);
  }
});

test("a timeout and any other failure have their own words", () => {
  assert.deepEqual(workStatus(work({ state: "failed", reason: "timeout" })), {
    kind: "need",
    text: "Message saved. The reply from ace-dev on Sam's MacBook timed out.",
  });
  assert.deepEqual(workStatus(work({ state: "failed", reason: "crashed", computerName: null })), {
    kind: "need",
    text: "Message saved. ace-dev could not finish the reply.",
  });
});

test("the time of a message has the year only when it is not this year", () => {
  const now = new Date(2026, 10, 26, 12, 0);
  assert.equal(turnTime(new Date(2026, 10, 12, 9, 14).toISOString(), now), "12 Nov, 09:14");
  assert.equal(turnTime(new Date(2025, 10, 12, 9, 14).toISOString(), now), "12 Nov 2025, 09:14");
  assert.equal(turnTime("not a date", now), "");
});
