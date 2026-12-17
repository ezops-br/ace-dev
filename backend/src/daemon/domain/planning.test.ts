import assert from "node:assert/strict";
import { test } from "node:test";
import { planningClaim, planningResult } from "./planning.js";

const first = "10000000-0000-4000-8000-000000000001";
const second = "20000000-0000-4000-8000-000000000002";
const item = { key: first, title: "Feed export", description: "CSV" };
const draft = { title: "Export", overview: "Share selected records", assumptions: [], tasks: [item] };
const fields = {
  id: 4, claimToken: "lease", agent: { id: 9, name: "Owner agent" },
  turns: [{ role: "user", text: "Make the columns explicit." }], brief: "Data export", draft, revision: 7,
};
const whole = planningClaim.parse({ ...fields, kind: "plan", taskKey: null });
const target = planningClaim.parse({ ...fields, kind: "refine", taskKey: first });
const phaseId = "30000000-0000-4000-8000-000000000003";
const mermaid = "Keep this text.\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\nAnd this paragraph.";
const structured = { ...draft, overview: mermaid, phases: [{ id: phaseId, label: "Preparation" }], tasks: [
  { ...item, phaseId, description: mermaid },
  { key: second, title: "Review", description: "Check the result", dependsOn: [first] },
] };
const graphClaim = planningClaim.parse({ ...whole, draft: structured });
const noNew = () => { throw new Error("Unexpected new identity"); };

test("full draft preserves retained keys and assigns the daemon's UUID only to new tasks", () => {
  const added = { key: null, title: "Preview", description: "" };
  const proposal = { text: "I propose these two tasks.", draft: { ...draft, tasks: [item, added] } };
  assert.deepEqual(planningResult(whole, JSON.stringify(proposal), () => second), {
    ...proposal, draft: { ...draft, tasks: [item, { ...added, key: second }] },
  });
  for (const tasks of [[item, item], [{ ...item, key: second }], [{ ...item, title: " " }]]) {
    assert.throws(() => planningResult(whole, JSON.stringify({ ...proposal, draft: { ...draft, tasks } }), () => second),
      { reason: "invalid_output" });
  }
});

test("a refinement accepts only the requested task, never a revised full draft or a different key", () => {
  const result = { text: "I propose these columns.", task: { ...item, description: "ID and date" } };
  assert.deepEqual(planningResult(target, "```json\n" + JSON.stringify(result) + "\n```", () => second), result);
  for (const other of [{ ...result, draft }, { ...result, task: { ...item, key: second } }, { ...result, text: "" }]) {
    assert.throws(() => planningResult(target, JSON.stringify(other), () => second), { reason: "invalid_output" });
  }
  assert.equal(planningClaim.safeParse({ ...target, taskKey: second }).success, false);
  assert.equal(planningClaim.safeParse({ ...target, revision: null }).success, false);
});

test("full drafting resolves new phase and task names, including forward references, before sending UUIDs", () => {
  const proposed = {
    ...structured, phases: [...structured.phases, { id: "new:verify", label: "Verification" }],
    tasks: [
      { ...structured.tasks[1], phaseId: "new:verify", dependsOn: ["new:preview", first] },
      { ...item, key: "new:preview", phaseId: "new:verify", dependsOn: [first] },
      structured.tasks[0],
    ],
  };
  const newPhase = "40000000-0000-4000-8000-000000000004";
  const newTask = "50000000-0000-4000-8000-000000000005";
  const ids = [newPhase, newTask];
  const result = planningResult(graphClaim, JSON.stringify({ text: "Review the proposal.", draft: proposed }), () => ids.shift()!);
  assert.deepEqual(result.draft, {
    ...structured, phases: [...structured.phases, { id: newPhase, label: "Verification" }],
    tasks: [
      { ...structured.tasks[1], phaseId: newPhase, dependsOn: [newTask, first] },
      { ...item, key: newTask, phaseId: newPhase, dependsOn: [first] },
      structured.tasks[0],
    ],
  });
  assert.ok(!JSON.stringify(result).includes("new:"));
});

test("omission retains graph by key across reordering, explicit null and empty clear it, and Mermaid remains ordinary text", () => {
  const flatTasks = [...structured.tasks].reverse().map(({ key, title, description }) => ({ key, title, description }));
  const propose = (value: unknown) => planningResult(graphClaim, JSON.stringify({ text: "Review", draft: value }), noNew).draft;
  assert.deepEqual(propose({ ...draft, overview: mermaid, tasks: flatTasks }), { ...structured, tasks: [...structured.tasks].reverse() });
  const cleared = { ...draft, phases: [], tasks: flatTasks.map((task) => ({ ...task, phaseId: null, dependsOn: [] })) };
  assert.deepEqual(propose(cleared), cleared);
  assert.deepEqual(graphClaim.draft, structured);
  assert.deepEqual(propose({ ...draft, overview: mermaid, tasks: [flatTasks[1]] })?.tasks[0]?.dependsOn, undefined);
});

test("unknown or reused names and references to removed or foreign entities fail before delivery", () => {
  const broken = [
    { ...structured, phases: [], tasks: structured.tasks },
    { ...structured, tasks: [structured.tasks[1]] },
    { ...structured, tasks: [{ ...item, key: "new:a", dependsOn: ["new:missing"] }] },
    { ...structured, tasks: [{ ...item, dependsOn: [phaseId] }] },
    { ...structured, tasks: [{ ...item, phaseId: first }] },
    { ...structured, phases: [{ id: "new:p", label: "One" }, { id: "new:p", label: "Two" }] },
    { ...structured, tasks: [{ ...item, key: "new:one" }, { ...item, key: "new:one" }] },
  ];
  for (const malformed of broken) {
    assert.throws(() => planningResult(graphClaim, JSON.stringify({ text: "Review", draft: malformed }), () => crypto.randomUUID()),
      { reason: "invalid_output" });
  }
});

test("a targeted text refinement cannot add or clear prerequisites, phase assignment or a sibling task", () => {
  const scoped = planningClaim.parse({ ...target, draft: structured });
  const changed = { text: "Review the wording.", task: { ...item, description: mermaid } };
  assert.deepEqual(planningResult(scoped, JSON.stringify(changed), noNew), changed);
  for (const field of [{ phaseId: null }, { dependsOn: [] }, { key: second }]) {
    assert.throws(() => planningResult(scoped, JSON.stringify({ ...changed, task: { ...changed.task, ...field } }), noNew),
      { reason: "invalid_output" });
  }
});
