import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryLog } from "../../log/domain/memory-log.js";
import type { Member } from "../domain/card.js";
import type { Schedule } from "../domain/schedule.js";
import { cards } from "./cards.js";
import { memoryCardStore, memoryProjectStore } from "./memory-stores.js";
import { memoryRunStore } from "./memory-run-store.js";
import type { FireDecision, ScheduleStore } from "./ports.js";
import { runs } from "./runs.js";
import { schedules } from "./schedules.js";

test("the winner uses the owner’s Start; a cloud launch sees the committed card and run", async () => {
  const projects = memoryProjectStore();
  const project = await projects.insert({ name: "Engineering", description: "", workspaceId: 1 });
  const cardStore = memoryCardStore(projects);
  const runStore = memoryRunStore();
  const people: Member[] = [
    { id: 10, name: "Ada", kind: "human", start: null, ownerId: null },
    { id: 11, name: "Reporter", kind: "agent", start: "cloud", ownerId: 10 },
  ];
  const members = { list: async () => people };
  const log = memoryLog();
  const events: string[] = [];
  const due = new Date("2026-11-23T10:00:00Z");
  const schedule: Schedule = {
    id: 7, projectId: project.id, workspaceId: 1, agentId: 11, title: "Report", brief: "Review work.",
    days: [1], at: "10:00", timeZone: "UTC", enabled: true, nextAt: due, lastCard: null, problem: null,
  };
  let win = false;
  const plan = {};
  let refusal: string | null = null;
  const unexpected = () => assert.fail("Unexpected store call");
  const uc = runs(runStore, cards(cardStore, projects, members), {
    create: unexpected, revoke: unexpected,
  }, {
    check: async () => ({ plan, problem: refusal }),
    launch: async (_run, _agent, _workspace, _project, selected) => {
      assert.equal(selected, plan);
      events.push("launch");
    },
  }, log);
  // The same due read on two servers. Only the one whose claim succeeded may enter fire.
  const store: ScheduleStore = {
    list: unexpected, insert: unexpected, change: unexpected,
    removeAgents: unexpected, pauseAgent: unexpected,
    due: async () => [schedule],
    fire: async (_workspace, _id, timer, decide) => {
      assert.deepEqual(timer?.due, due);
      assert.equal(timer?.next(schedule).toISOString(), "2026-11-30T10:00:00.000Z");
      if (!win) return null;
      const decision: FireDecision = await decide(schedule, cardStore, runStore.settle);
      events.push("commit");
      return { decision, schedule };
    },
  };
  const timer = schedules(store, projects, members, uc.settleChange, () => due, log);
  await timer.fireDue();
  assert.deepEqual(events, []);
  win = true;
  await timer.fireDue();
  assert.deepEqual(events, ["commit", "launch"]);
  assert.equal(runStore.all()[0]?.start, "cloud");
  assert.equal(runStore.all()[0]?.agentId, 11);
  assert.equal(log.lines.at(-1)?.userId, 10);
  assert.equal(log.lines.at(-1)?.runId, runStore.all()[0]?.id);

  // A separate schedule for the same agent reaches the normal cloud refusal.
  schedule.id = 8;
  refusal = "No cloud provider.";
  await timer.fireDue();
  assert.deepEqual(events, ["commit", "launch", "commit"]);
  assert.equal(runStore.all().length, 1);
  const waiting = (await cardStore.list(project.id))[1]!;
  assert.equal(waiting.assigneeId, 11);
  assert.equal(waiting.status, "in_progress");
  assert.equal(log.lines.at(-1)?.reason, `#${waiting.id} did not start. No cloud provider.`);
});
