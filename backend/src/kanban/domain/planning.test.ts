import assert from "node:assert/strict";
import { test } from "node:test";
import { Forbidden, Invalid } from "./errors.js";
import { ownComputer, personalAgent, resultDraft } from "./planning-agent.js";
import {
  type ChatTurn,
  checkDestination,
  checkDraft,
  checkPublication,
  checkRetry,
  checkTurn,
  type Conversation,
  draftScope,
  guestScope,
  INTAKE_REVISION,
  intakeTurn,
  personalWorkspace,
  type Plan,
  type PlanDraft,
  PlanningConflict,
  sameDraft,
  shownTurn,
  titleFromBrief,
} from "./planning.js";

const plan: Plan = {
  id: 1,
  projectId: 2,
  title: "Room",
  overview: "",
  assumptions: [],
  tasks: [{ key: "first", title: "Work", description: "" }],
  revision: 2,
  status: "draft",
  updatedAt: "",
  brief: "Room",
  sourceConversationId: null,
  sourceTurns: [],
  turns: [],
  cardIds: [],
  access: "creator",
  visibility: "project",
};

test("guest sharing accepts the reviewed project revision and projects only its scope", () => {
  const project: Plan = { ...plan, visibility: "project", sourceConversationId: 800, cardIds: [703] };
  assert.deepEqual(guestScope(project, project.revision), {
    ...draftScope(project), revision: project.revision, brief: project.brief,
  });
  assert.throws(() => guestScope(project, project.revision - 1), PlanningConflict);
  assert.throws(() => guestScope({ ...project, visibility: "private" }, project.revision), PlanningConflict);
});
const conversation: Conversation = { id: 1, title: "Room", projectId: null, updatedAt: "", plan: null, turns: [] };

test("the list title uses the first line and keeps Unicode characters whole", () => {
  assert.equal(titleFromBrief(" \n  A short brief\nA decision  "), "A short brief");
  assert.equal(titleFromBrief("💬".repeat(81)), "💬".repeat(80));
  assert.throws(() => checkTurn(" \r\n  "), Invalid);
  assert.doesNotThrow(() => checkTurn("Use é and 💬"));
});

test("a personal context requires a human and the chosen project stays fixed through handoff", () => {
  assert.throws(() => personalWorkspace({ workspaceId: 1, userId: 2, kind: "agent" }), Forbidden);
  assert.deepEqual(personalWorkspace({ workspaceId: 1, userId: 2, kind: "human" }), { workspaceId: 1, userId: 2 });
  assert.doesNotThrow(() => checkDestination(conversation, 3));
  assert.throws(() => checkDestination({ ...conversation, projectId: 2 }, 3), PlanningConflict);
  assert.throws(() => checkDestination({ ...conversation, plan: { projectId: 2, id: 8 } }, 3), PlanningConflict);
  assert.doesNotThrow(() => checkDestination({ ...conversation, projectId: 2, plan: { projectId: 2, id: 8 } }, 2));
  assert.throws(() => checkRetry(false), PlanningConflict);
});

test("an edit replaces a complete exact revision, preserving the order and identity of the tasks", () => {
  assert.doesNotThrow(() => checkDraft(plan, 2, plan));
  assert.throws(() => checkDraft(plan, 1, plan), PlanningConflict);
  assert.throws(() => checkDraft({ ...plan, status: "published" }, 2, plan), PlanningConflict);
  assert.throws(() => checkDraft(plan, 2, { ...plan, title: " " }), Invalid);
  assert.throws(() => checkDraft(plan, 2, { ...plan, tasks: [plan.tasks[0]!, plan.tasks[0]!] }), Invalid);
  assert.throws(() => checkDraft(plan, 2, { ...plan, tasks: [{ ...plan.tasks[0]!, title: " " }] }), Invalid);
  const other = { key: "next", title: "Second", description: "Detail" };
  const draft = { ...plan, assumptions: ["one", "two"], tasks: [...plan.tasks, other] };
  assert.equal(sameDraft(draft, structuredClone(draft)), true);
  assert.equal(sameDraft(draft, { ...draft, assumptions: ["two", "one"] }), false);
  assert.equal(sameDraft(draft, { ...draft, tasks: [other, ...plan.tasks] }), false);
  assert.equal(sameDraft(draft, { ...draft, tasks: [...plan.tasks, { ...other, description: "" }] }), false);
});

test("even a replay must name the published revision, and an empty plan cannot be published", () => {
  assert.throws(() => checkPublication({ ...plan, tasks: [] }, 2), Invalid);
  assert.throws(() => checkPublication({ ...plan, status: "published" }, 1), PlanningConflict);
  assert.doesNotThrow(() => checkPublication({ ...plan, status: "published", cardIds: [7] }, 2));
});

test("task and phase identities survive old text-only edits, and order and explicit graph changes affect the revision", () => {
  const phases = [{ id: "build", label: "Build" }, { id: "verify", label: "Verify" }];
  const [first] = plan.tasks;
  const second = { key: "test", title: "Test", description: "Run tests" };
  const last = { key: "ship", title: "Ship", description: "", phaseId: "verify", dependsOn: [first!.key, second.key] };
  const graph: PlanDraft = { ...draftScope(plan), phases, tasks: [last, { ...second, phaseId: "build" }, first!] };
  const textOnly = { ...draftScope(plan), tasks: [first!, second, { key: last.key, title: "Release", description: "" }] };
  const merged = draftScope(textOnly, graph);
  assert.deepEqual(merged, { ...graph, tasks: [first, graph.tasks[1], { ...last, title: "Release" }] });
  assert.doesNotThrow(() => checkDraft(plan, plan.revision, merged));
  assert.equal(sameDraft(graph, structuredClone(graph)), true);
  assert.equal(sameDraft(graph, { ...graph, phases: [...phases].reverse() }), false);
  assert.equal(
    sameDraft(graph, { ...graph, tasks: [{ ...last, dependsOn: [...last.dependsOn].reverse() }, ...graph.tasks.slice(1)] }),
    false,
  );
  const cleared = draftScope({
    ...textOnly,
    phases: [],
    tasks: textOnly.tasks.map((task) => ({ ...task, phaseId: null, dependsOn: [] })),
  }, graph);
  assert.deepEqual(cleared.phases, []);
  assert.ok(cleared.tasks.every((task) => task.phaseId === null && task.dependsOn?.length === 0));
  assert.doesNotThrow(() => checkDraft(plan, plan.revision, cleared));
  const missingPrerequisite = draftScope({ ...textOnly, tasks: textOnly.tasks.slice(1) }, graph);
  assert.throws(() => checkDraft(plan, plan.revision, missingPrerequisite), Invalid);
  const flat = draftScope(plan);
  assert.deepEqual(Object.keys(flat).sort(), ["assumptions", "overview", "tasks", "title"]);
  assert.deepEqual(Object.keys(flat.tasks[0]!).sort(), ["description", "key", "title"]);
});

test("prerequisites must refer to unique local tasks, and long dependency chains can be checked in reverse display order", () => {
  const tasks = Array.from({ length: 6000 }, (_, index) => ({
    key: String(index),
    title: "Task",
    description: "",
    dependsOn: index === 0 ? [] : [String(index - 1)],
  })).reverse();
  assert.doesNotThrow(() => checkDraft(plan, 2, { ...plan, tasks }));
  for (const dependencies of [["0"], ["outside"], ["1", "1"], ["5999"]]) {
    assert.throws(
      () => checkDraft(plan, 2, { ...plan, tasks: [...tasks.slice(0, -1), { ...tasks.at(-1)!, dependsOn: dependencies }] }),
      Invalid,
    );
  }
  for (const phases of [[{ id: "x", label: " " }], [{ id: "x", label: "First" }, { id: "x", label: "Duplicate" }]]) {
    assert.throws(() => checkDraft(plan, 2, { ...plan, phases }), Invalid);
  }
  assert.throws(() => checkDraft(plan, 2, { ...plan, tasks: [{ ...plan.tasks[0]!, phaseId: "outside" }] }), Invalid);
});

test("only a human's personal computer can accept model work, and a result can only supply its requested output", () => {
  const caller = { kind: "human", workspaceId: 1, userId: 2, computerId: 3, runId: null };
  assert.deepEqual(ownComputer(caller), { workspaceId: 1, userId: 2, computerId: 3 });
  assert.throws(() => ownComputer({ ...caller, runId: 2 }), Forbidden);
  assert.throws(() => ownComputer({ ...caller, computerId: null }), Forbidden);
  assert.throws(() => ownComputer({ ...caller, kind: "agent" }), Forbidden);
  assert.equal(resultDraft("chat", { text: "Reply" }, null, null), null);
  assert.throws(() => resultDraft("chat", { text: " " }, null, null), Invalid);
  assert.throws(() => resultDraft("chat", { text: "Reply", draft: plan }, plan, null), Invalid);
  assert.throws(() => resultDraft("refine", { text: "Reply", task: plan.tasks[0] }, plan, "another"), Invalid);
  const task = { ...plan.tasks[0]!, description: "Revised" };
  const result = resultDraft("refine", { text: "Reply", task }, plan, task.key);
  assert.deepEqual(result, { title: plan.title, overview: plan.overview, assumptions: [], tasks: [task] });
});

test("MCP planning authority belongs to an agent with a personal token", () => {
  const actor = { kind: "agent", workspaceId: 2, userId: 3, runId: null, computerId: null, computerName: null };
  assert.deepEqual(personalAgent(actor), { workspaceId: 2, userId: 3 });
  for (const forged of [{ kind: "human" }, { runId: 1 }, { computerId: 1 }, { computerName: "daemon" }]) {
    assert.throws(() => personalAgent({ ...actor, ...forged }), Forbidden);
  }
});

test("older private proposals inherit graph metadata only from their own revision", () => {
  const key = plan.tasks[0]!.key;
  const scope = {
    ...plan,
    phases: [{ id: "phase", label: "Build" }],
    tasks: [{ ...plan.tasks[0]!, phaseId: "phase", dependsOn: [] }],
  };
  const legacy: ChatTurn = {
    id: 9,
    role: "assistant",
    text: "Proposed wording",
    createdAt: "",
    agentName: "Worker",
    intent: null,
    work: null,
    proposal: { revision: plan.revision, taskKey: key, draft: draftScope(plan) },
  };
  assert.deepEqual(shownTurn(legacy, scope).proposal!.draft, draftScope(scope));
  assert.deepEqual(shownTurn(legacy, { ...scope, revision: scope.revision + 1 }).proposal!.draft, draftScope(plan));
  const wide = {
    ...scope,
    sourceTurns: ["Private conversation"],
    phases: [{ id: "phase", label: "Build", private: "hidden" }],
    tasks: [{ ...scope.tasks[0]!, sourceTurns: ["private"] }],
  };
  assert.deepEqual(draftScope(wide), draftScope(scope));
});

test("an agent's intake is its brief alone, or a valid draft for review with an optional summary", () => {
  assert.equal(INTAKE_REVISION, 1);
  assert.deepEqual(intakeTurn("Reset passwords"), { text: "Reset passwords" });
  assert.throws(() => intakeTurn(" "), Invalid);
  assert.throws(() => intakeTurn("Reset passwords", "Open question"), Invalid);
  const draft = {
    title: "Password reset",
    overview: "Email link",
    assumptions: [],
    phases: [{ id: "phase", label: "Build", private: "dropped" }],
    tasks: [
      { key: "token", title: "Issue token", description: "", phaseId: "phase" },
      { key: "mail", title: "Send email", description: "", dependsOn: ["token"] },
    ],
  };
  assert.deepEqual(intakeTurn("Reset passwords", undefined, draft), { text: "Reset passwords", draft: draftScope(draft) });
  assert.deepEqual(intakeTurn("Reset passwords", "Which DEV?", draft), { text: "Which DEV?", draft: draftScope(draft) });
  assert.throws(() => intakeTurn("Reset passwords", " ", draft), Invalid);
  const [token, mail] = draft.tasks;
  for (const invalid of [
    { ...draft, tasks: [{ ...token!, dependsOn: ["mail"] }, mail!] },
    { ...draft, tasks: [token!, { ...mail!, dependsOn: ["missing"] }] },
    { ...draft, tasks: [token!, { ...mail!, key: "token" }] },
    { ...draft, tasks: [{ ...token!, phaseId: "missing" }] },
    { ...draft, title: " " },
  ]) assert.throws(() => intakeTurn("Reset passwords", undefined, invalid), Invalid);
});
