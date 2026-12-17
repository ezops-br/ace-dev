import assert from "node:assert/strict";
import { test } from "node:test";
import type { Member } from "./card.js";
import type { Actor } from "./permission.js";
import {
  changeSchedule, checkManager, checkReader, checkSchedule, nextTime, refusedCard, scheduledTitle, shownSchedule, skipProblem, standingOrder,
  type Schedule, type ScheduleInput,
} from "./schedule.js";

const input: ScheduleInput = { title: "Daily report", brief: "Summarize the board.", agentId: 2, at: "08:00", days: [1, 3], timeZone: "America/Sao_Paulo" };
const owner: Member = { id: 1, name: "Ana", kind: "human", start: null, ownerId: null };
const agent: Member = { id: 2, name: "Reporter", kind: "agent", start: "computer", ownerId: 1 };
const actor: Actor = { userId: 1, kind: "human", role: "member" };
const schedule: Schedule = { ...input, projectId: 5, workspaceId: 4, id: 1, nextAt: null, lastCard: null, enabled: false, problem: null };

test("check the card title, brief, weekdays, minute and named time zone", () => {
  assert.deepEqual(checkSchedule({ ...input, days: [3, 1, 3] }), input);
  for (const change of [
    { title: "  " }, { brief: "" }, { days: [] }, { days: [0] }, { days: [8] }, { days: [2.5] },
    { at: "7:30" }, { at: "24:00" }, { at: "23:60" }, { timeZone: "" }, { timeZone: "+04:30" }, { timeZone: "Made/Up" },
  ]) assert.throws(() => checkSchedule({ ...input, ...change }));
});

test("next is strictly after now, on a selected local weekday; late fires do not replay missed days", () => {
  const next = (after: string) => nextTime(input, new Date(after)).toISOString();
  assert.equal(next("2026-11-23T10:59:59.999Z"), "2026-11-23T11:00:00.000Z");
  assert.equal(next("2026-11-23T11:00:00Z"), "2026-11-25T11:00:00.000Z");
  assert.equal(next("2026-12-03T05:10:00Z"), "2026-12-07T11:00:00.000Z");
});

test("a missing minute fires at the end of the gap; a repeated minute fires only on its first visit", () => {
  const next = (timeZone: string, at: string, after: string) =>
    nextTime({ days: [7], timeZone, at }, new Date(after)).toISOString();
  assert.equal(next("America/New_York", "02:30", "2026-03-08T06:35Z"), "2026-03-08T07:00:00.000Z");
  assert.equal(next("America/New_York", "01:30", "2026-11-01T04:55Z"), "2026-11-01T05:30:00.000Z");
  assert.equal(next("America/New_York", "01:30", "2026-11-01T06:01Z"), "2026-11-08T06:30:00.000Z");
  assert.equal(next("Australia/Lord_Howe", "02:10", "2026-10-03T14:00Z"), "2026-10-03T15:30:00.000Z");
});

test("the owner alone manages schedules, every human member reads, and a fire acts as an ordinary member", () => {
  checkManager(actor, agent);
  checkReader(actor);
  checkReader({ ...actor, userId: 8, role: "owner" });
  assert.throws(() => checkReader({ ...actor, kind: "agent" }));
  assert.throws(() => checkManager({ ...actor, userId: 8, role: "owner" }, agent));
  assert.throws(() => checkManager({ ...actor, kind: "agent" }, agent));
  assert.throws(() => checkManager(actor, owner));
  for (const start of ["computer", "cloud"] as const) {
    assert.deepEqual(standingOrder(agent.id, [owner, { ...agent, start }]), { state: "ready", actor });
  }
  assert.deepEqual(standingOrder(agent.id, [owner, { ...agent, start: "hand" }]), { state: "paused", problem: "Paused: Reporter now starts by hand." });
  assert.deepEqual(standingOrder(agent.id, [agent]), { state: "removed" });
  assert.deepEqual(standingOrder(agent.id, [owner]), { state: "removed" });
});

test("the title and skipped time use the schedule zone; only an open last card skips", () => {
  const due = new Date("2026-11-24T01:30Z");
  assert.equal(scheduledTitle(input, due), "Daily report · 23 Nov 2026");
  for (const status of ["backlog", "todo", "in_progress", "review"] as const) {
    assert.equal(skipProblem({ ...schedule, lastCard: { id: 5, status } }, due), "Skipped on Mon 23 Nov at 22:30: #5 is not done.");
  }
  assert.equal(skipProblem({ ...schedule, lastCard: { id: 5, status: "done" } }, due), null);
  assert.equal(skipProblem(schedule, due), null);
  assert.equal(refusedCard(10, "No provider."), "#10 did not start. No provider.");
});

test("the page shows an active problem only while the card is open; a pause always shows", () => {
  const skipped = { ...schedule, enabled: true, problem: "Skipped.", lastCard: { id: 9, status: "review" as const } };
  assert.equal(shownSchedule(skipped).problem, "Skipped.");
  assert.equal(shownSchedule({ ...skipped, lastCard: null }).problem, null);
  assert.equal(shownSchedule({ ...skipped, lastCard: { id: 9, status: "done" } }).problem, null);
  assert.equal(shownSchedule({ ...skipped, enabled: false, lastCard: null, problem: "Paused." }).problem, "Paused.");
});

test("a deliberate pause, resume and edit use the current time and preserve an open card", () => {
  const row = { ...schedule, lastCard: { id: 8, status: "review" as const }, problem: "Paused by ACE." };
  const members = [owner, agent];
  const now = new Date("2027-02-01T11:01Z");
  assert.equal(changeSchedule(row, { enabled: false }, actor, members, now), null);
  const resume = changeSchedule(row, { enabled: true }, actor, members, now);
  assert.equal(resume?.nextAt?.toISOString(), "2027-02-03T11:00:00.000Z");
  assert.equal(changeSchedule(row, input, actor, members, now)?.nextAt, null);
  assert.throws(() => changeSchedule(row, input, actor, [owner, { ...agent, start: "hand" }], now));
});
