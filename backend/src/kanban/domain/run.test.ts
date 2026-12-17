import assert from "node:assert/strict";
import { test } from "node:test";
import type { Member, Status } from "./card.js";
import { Forbidden, Invalid } from "./errors.js";
import type { Actor } from "./permission.js";
import {
  ACTIVE_STATES,
  DAEMON_RESTARTED,
  RUN_STATES,
  STEPS,
  ALREADY_ANSWERED,
  ANSWER_TEXT,
  NOT_WAITING,
  ONLY_OWNER_ANSWERS,
  WAIT_CHANGED,
  agentOf,
  answered,
  asked,
  checkCanFail,
  checkCanWait,
  checkMayAnswer,
  NO_CLOUD,
  refuseQueue,
  runStart,
  servedRuns,
  serves,
  failureComment,
  isActive,
  runnableBy,
  settle,
  waitsFor,
  withRun,
} from "./run.js";

// A company: one workspace, three developers, each with their own agents. Ana is the owner of
// the workspace, Bob and Carla are members. The agent names are only names.
const ana: Member = { id: 1, name: "Ana", kind: "human", ownerId: null, start: null };
const bob: Member = { id: 2, name: "Bob", kind: "human", ownerId: null, start: null };
const carla: Member = { id: 4, name: "Carla", kind: "human", ownerId: null, start: null };
const bot: Member = { id: 3, name: "Ana Claude Code", kind: "agent", ownerId: ana.id, start: "computer" };
const anaCodex: Member = { id: 5, name: "Ana Codex", kind: "agent", ownerId: ana.id, start: "computer" };
const bobCursor: Member = { id: 6, name: "Bob Cursor", kind: "agent", ownerId: bob.id, start: "computer" };
const carlaClaude: Member = { id: 7, name: "Carla Claude Code", kind: "agent", ownerId: carla.id, start: "computer" };
const actor = (member: Member, role: Actor["role"] = "member"): Actor => ({ userId: member.id, kind: member.kind, role });
/** Ana, the owner of `bot`. Every step 9 and 10a example below is hers. */
const human = actor(ana, "owner");
const agent = actor(bot);
const card = (status: Status, assignee: Member | null) => ({ status, assignee });
const nothing = { end: null, queueFor: null };
const queuedRun = { agentId: bot.id, state: "queued", start: "computer" } as const;
const runningRun = { agentId: bot.id, state: "running", start: "computer" } as const;

test("only a card in in_progress and given to an agent can have a queued run", () => {
  assert.equal(runnableBy(card("in_progress", bot)), bot);
  assert.equal(runnableBy(card("in_progress", ana)), null);
  assert.equal(runnableBy(card("in_progress", null)), null);
  for (const status of ["backlog", "todo", "review", "done"] as const) {
    assert.equal(runnableBy(card(status, bot)), null, status);
  }
});

test("the owner of the agent who sets the status or the assignee queues one run", () => {
  const queue = { end: null, queueFor: bot.id };
  assert.deepEqual(settle(card("in_progress", bot), null, human, { status: "in_progress" }), queue);
  assert.deepEqual(settle(card("in_progress", bot), null, human, { assigneeId: bot.id }), queue);
  assert.deepEqual(
    settle(card("in_progress", bot), null, human, { status: "in_progress", assigneeId: bot.id }),
    queue,
  );
});

test("workspace ACE queues only on an explicit human Start", () => {
  const managed: Member = { id: 10, name: "ACE", kind: "agent", ownerId: null, start: "cloud", managed: true };
  const ready = card("in_progress", managed);
  assert.deepEqual(settle(ready, null, human, { status: "in_progress", assigneeId: managed.id }), nothing);
  assert.deepEqual(settle(ready, null, agent, {}, true), nothing);
  assert.deepEqual(settle(ready, null, human, {}, true), { end: null, queueFor: managed.id });
  assert.deepEqual(settle(card("todo", managed), null, human, {}, true), nothing);
});

test("no run when the card is not in in_progress or not given to an agent", () => {
  assert.deepEqual(settle(card("todo", bot), null, human, { assigneeId: bot.id }), nothing);
  assert.deepEqual(settle(card("in_progress", ana), null, human, { assigneeId: ana.id }), nothing);
  assert.deepEqual(settle(card("in_progress", null), null, human, { status: "in_progress" }), nothing);
});

test("a card with a queued run for its agent gets no second one", () => {
  const queued = queuedRun;
  assert.deepEqual(settle(card("in_progress", bot), queued, human, { status: "in_progress" }), nothing);
  assert.deepEqual(settle(card("in_progress", bot), queued, agent, {}), nothing);
});

test("a human edit of other fields does not queue: the agent may be working", () => {
  assert.deepEqual(settle(card("in_progress", bot), null, human, {}), nothing);
});

test("a change by an agent never queues", () => {
  assert.deepEqual(
    settle(card("in_progress", bot), null, agent, { status: "in_progress", assigneeId: bot.id }),
    nothing,
  );
});

test("a human who does not own the agent queues nothing, whatever they set and whatever their role", () => {
  const edits = [{ status: "in_progress" }, { assigneeId: bot.id }, { status: "in_progress", assigneeId: bot.id }] as const;
  for (const other of [actor(bob), actor(carla), actor(bob, "owner")]) {
    for (const edit of edits) assert.deepEqual(settle(card("in_progress", bot), null, other, edit), nothing);
  }
});

test("the company: each developer starts only their own agents", () => {
  const agents = [bot, anaCodex, bobCursor, carlaClaude];
  const starts = (dev: Member) =>
    agents
      .filter((a) => settle(card("in_progress", a), null, actor(dev), { status: "in_progress" }).queueFor === a.id)
      .map((a) => a.name);
  assert.deepEqual(starts(ana), ["Ana Claude Code", "Ana Codex"]);
  assert.deepEqual(starts(bob), ["Bob Cursor"]);
  assert.deepEqual(starts(carla), ["Carla Claude Code"]);
  // An agent starts nobody, not even itself or an agent of its own owner.
  for (const a of agents) {
    for (const target of agents) {
      assert.deepEqual(settle(card("in_progress", target), null, actor(a), { status: "in_progress" }), nothing);
    }
  }
});

test("another human still ends a run, and the card then waits for the owner", () => {
  // Bob moves Ana's card away and back: the run is gone and none is queued.
  assert.deepEqual(settle(card("review", bot), queuedRun, actor(bob), { status: "review" }), { end: "remove", queueFor: null });
  assert.deepEqual(settle(card("in_progress", bot), null, actor(bob), { status: "in_progress" }), nothing);
  // Bob gives a card with Ana's running agent to his own agent: Ana's run is removed, his is queued.
  assert.deepEqual(settle(card("in_progress", bobCursor), runningRun, actor(bob), { assigneeId: bobCursor.id }), {
    end: "remove",
    queueFor: bobCursor.id,
  });
  // Bob gives it to another agent of Ana: Ana's run is removed and nothing is queued.
  assert.deepEqual(settle(card("in_progress", anaCodex), runningRun, actor(bob), { assigneeId: anaCodex.id }), {
    end: "remove",
    queueFor: null,
  });
});

test("Start: the owner sends in_progress again on a card with no active run, and one run is queued", () => {
  // Someone else moved it there, or the last run failed: the store gives no active run.
  assert.deepEqual(settle(card("in_progress", bot), null, human, { status: "in_progress" }), { end: null, queueFor: bot.id });
  assert.deepEqual(settle(card("in_progress", bot), queuedRun, human, { status: "in_progress" }), nothing);
  assert.deepEqual(settle(card("in_progress", bot), runningRun, human, { status: "in_progress" }), nothing);
  assert.deepEqual(settle(card("in_progress", bot), null, actor(bob), { status: "in_progress" }), nothing);
});

test("a card that could have a run and has none waits for the owner of its agent", () => {
  assert.equal(waitsFor(card("in_progress", bot), null), ana.id);
  assert.equal(waitsFor(card("in_progress", bobCursor), null), bob.id);
  assert.equal(waitsFor(card("in_progress", bot), queuedRun), null);
  assert.equal(waitsFor(card("in_progress", bot), runningRun), null);
  assert.equal(waitsFor(card("in_progress", ana), null), null);
  assert.equal(waitsFor(card("in_progress", null), null), null);
  assert.equal(waitsFor(card("review", bot), null), null);
});

test("the queued run is removed when the card leaves in_progress or the agent, whoever did it", () => {
  const queued = queuedRun;
  const gone = { end: "remove", queueFor: null };
  for (const actor of [human, agent]) {
    assert.deepEqual(settle(card("review", bot), queued, actor, { status: "review" }), gone);
    assert.deepEqual(settle(card("in_progress", null), queued, actor, { assigneeId: null }), gone);
  }
  assert.deepEqual(settle(card("in_progress", ana), queued, human, { assigneeId: ana.id }), gone);
  // Even a change that names no status and no assignee removes a run that no longer fits.
  assert.deepEqual(settle(card("todo", bot), queued, human, {}), gone);
});

test("a human who gives the card to another agent swaps the run", () => {
  const other = anaCodex;
  assert.deepEqual(settle(card("in_progress", other), queuedRun, human, { assigneeId: other.id }), {
    end: "remove",
    queueFor: other.id,
  });
});

test("a card with a running run gets no second one, whatever a human sets again", () => {
  assert.deepEqual(settle(card("in_progress", bot), runningRun, human, { status: "in_progress" }), nothing);
  assert.deepEqual(settle(card("in_progress", bot), runningRun, human, { assigneeId: bot.id }), nothing);
  assert.deepEqual(settle(card("in_progress", bot), runningRun, agent, {}), nothing);
});

test("an agent that moves the card out of in_progress completes its running run", () => {
  const completed = { end: "complete", queueFor: null };
  for (const status of ["backlog", "todo", "review"] as const) {
    assert.deepEqual(settle(card(status, bot), runningRun, agent, { status }), completed, status);
  }
});

test("a human who moves the card out of in_progress stops its running run, whoever they are", () => {
  const stopped = { end: "stop", queueFor: null };
  for (const who of [human, actor(bob), actor(carla, "member")]) {
    for (const status of ["backlog", "todo", "review", "done"] as const) {
      assert.deepEqual(settle(card(status, bot), runningRun, who, { status }), stopped, status);
    }
  }
});

test("a queued run is removed when its card leaves in_progress, by a human or an agent: nothing was interrupted", () => {
  const gone = { end: "remove", queueFor: null };
  for (const who of [human, agent]) {
    assert.deepEqual(settle(card("todo", bot), queuedRun, who, { status: "todo" }), gone);
  }
});

test("a running run is removed when the assignee changes or is cleared: that is the cancel", () => {
  const other = anaCodex;
  const gone = { end: "remove", queueFor: null };
  assert.deepEqual(settle(card("in_progress", null), runningRun, human, { assigneeId: null }), gone);
  assert.deepEqual(settle(card("in_progress", ana), runningRun, human, { assigneeId: ana.id }), gone);
  assert.deepEqual(settle(card("in_progress", null), runningRun, agent, {}), gone);
  // Also when the card leaves in_progress in the same change: the run was not for this assignee.
  assert.deepEqual(settle(card("review", ana), runningRun, human, { status: "review", assigneeId: ana.id }), gone);
  // Another agent gets a new queued run.
  assert.deepEqual(settle(card("in_progress", other), runningRun, human, { assigneeId: other.id }), {
    end: "remove",
    queueFor: other.id,
  });
});

test("the states: queued and running are active, completed, stopped and failed are the record", () => {
  assert.deepEqual([...RUN_STATES], ["queued", "running", "completed", "stopped", "failed"]);
  assert.deepEqual([...ACTIVE_STATES], ["queued", "running"]);
  assert.deepEqual(
    RUN_STATES.map((state) => isActive({ state })),
    [true, true, false, false, false],
  );
});

test("the steps: take, complete, stop and fail, and nothing leaves completed, stopped or failed", () => {
  assert.deepEqual(STEPS, {
    take: { from: "queued", to: "running" },
    complete: { from: "running", to: "completed" },
    stop: { from: "running", to: "stopped" },
    fail: { from: "running", to: "failed" },
  });
});

test("a card that left a completed, stopped or failed run behind can get a new one", () => {
  // A finished run is not active, so the store gives null for it.
  assert.deepEqual(settle(card("in_progress", bot), null, human, { status: "in_progress" }), {
    end: null,
    queueFor: bot.id,
  });
});

test("a daemon serves only the runs of the agents its human owns", () => {
  assert.deepEqual(agentOf({ agentId: bot.id }, [bot]), bot);
  assert.equal(agentOf({ agentId: bot.id }, []), null);
  assert.equal(agentOf({ agentId: bot.id }, [bobCursor]), null);
  // The company: the computer of each developer serves only the runs of that developer's agents.
  const owned = (dev: Member) => [bot, anaCodex, bobCursor, carlaClaude].filter((a) => a.ownerId === dev.id);
  for (const dev of [ana, bob, carla]) {
    for (const a of [bot, anaCodex, bobCursor, carlaClaude]) {
      assert.equal(agentOf({ agentId: a.id }, owned(dev)) !== null, a.ownerId === dev.id, `${dev.name}, ${a.name}`);
    }
  }
});

test("only a running run can fail", () => {
  checkCanFail({ id: 1, state: "running" });
  for (const state of ["queued", "completed", "stopped", "failed"] as const) {
    assert.throws(() => checkCanFail({ id: 1, state }), Invalid, state);
  }
});

test("a failure is kept as a short, server-owned comment", () => {
  assert.equal(failureComment("agent"), "Run failed: The agent run ended without completing the work.");
  assert.equal(failureComment("restarted"), `Run failed: ${DAEMON_RESTARTED}`);
});

test("a card answer shows the active run next to the card, or who must start it", () => {
  const base = { id: 1, isStory: false, parentId: null, projectId: 1, title: "A", description: "", prs: [], createdAt: "t", updatedAt: "t" };
  const full = { ...base, ...card("in_progress", bot) };
  const run = { id: 9, cardId: 1, agentId: 3, start: "computer", engine: "codex", wait: null, createdAt: "t" } as const;
  assert.deepEqual(withRun(full, null, human), { ...full, run: null, startBy: ana.id });
  for (const state of ["queued", "running"] as const) {
    assert.deepEqual(withRun(full, { ...run, state }, human), {
      ...full,
      run: { state, agentId: 3, engine: "codex", waits: false, wait: null },
      startBy: null,
    });
  }
  for (const state of ["completed", "stopped", "failed"] as const) {
    assert.deepEqual(withRun(full, { ...run, state }, human), { ...full, run: null, startBy: ana.id });
  }
  const todo = { ...base, ...card("todo", bot) };
  assert.deepEqual(withRun(todo, null, human), { ...todo, run: null, startBy: null });
});

// Step 15: a running run waits for an answer. Only the owner of its agent sees the text and answers.
const wait = asked("permission: approve Bash: touch x", ["1. Yes", "2. No"]);

test("only a running run can wait, and a wait needs a text", () => {
  checkCanWait({ id: 1, state: "running" });
  for (const state of ["queued", "completed", "stopped", "failed"] as const) {
    assert.throws(() => checkCanWait({ id: 1, state }), Invalid, state);
  }
  assert.deepEqual(wait, { text: "permission: approve Bash: touch x", choices: ["1. Yes", "2. No"], answer: null });
  assert.throws(() => asked(" ", []), Invalid);
});

test("a card answer shows the text of a wait to the owner of the agent only; everyone sees that it waits", () => {
  const base = { id: 1, isStory: false, parentId: null, projectId: 1, title: "A", description: "", prs: [], createdAt: "t", updatedAt: "t" };
  const full = { ...base, ...card("in_progress", bot) };
  const run = { id: 9, cardId: 1, agentId: 3, state: "running", start: "computer", engine: "claude", wait, createdAt: "t" } as const;
  const text = { text: wait.text, choices: wait.choices };
  assert.deepEqual(withRun(full, run, human).run, { state: "running", agentId: 3, engine: "claude", waits: true, wait: { ...text, answered: false } });
  const given = { ...run, wait: answered(wait, wait.text, { choice: 0 }) };
  assert.deepEqual(withRun(full, given, human).run!.wait, { ...text, answered: true });
  // Bob is a member, Carla could be an owner of the workspace, the agent is the agent itself: no text.
  for (const other of [actor(bob), actor(carla, "owner"), agent]) {
    assert.deepEqual(withRun(full, run, other).run, { state: "running", agentId: 3, engine: "claude", waits: true, wait: null });
  }
  // A card that names another agent than the run: nobody sees the text, not even the run's owner.
  const apart = { ...full, ...card("in_progress", carlaClaude) };
  assert.deepEqual(withRun(apart, run, human).run, { state: "running", agentId: 3, engine: "claude", waits: true, wait: null });
  assert.deepEqual(withRun(apart, run, actor(carla, "owner")).run, {
    state: "running",
    agentId: 3,
    engine: "claude",
    waits: true,
    wait: null,
  });
});

test("only the human who owns the agent may answer it, and only the agent of the run", () => {
  checkMayAnswer(human, bot, null);
  checkMayAnswer(human, bot, { agentId: bot.id });
  for (const other of [actor(bob), actor(carla, "owner"), agent]) {
    assert.throws(() => checkMayAnswer(other, bot, null), new Forbidden(ONLY_OWNER_ANSWERS));
  }
  assert.throws(() => checkMayAnswer(human, null, null), Forbidden);
  assert.throws(() => checkMayAnswer(human, bob, null), Forbidden);
  // The card names another agent than the run: its owner answers nothing.
  assert.throws(() => checkMayAnswer(human, bot, { agentId: carlaClaude.id }), new Forbidden(ONLY_OWNER_ANSWERS));
});

test("an answer is one of the choices shown, or a text of signs that can be typed", () => {
  assert.deepEqual(answered(wait, wait.text, { choice: 1 }).answer, { choice: 1 });
  assert.deepEqual(answered(wait, wait.text, { text: "Blue, please." }).answer, { text: "Blue, please." });
  for (const bad of [{ choice: 2 }, { choice: -1 }, { choice: 0.5 }, { text: "" }, { text: "why?" }, { text: "a\nb" }]) {
    assert.throws(() => answered(wait, wait.text, bad), Invalid, JSON.stringify(bad));
  }
  assert.throws(() => answered(asked("q", []), "q", { choice: 0 }), Invalid);
  assert.equal(ANSWER_TEXT.test("2"), true);
});

test("an answer is refused when the run does not wait, asks something else now, or is answered", () => {
  assert.throws(() => answered(null, "q", { choice: 0 }), new Invalid(NOT_WAITING));
  assert.throws(() => answered(wait, "an older text", { choice: 0 }), new Invalid(WAIT_CHANGED));
  const given = answered(wait, wait.text, { choice: 0 });
  assert.throws(() => answered(given, wait.text, { choice: 1 }), new Invalid(ALREADY_ANSWERED));
});

// Step 14: an agent starts by a computer or by hand. Only the first kind has runs.
const inCloud: Member = { id: 9, name: "Ana Cloud", kind: "agent", ownerId: ana.id, start: "cloud" };
const byHand: Member = { id: 8, name: "Ana Cursor", kind: "agent", ownerId: ana.id, start: "hand" };

test("only an agent that a computer or the cloud starts has runs", () => {
  assert.equal(runStart(bot), "computer");
  assert.equal(runStart(inCloud), "cloud");
  assert.equal(runStart(byHand), null);
  assert.equal(runStart(ana), null);
});

test("an agent started by hand: no run is ever queued, whoever sets what", () => {
  assert.equal(runnableBy(card("in_progress", byHand)), null);
  const edits = [{ status: "in_progress" }, { assigneeId: byHand.id }, { status: "in_progress", assigneeId: byHand.id }] as const;
  for (const who of [human, actor(bob), actor(byHand)]) {
    for (const edit of edits) assert.deepEqual(settle(card("in_progress", byHand), null, who, edit), nothing);
  }
});

test("an agent started by hand: its card never waits for a start and shows no run", () => {
  assert.equal(waitsFor(card("in_progress", byHand), null), null);
  const base = { id: 1, isStory: false, parentId: null, projectId: 1, title: "A", description: "", prs: [], createdAt: "t", updatedAt: "t" };
  const shown = withRun({ ...base, ...card("in_progress", byHand) }, null, human);
  assert.equal(shown.run, null);
  assert.equal(shown.startBy, null);
});

test("an agent changed to by hand: its queued or running run is removed, and none is queued", () => {
  // The same agent as the run's, now started by hand. The card did not change.
  const changed: Member = { ...bot, start: "hand" };
  const removed = { end: "remove", queueFor: null };
  assert.deepEqual(settle(card("in_progress", changed), queuedRun, human, {}), removed);
  assert.deepEqual(settle(card("in_progress", changed), runningRun, human, {}), removed);
  assert.deepEqual(settle(card("in_progress", changed), queuedRun, human, { status: "in_progress" }), removed);
});

test("an agent changed back to by a computer: nothing is queued by the change; its card waits for the owner's Start", () => {
  assert.deepEqual(settle(card("in_progress", bot), null, human, {}), nothing);
  assert.equal(waitsFor(card("in_progress", bot), null), ana.id);
  assert.deepEqual(settle(card("in_progress", bot), null, human, { status: "in_progress" }), { end: null, queueFor: bot.id });
});

test("a card that moves from an agent by a computer to an agent by hand loses its run", () => {
  assert.deepEqual(settle(card("in_progress", byHand), runningRun, human, { assigneeId: byHand.id }), {
    end: "remove",
    queueFor: null,
  });
});

// Step 16: an agent that starts in the cloud.
const cloudRun = { agentId: inCloud.id, state: "running", start: "cloud" } as const;

test("the owner of an agent that starts in the cloud queues a run, as for a computer", () => {
  const edit = { status: "in_progress" } as const;
  assert.deepEqual(settle(card("in_progress", inCloud), null, human, edit), { end: null, queueFor: inCloud.id });
  assert.deepEqual(settle(card("in_progress", inCloud), null, actor(bob, "owner"), edit), nothing);
  assert.equal(waitsFor(card("in_progress", inCloud), null), ana.id);
});

test("a run lives only while its agent starts the way the run was queued for", () => {
  const gone = { end: "remove", queueFor: null };
  // The agent of a cloud run now starts by a computer, or by hand.
  assert.deepEqual(settle(card("in_progress", { ...inCloud, start: "computer" }), cloudRun, human, {}), gone);
  assert.deepEqual(settle(card("in_progress", { ...inCloud, start: "hand" }), cloudRun, human, {}), gone);
  // The agent of a computer run now starts in the cloud.
  assert.deepEqual(settle(card("in_progress", { ...bot, start: "cloud" }), runningRun, human, {}), gone);
  assert.deepEqual(settle(card("in_progress", inCloud), cloudRun, human, {}), nothing);
  assert.deepEqual(settle(card("review", inCloud), cloudRun, agent, { status: "review" }), { end: "complete", queueFor: null });
});

test("the wall: a computer serves only computer runs, a sandbox only the one cloud run it was made for", () => {
  const computer = { runId: null };
  const sandbox = { runId: 7 };
  assert.deepEqual(servedRuns(computer), { start: "computer", id: null });
  assert.deepEqual(servedRuns(sandbox), { start: "cloud", id: 7 });
  assert.equal(serves(computer, { id: 7, start: "computer" }), true);
  assert.equal(serves(computer, { id: 7, start: "cloud" }), false);
  assert.equal(serves(sandbox, { id: 7, start: "cloud" }), true);
  assert.equal(serves(sandbox, { id: 8, start: "cloud" }), false);
  assert.equal(serves(sandbox, { id: 7, start: "computer" }), false);
  assert.equal(serves(sandbox, { id: 8, start: "computer" }), false);
});

test("a problem refuses only the queue: the card change and the end of an old run still happen", () => {
  const queue = { end: null, queueFor: 9 };
  assert.deepEqual(refuseQueue(queue, "cloud", NO_CLOUD), {
    settlement: { end: null, queueFor: null },
    refusal: NO_CLOUD,
  });
  assert.deepEqual(refuseQueue(queue, "cloud", null), { settlement: queue, refusal: null });
  assert.deepEqual(refuseQueue(queue, "computer", NO_CLOUD), { settlement: queue, refusal: null });
  // Ending a run is never refused: a card must be able to leave a cloud agent.
  const end = { end: "remove", queueFor: null } as const;
  assert.deepEqual(refuseQueue(end, "cloud", NO_CLOUD), { settlement: end, refusal: null });
});
