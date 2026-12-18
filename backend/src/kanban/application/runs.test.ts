import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryLog } from "../../log/domain/memory-log.js";
import type { Member } from "../domain/card.js";
import { Invalid } from "../domain/errors.js";
import type { Actor } from "../domain/permission.js";
import { NO_CLOUD } from "../domain/run.js";
import { cards } from "./cards.js";
import { memoryRunStore } from "./memory-run-store.js";
import { memoryCardStore, memoryProjectStore } from "./memory-stores.js";
import { runs } from "./runs.js";

const WS = 1;
const owner: Actor = { userId: 1, kind: "human", role: "owner" };
const agent: Actor = { userId: 3, kind: "agent", role: "member" };
// A company: Ana (the workspace owner), Bob and Carla, each with their own agents. Every step 9
// and 10a example below is done by Ana with her own agents `bot` and `other`.
const ana: Member = { id: 1, name: "Ana", kind: "human", ownerId: null, start: null };
const bob: Member = { id: 2, name: "Bob", kind: "human", ownerId: null, start: null };
const carla: Member = { id: 4, name: "Carla", kind: "human", ownerId: null, start: null };
const bot: Member = { id: 3, name: "Ana Claude Code", kind: "agent", ownerId: ana.id, start: "computer" };
const other: Member = { id: 5, name: "Ana Codex", kind: "agent", ownerId: ana.id, start: "computer" };
const bobCursor: Member = { id: 6, name: "Bob Cursor", kind: "agent", ownerId: bob.id, start: "computer" };
const carlaClaude: Member = { id: 7, name: "Carla Claude Code", kind: "agent", ownerId: carla.id, start: "computer" };
const anaCloud: Member = { id: 8, name: "Ana Cloud", kind: "agent", ownerId: ana.id, start: "cloud" };
const company = [ana, bob, carla, bot, other, bobCursor, carlaClaude];
const bobActor: Actor = { userId: bob.id, kind: "human", role: "member" };
const carlaActor: Actor = { userId: carla.id, kind: "human", role: "member" };
const COMPUTER = { start: "computer", id: null } as const;
const queuedFor = (agentId: number) => ({ state: "queued", agentId, engine: "claude", waits: false, wait: null });

/** The use cases over empty stores, and one card in todo. `count` is the number of active runs of the card. */
async function setup(members: Member[] = company) {
  const projectStore = memoryProjectStore();
  const { id: projectId } = await projectStore.insert({ workspaceId: WS, name: "P", description: "" });
  const runStore = memoryRunStore();
  const revoked: number[] = [];
  const log = memoryLog();
  const uc = runs(runStore, cards(memoryCardStore(projectStore), projectStore, { list: async () => members }), {
    create: async () => "token",
    revoke: async (runIds) => void revoked.push(...runIds),
  }, null, log);
  const { id } = await uc.create(WS, owner, { projectId, title: "A" });
  return { uc, id, projectId, runStore, revoked, log, count: async () => (await runStore.active([id])).length };
}

/** A card in in_progress, given to Bot by a human: one queued run. */
async function queued() {
  const s = await setup();
  await s.uc.update(WS, owner, s.id, { status: "in_progress", assigneeId: bot.id });
  assert.equal(await s.count(), 1);
  return s;
}

test("a human assigns an agent to a card in todo: no run", async () => {
  const { uc, id, count } = await setup();
  assert.equal((await uc.update(WS, owner, id, { assigneeId: bot.id })).run, null);
  assert.equal(await count(), 0);
});

test("a human moves that card to in_progress: one run, shown on every card answer", async () => {
  const { uc, id, projectId, count } = await setup();
  await uc.update(WS, owner, id, { assigneeId: bot.id });
  assert.deepEqual((await uc.update(WS, owner, id, { status: "in_progress" })).run, queuedFor(bot.id));
  assert.equal(await count(), 1);
  assert.deepEqual((await uc.read(WS, owner, id)).run, queuedFor(bot.id));
  assert.deepEqual((await uc.list(WS, owner, projectId)).map((card) => card.run), [queuedFor(bot.id)]);
});

test("doing it again, or editing the title: still one run", async () => {
  const { uc, id, count } = await queued();
  await uc.update(WS, owner, id, { status: "in_progress" });
  await uc.update(WS, owner, id, { assigneeId: bot.id });
  assert.deepEqual((await uc.update(WS, owner, id, { title: "B" })).run, queuedFor(bot.id));
  assert.equal(await count(), 1);
});

test("a human assigns an agent to a card already in in_progress: one run", async () => {
  const { uc, id, count } = await setup();
  await uc.update(WS, owner, id, { status: "in_progress" });
  assert.equal(await count(), 0);
  await uc.update(WS, owner, id, { assigneeId: bot.id });
  assert.equal(await count(), 1);
});

test("request changes, review back to in_progress with an agent assigned: one run", async () => {
  const { uc, id, count } = await setup();
  await uc.update(WS, agent, id, { assigneeId: agent.userId, status: "review" });
  assert.equal(await count(), 0);
  assert.deepEqual((await uc.update(WS, owner, id, { status: "in_progress" })).run, queuedFor(bot.id));
  assert.equal(await count(), 1);
});

test("a human moves the card to review, todo or backlog: the run is gone", async () => {
  for (const status of ["review", "todo", "backlog"] as const) {
    const { uc, id, count } = await queued();
    assert.equal((await uc.update(WS, owner, id, { status })).run, null, status);
    assert.equal(await count(), 0, status);
  }
});

test("a human changes the assignee to a human or to nobody: the run is gone", async () => {
  for (const assigneeId of [ana.id, null]) {
    const { uc, id, count } = await queued();
    assert.equal((await uc.update(WS, owner, id, { assigneeId })).run, null);
    assert.equal(await count(), 0);
  }
});

test("a human changes the assignee to another agent: one run, for the new agent", async () => {
  const { uc, id, count } = await queued();
  assert.deepEqual((await uc.update(WS, owner, id, { assigneeId: other.id })).run, queuedFor(other.id));
  assert.equal(await count(), 1);
});

test("an agent assigns itself and moves the card to in_progress: no run", async () => {
  const { uc, id, count } = await setup();
  await uc.update(WS, agent, id, { assigneeId: agent.userId });
  assert.equal((await uc.update(WS, agent, id, { status: "in_progress" })).run, null);
  assert.equal(await count(), 0);
  // The human edits the title while the agent works: still no run.
  await uc.update(WS, owner, id, { title: "B" });
  assert.equal(await count(), 0);
});

test("an agent moves a card with a queued run to review: the run is gone", async () => {
  const { uc, id, count } = await queued();
  assert.equal((await uc.update(WS, agent, id, { status: "review" })).run, null);
  assert.equal(await count(), 0);
});

test("create takes no assignee, so a card created in in_progress has no run", async () => {
  const { uc, projectId } = await setup();
  const card = await uc.create(WS, owner, { projectId, title: "B", status: "in_progress" });
  assert.equal(card.assignee, null);
  assert.equal(card.run, null);
});

/** A card whose queued run a daemon took: one running run. */
async function running() {
  const s = await queued();
  const run = (await s.runStore.take([bot.id], WS, COMPUTER, null, null))!;
  assert.equal(run.state, "running");
  return { ...s, run };
}

test("a running run shows on the card answer, and the card gets no second run", async () => {
  const { uc, id, count } = await running();
  assert.deepEqual((await uc.read(WS, owner, id)).run, { state: "running", agentId: bot.id, engine: "claude", waits: false, wait: null });
  await uc.update(WS, owner, id, { status: "in_progress" });
  await uc.update(WS, owner, id, { assigneeId: bot.id });
  assert.equal(await count(), 1);
});

test("the card leaves in_progress while its run is running: completed by the agent, stopped by a human, kept, token deleted", async () => {
  for (const [actor, state] of [[agent, "completed"], [owner, "stopped"]] as const) {
    const { uc, id, run, runStore, revoked, count } = await running();
    assert.equal((await uc.update(WS, actor, id, { status: "review" })).run, null);
    assert.deepEqual(runStore.all(), [{ ...run, state }]);
    assert.equal(await count(), 0);
    assert.deepEqual(revoked, [run.id]);
  }
});

test("request changes after a completed run: a new queued run, the old one stays as the record", async () => {
  const { uc, id, run, runStore } = await running();
  await uc.update(WS, agent, id, { status: "review" });
  assert.deepEqual((await uc.update(WS, owner, id, { status: "in_progress" })).run, queuedFor(bot.id));
  assert.deepEqual(
    runStore.all().map((r) => r.state),
    ["completed", "queued"],
  );
  assert.equal(runStore.all()[0]!.id, run.id);
});

test("the assignee of a card with a running run changes or is cleared: the run is removed, token deleted", async () => {
  for (const assigneeId of [ana.id, null]) {
    const { uc, id, run, runStore, revoked } = await running();
    assert.equal((await uc.update(WS, owner, id, { assigneeId })).run, null);
    assert.deepEqual(runStore.all(), []);
    assert.deepEqual(revoked, [run.id]);
  }
});

test("a cloud reassignment that can not start: one refusal, the old run ends, the card stays coherent", async () => {
  const s = await setup([...company, anaCloud]);
  await s.uc.update(WS, owner, s.id, { status: "in_progress", assigneeId: bot.id });
  const run = (await s.runStore.take([bot.id], WS, COMPUTER, null, null))!;
  assert.equal(run.state, "running");
  // The card edit is saved, the new cloud run is refused, and the old run still ends with its token.
  await assert.rejects(() => s.uc.update(WS, owner, s.id, { assigneeId: anaCloud.id }), new Invalid(NO_CLOUD));
  assert.deepEqual(s.runStore.all(), []);
  assert.deepEqual(s.revoked, [run.id]);
  const card = await s.uc.read(WS, owner, s.id);
  assert.deepEqual([card.status, card.assignee, card.run, card.startBy], ["in_progress", anaCloud, null, ana.id]);
  // Another human sees the same card, and the owner gets no old question.
  assert.deepEqual([(await s.uc.read(WS, bobActor, s.id)).run, (await s.uc.read(WS, bobActor, s.id)).startBy], [null, ana.id]);
});

test("a card with a running run is deleted: the token of the run is deleted", async () => {
  const { uc, id, run, revoked } = await running();
  await uc.remove(WS, owner, id);
  assert.deepEqual(revoked, [run.id]);
});

test("the hole: another human gives a card to Ana's agent and moves it to in_progress: no run", async () => {
  const { uc, id, count } = await setup();
  const card = await uc.update(WS, bobActor, id, { assigneeId: bot.id, status: "in_progress" });
  assert.deepEqual([card.status, card.assignee, card.run], ["in_progress", bot, null]);
  assert.equal(await count(), 0);
  // In two steps, in both orders, and again: still nothing.
  await uc.update(WS, bobActor, id, { status: "in_progress" });
  await uc.update(WS, bobActor, id, { assigneeId: bot.id });
  assert.equal(await count(), 0);
  // The card says who it waits for.
  assert.equal((await uc.read(WS, owner, id)).startBy, ana.id);
});

test("Start: the owner sends in_progress again on that card: one run, and the card waits for nobody", async () => {
  const { uc, id, count } = await setup();
  await uc.update(WS, bobActor, id, { assigneeId: bot.id, status: "in_progress" });
  const started = await uc.update(WS, owner, id, { status: "in_progress" });
  assert.deepEqual([started.run, started.startBy], [queuedFor(bot.id), null]);
  await uc.update(WS, owner, id, { status: "in_progress" });
  assert.equal(await count(), 1);
});

test("request changes by another human: the card goes back to in_progress with no run; the owner starts it", async () => {
  const { uc, id, count } = await running();
  await uc.update(WS, agent, id, { status: "review" });
  const back = await uc.update(WS, bobActor, id, { status: "in_progress" });
  assert.deepEqual([back.status, back.run, back.startBy], ["in_progress", null, ana.id]);
  assert.equal(await count(), 0);
  assert.deepEqual((await uc.update(WS, owner, id, { status: "in_progress" })).run, queuedFor(bot.id));
  assert.equal(await count(), 1);
});

test("after a failed run the card waits for the owner, and only the owner starts it again", async () => {
  const { uc, id, run, runStore, count } = await running();
  await runStore.move(run.id, { from: "running", to: "failed" });
  assert.deepEqual([(await uc.read(WS, owner, id)).run, (await uc.read(WS, owner, id)).startBy], [null, ana.id]);
  await uc.update(WS, bobActor, id, { status: "in_progress" });
  assert.equal(await count(), 0);
  assert.deepEqual((await uc.update(WS, owner, id, { status: "in_progress" })).run, queuedFor(bot.id));
  assert.deepEqual(
    runStore.all().map((r) => r.state),
    ["failed", "queued"],
  );
});

test("another human can still end a run of Ana's agent: moving the card away removes it", async () => {
  const { uc, id, count } = await queued();
  assert.equal((await uc.update(WS, bobActor, id, { status: "todo" })).run, null);
  assert.equal(await count(), 0);
});

test("the company: each developer starts only their own agents", async () => {
  const agents = [bot, other, bobCursor, carlaClaude];
  const developers: [Actor, Member][] = [[owner, ana], [bobActor, bob], [carlaActor, carla]];
  for (const [actor, dev] of developers) {
    for (const target of agents) {
      const { uc, id, count } = await setup();
      const card = await uc.update(WS, actor, id, { assigneeId: target.id, status: "in_progress" });
      const mine = target.ownerId === dev.id;
      assert.deepEqual(card.run, mine ? queuedFor(target.id) : null, `${dev.name} starts ${target.name}`);
      assert.equal(card.startBy, mine ? null : target.ownerId, `${dev.name} starts ${target.name}`);
      assert.equal(await count(), mine ? 1 : 0);
    }
  }
});

test("users who left: their cards in this workspace are given to nobody and the active runs are removed", async () => {
  const { uc, id, projectId, runStore, revoked } = await setup();
  const create = (title: string) => uc.create(WS, owner, { projectId, title });
  // Bob's agent works on one card, Bob holds another, Ana's agent has a queued run on a third.
  await uc.update(WS, bobActor, id, { status: "in_progress", assigneeId: bobCursor.id });
  const ofBob = await create("B");
  await uc.update(WS, owner, ofBob.id, { assigneeId: bob.id });
  const ofBot = await create("C");
  await uc.update(WS, owner, ofBot.id, { status: "in_progress", assigneeId: bot.id });
  const [run] = await runStore.active([id]);

  await uc.unassign(WS, owner, [bob.id, bobCursor.id]);

  assert.deepEqual(
    (await uc.list(WS, owner, projectId)).map((card) => [card.assignee?.id ?? null, card.status, card.run]),
    [
      [null, "in_progress", null],
      [null, "todo", null],
      [bot.id, "in_progress", queuedFor(bot.id)],
    ],
  );
  assert.deepEqual(revoked, [run!.id]);
  assert.equal(runStore.all().length, 1);
});

test("users who left: a running run is removed too, and cards of another workspace are not touched", async () => {
  const { uc, id, runStore } = await setup();
  await uc.update(WS, bobActor, id, { status: "in_progress", assigneeId: bobCursor.id });
  await runStore.take([bobCursor.id], WS, COMPUTER, null, null);

  await uc.unassign(2, owner, [bobCursor.id]);
  assert.equal((await uc.read(WS, owner, id)).assignee?.id, bobCursor.id);

  await uc.unassign(WS, owner, [bobCursor.id]);
  assert.equal((await uc.read(WS, owner, id)).assignee, null);
  assert.deepEqual(runStore.all(), []);
});

// Step 14: an agent starts by a computer or by hand.

test("an agent started by hand: its owner moves its card to in_progress and no run is queued, and the answer shows none", async () => {
  const byHand: Member = { id: 8, name: "Ana Cursor", kind: "agent", ownerId: ana.id, start: "hand" };
  const { uc, id, runStore } = await setup([...company, byHand]);

  const card = await uc.update(WS, owner, id, { status: "in_progress", assigneeId: byHand.id });

  assert.equal(card.assignee?.id, byHand.id);
  assert.equal(card.run, null);
  assert.equal(card.startBy, null);
  // The "Start" does nothing either.
  assert.equal((await uc.update(WS, owner, id, { status: "in_progress" })).run, null);
  assert.deepEqual(runStore.all(), []);
});

test("an agent changed to by hand while a run is queued: the run is removed with its token, and the card stays as it is", async () => {
  const members = [...company];
  const { uc, id, projectId, runStore, revoked } = await setup(members);
  await uc.update(WS, owner, id, { status: "in_progress", assigneeId: bot.id });
  const elsewhere = await uc.create(WS, bobActor, { projectId, title: "B" });
  await uc.update(WS, bobActor, elsewhere.id, { status: "in_progress", assigneeId: bobCursor.id });
  const [run] = await runStore.active([id]);

  members[members.indexOf(bot)] = { ...bot, start: "hand" };
  await uc.resettle(WS, owner, [bot.id]);

  const card = await uc.read(WS, owner, id);
  assert.deepEqual([card.status, card.assignee?.id, card.run, card.startBy], ["in_progress", bot.id, null, null]);
  assert.deepEqual(revoked, [run!.id]);
  // Bob's agent keeps its run.
  assert.deepEqual((await uc.read(WS, owner, elsewhere.id)).run, queuedFor(bobCursor.id));
});

test("an agent changed to by hand while it is running: the run is removed too", async () => {
  const members = [...company];
  const { uc, id, runStore } = await setup(members);
  await uc.update(WS, owner, id, { status: "in_progress", assigneeId: bot.id });
  await runStore.take([bot.id], WS, COMPUTER, null, null);

  members[members.indexOf(bot)] = { ...bot, start: "hand" };
  await uc.resettle(WS, owner, [bot.id]);

  assert.deepEqual(runStore.all(), []);
});

test("an agent changed back to by a computer: the change queues nothing, the card waits for its owner, and Start queues one run", async () => {
  const members = company.map((member) => (member === bot ? { ...bot, start: "hand" as const } : member));
  const { uc, id, count } = await setup(members);
  await uc.update(WS, owner, id, { status: "in_progress", assigneeId: bot.id });

  members[members.findIndex((member) => member.id === bot.id)] = bot;
  await uc.resettle(WS, owner, [bot.id]);

  assert.equal(await count(), 0);
  assert.equal((await uc.read(WS, owner, id)).startBy, ana.id);
  assert.deepEqual((await uc.update(WS, owner, id, { status: "in_progress" })).run, queuedFor(bot.id));
});

test("each change of a run writes one line with its ids: queued, completed, stopped, cancelled, answered", async () => {
  const { uc, id, projectId, runStore, log } = await setup();
  await uc.update(WS, owner, id, { status: "in_progress", assigneeId: bot.id }); // run 1 queued
  await runStore.move(1, { from: "queued", to: "running" });
  await uc.update(WS, agent, id, { status: "review" }); // completed by the agent
  await uc.update(WS, owner, id, { status: "in_progress" }); // run 2 queued
  await runStore.move(2, { from: "queued", to: "running" });
  await uc.update(WS, owner, id, { status: "todo" }); // stopped by a human
  await uc.update(WS, owner, id, { status: "in_progress" }); // run 3 queued
  await uc.update(WS, owner, id, { assigneeId: null }); // removed: cancelled
  await uc.update(WS, owner, id, { status: "in_progress", assigneeId: bot.id }); // run 4 queued
  await runStore.move(4, { from: "queued", to: "running" });
  await runStore.setWait(4, { text: "Trust this folder?", choices: ["Yes", "No"], answer: null });
  await uc.answer(WS, owner, id, "Trust this folder?", { choice: 0 });
  await uc.remove(WS, owner, id); // the card is deleted: cancelled

  const ids = { workspaceId: WS, cardId: id, agentId: bot.id };
  assert.deepEqual(
    log.lines.map(({ ts, level, ...rest }) => rest),
    [
      { msg: "Run queued", ...ids, projectId, runId: 1, start: "computer" },
      { msg: "Run completed", ...ids, projectId, runId: 1 },
      { msg: "Run queued", ...ids, projectId, runId: 2, start: "computer" },
      { msg: "Run stopped", ...ids, projectId, runId: 2 },
      { msg: "Run queued", ...ids, projectId, runId: 3, start: "computer" },
      { msg: "Run cancelled", ...ids, projectId, runId: 3 },
      { msg: "Run queued", ...ids, projectId, runId: 4, start: "computer" },
      { msg: "Run answered", ...ids, projectId, runId: 4 },
      { msg: "Run cancelled", ...ids, runId: 4 },
    ].map(({ msg, ...fields }) => ({ msg, ...fields })),
  );
  // The question and the answer are the screen of the owner's computer: never in the log.
  assert.equal(log.texts.some((text) => text.includes("Trust") || text.includes("Yes")), false);
});
