import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { PlanningError, planningClaim, type PlanningOutcome } from "../domain/planning.js";
import { AceUnreachable } from "../domain/run.js";
import type { Clock, PlanningHarness, PlanningQueue } from "./ports.js";
import { planningWorker } from "./planning.js";

const claim = planningClaim.parse({
  id: 7, claimToken: "private-lease", agent: { id: 2, name: "Owner agent" }, kind: "chat",
  turns: [{ role: "user", text: "A private prompt" }], brief: null, draft: null, revision: null, taskKey: null,
});

class ManualClock implements Clock {
  time = 0;
  pending = new Map<() => void, number>();
  now = () => this.time;
  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const end = () => { this.pending.delete(end); signal?.removeEventListener("abort", end); resolve(); };
      this.pending.set(end, this.time + ms);
      if (signal?.aborted) end();
      else signal?.addEventListener("abort", end, { once: true });
    });
  }
  async advance(ms: number) {
    this.time += ms;
    for (const [end, at] of this.pending) if (at <= this.time) end();
    await flush();
  }
}

function setup(options: { queue?: Partial<PlanningQueue>; harness?: Partial<PlanningHarness> } = {}) {
  const clock = new ManualClock();
  const takes: boolean[] = [];
  const outcomes: PlanningOutcome[] = [];
  const logs: string[] = [];
  let paid = 0;
  let renewals = 0;
  const worker = planningWorker({
    takePlanning: async (mayTake) => {
      takes.push(mayTake);
      return options.queue?.takePlanning ? options.queue.takePlanning(mayTake) : mayTake ? claim : null;
    },
    renewPlanning: async (c) => { renewals++; return options.queue?.renewPlanning?.(c) ?? "accepted"; },
    finishPlanning: async (c, result) => { outcomes.push(result); return options.queue?.finishPlanning?.(c, result) ?? "accepted"; },
  }, {
    available: async () => options.harness?.available?.() ?? true,
    answer: async (c, signal) => { paid++; return options.harness?.answer?.(c, signal) ?? { text: "Private answer" }; },
  }, clock, (line) => logs.push(line));
  return { worker, clock, takes, logs, outcomes, invocations: () => paid, renewals: () => renewals };
}

const waitForAbort: PlanningHarness["answer"] = async (_claim, signal) => {
  await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
  throw new PlanningError("interrupted");
};

test("a lost acknowledgement retries the identical outcome without a second harness invocation", async () => {
  let first = true;
  const s = setup({ queue: { finishPlanning: async () => {
    if (first) { first = false; throw new AceUnreachable("unacknowledged"); }
    return "accepted";
  } } });
  s.worker.idle();
  await flush();
  s.worker.idle();
  await s.clock.advance(3000);
  await s.worker.stop();
  assert.equal(s.invocations(), 1);
  assert.deepEqual(s.outcomes, [{ text: "Private answer" }, { text: "Private answer" }]);
  assert.equal(s.outcomes[0], s.outcomes[1]);
  assert.deepEqual(s.takes, [true]);
  assert.ok(!s.logs.join("").match(/Private answer|private-lease|private prompt/i));
});

test("a rejected renewal cancels inference, drops the result and refuses redelivery of the old claim", async () => {
  let valid = true;
  const s = setup({ harness: { answer: waitForAbort }, queue: { renewPlanning: async () => valid ? "accepted" : "lost" } });
  s.worker.idle();
  await flush();
  valid = false;
  await s.clock.advance(25_000);
  s.worker.idle();
  await flush();
  await s.worker.stop();
  assert.equal(s.renewals(), 3);
  assert.equal(s.invocations(), 1);
  assert.deepEqual(s.outcomes, []);
});

test("network loss during renewal cannot extend the lease or attach a late answer", async () => {
  let initial = true;
  const s = setup({ harness: { answer: waitForAbort }, queue: { renewPlanning: async () => {
    if (initial) { initial = false; return "accepted"; }
    throw new AceUnreachable("no network");
  } } });
  s.worker.idle();
  await flush();
  await s.clock.advance(25_000);
  await s.clock.advance(65_000);
  await s.worker.stop();
  assert.deepEqual(s.outcomes, []);
  assert.equal(s.invocations(), 1);
  assert.equal(s.clock.pending.size, 0);
});

test("an interrupted live claim reports one bounded failure and does not restart", async () => {
  const s = setup({ harness: { answer: waitForAbort } });
  s.worker.idle();
  await flush();
  await s.worker.stop();
  s.worker.idle();
  await flush();
  assert.deepEqual(s.outcomes, [{ reason: "interrupted" }]);
  assert.deepEqual(s.takes, [true]);
  assert.equal(s.clock.pending.size, 0);
});

test("a claim received after shutdown is released without starting the harness", async () => {
  let give!: (value: typeof claim) => void;
  const s = setup({ queue: { takePlanning: () => new Promise((resolve) => { give = resolve; }) } });
  s.worker.idle();
  await flush();
  const stopped = s.worker.stop();
  give(claim);
  await stopped;
  assert.deepEqual(s.outcomes, [{ reason: "interrupted" }]);
  assert.equal(s.invocations(), 0);
});

test("rejected structured output has an honest failure and a stale completion is discarded", async () => {
  for (const reply of ["invalid", "lost"] as const) {
    const s = setup({ queue: { finishPlanning: async (_claim, outcome) => "reason" in outcome ? "accepted" : reply } });
    s.worker.idle();
    await flush();
    await s.worker.stop();
    assert.deepEqual(s.outcomes, reply === "lost" ? [{ text: "Private answer" }] : [{ text: "Private answer" }, { reason: "invalid_output" }]);
    assert.equal(s.invocations(), 1);
  }
});

test("a local timeout or unavailable CLI is never converted into an assistant message", async () => {
  for (const reason of ["timeout", "agent_failed", "invalid_output"] as const) {
    const s = setup({ harness: { answer: async () => { throw new PlanningError(reason); } } });
    s.worker.idle();
    await flush();
    await s.worker.stop();
    assert.deepEqual(s.outcomes, [{ reason }]);
  }
  const offline = setup({ harness: { available: async () => false } });
  offline.worker.idle();
  await flush();
  await offline.worker.stop();
  assert.deepEqual(offline.takes, []);
});

test("card work proceeds immediately, reports busy without claiming planning, and leaves capability idle afterward", async () => {
  const s = setup();
  let end!: () => void;
  const card = s.worker.duringCard(() => new Promise((resolve) => { end = resolve; }));
  await flush();
  await s.clock.advance(25_000);
  assert.deepEqual(s.takes, [false, false]);
  assert.equal(s.invocations(), 0);
  end();
  await card;
  s.worker.idle();
  await flush();
  await s.worker.stop();
  assert.deepEqual(s.takes, [false, false, true]);
});

test("a card arriving during the local login check prevents the pending idle poll from claiming new work", async () => {
  let allow!: (value: boolean) => void;
  const s = setup({ harness: { available: () => new Promise((resolve) => { allow = resolve; }) } });
  s.worker.idle();
  await flush();
  let end!: () => void;
  const card = s.worker.duringCard(() => new Promise((resolve) => { end = resolve; }));
  allow(true);
  await flush();
  assert.deepEqual(s.takes, [false]);
  assert.equal(s.invocations(), 0);
  end();
  await card;
  await s.worker.stop();
});
