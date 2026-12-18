import assert from "node:assert/strict";
import test from "node:test";
import { afterLabel, dependencyEdges, downstreamTasks, proposalScope, releaseRemovedPhases, taskGroups } from "./planGraph.ts";

type Meta = { title?: string; phaseId?: string | null; dependsOn?: string[] };
type Task = { key: string; title: string; description: string } & Meta;
type Phase = { id: string; label: string };
const task = (key: string, metadata: Meta = {}): Task => ({ key, title: key, description: "", ...metadata });
const draft = (tasks: Task[], phases?: Phase[]) => ({ title: "", overview: "", assumptions: [], tasks, phases });

test("phase grouping preserves canonical task order and gives unstructured drafts no invented edges", () => {
  const plain = draft([task("B"), task("A")]);
  assert.deepEqual(taskGroups(plain), [{ phase: null, tasks: plain.tasks }]);
  assert.deepEqual(dependencyEdges(plain.tasks), []);

  const phases = [{ id: "prepare", label: "Prepare" }, { id: "empty", label: "Later" }];
  const mixed = draft([task("B"), task("A", { phaseId: "prepare" }), task("C", { phaseId: "prepare" })], phases);
  assert.deepEqual(taskGroups(mixed).map((group) => [group.phase?.id, group.tasks.map((one) => one.key)]), [
    ["prepare", ["A", "C"]], ["empty", []], [undefined, ["B"]],
  ]);
  assert.deepEqual(mixed.tasks.map((one) => one.key), ["B", "A", "C"]);
});

test("only real same-plan prerequisites are drawn and downstream tasks cannot become prerequisites", () => {
  const tasks = [task("A"), task("B", { dependsOn: ["A", "A", "other", "B"] }), task("C", { dependsOn: ["B"] })];
  assert.deepEqual(dependencyEdges(tasks), [{ from: "A", to: "B" }, { from: "B", to: "C" }]);
  assert.deepEqual([...downstreamTasks(tasks, "A")], ["A", "B", "C"]);
  assert.deepEqual([...downstreamTasks(tasks, "C")], ["C"]);
});

test("private proposal review retains omitted graph fields by stable key and honors explicit clearing", () => {
  const phases = [{ id: "start", label: "Start" }];
  const prior = draft([task("A", { phaseId: "start" }), task("B", { phaseId: "start", dependsOn: ["A"] })], phases);
  const textEdit = draft([task("B", { title: "Revised" }), task("A")]);
  const reviewed = proposalScope(textEdit, prior);
  assert.deepEqual(reviewed.phases, phases);
  assert.deepEqual(reviewed.tasks[0], task("B", { title: "Revised", phaseId: "start", dependsOn: ["A"] }));
  const cleared = draft([task("B", { phaseId: null, dependsOn: [] })], []);
  assert.deepEqual(proposalScope(cleared, prior), cleared);
  assert.equal(releaseRemovedPhases(prior.tasks, [])[1].phaseId, null);
  assert.deepEqual(releaseRemovedPhases(prior.tasks, [])[1].dependsOn, ["A"]);
});

test("a task names what it waits for by task number, in task order, and only tasks of this plan", () => {
  const tasks = [task("A"), task("B"), task("C", { dependsOn: ["B", "A", "gone", "C"] }), task("D")];
  assert.equal(afterLabel(tasks, tasks[2]), "after Task 1, 2");
  assert.equal(afterLabel(tasks, tasks[0]), "");
  assert.equal(afterLabel(tasks, task("E", { dependsOn: ["D"] })), "after Task 4");
});
