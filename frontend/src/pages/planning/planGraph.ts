import type { PlanDraft, PlanPhase, PlanTask } from "../../api";

export function taskGroups({ phases = [], tasks }: PlanDraft) {
  const groups = phases.map((phase) => ({ phase, tasks: [] as PlanTask[] }));
  const byId = new Map(groups.map((group) => [group.phase.id, group]));
  const unphased: PlanTask[] = [];
  for (const task of tasks) {
    const group = task.phaseId ? byId.get(task.phaseId) : undefined;
    (group?.tasks ?? unphased).push(task);
  }
  const ordered: { phase: PlanPhase | null; tasks: PlanTask[] }[] = groups;
  if (unphased.length) ordered.push({ phase: null, tasks: unphased });
  return ordered;
}

export function dependencyEdges(tasks: PlanTask[]) {
  const keys = new Set(tasks.map((task) => task.key));
  return tasks.flatMap((task) => [...new Set(task.dependsOn)].filter((key) => key !== task.key && keys.has(key))
    .map((key) => ({ from: key, to: task.key })));
}

/** What a task waits for, by task number: "after Task 2, 3". Empty when it waits for nothing. */
export function afterLabel(tasks: PlanTask[], task: PlanTask) {
  const wanted = new Set(task.dependsOn ?? []);
  const numbers = tasks.flatMap((one, i) => one.key !== task.key && wanted.has(one.key) ? [i + 1] : []);
  return numbers.length ? `after Task ${numbers.join(", ")}` : "";
}

/** A task cannot require any of its own direct or indirect dependents. */
export function downstreamTasks(tasks: PlanTask[], key: string) {
  const children = new Map<string, string[]>();
  for (const { from, to } of dependencyEdges(tasks)) {
    if (!children.has(from)) children.set(from, []);
    children.get(from)!.push(to);
  }
  const visited = new Set([key]);
  const queue = [key];
  for (let i = 0; i < queue.length; i++) {
    for (const next of children.get(queue[i]) ?? []) {
      if (!visited.has(next)) { visited.add(next); queue.push(next); }
    }
  }
  return visited;
}

export function releaseRemovedPhases(tasks: PlanTask[], phases: PlanPhase[]) {
  const kept = new Set(phases.map((phase) => phase.id));
  return tasks.map((task) => task.phaseId && !kept.has(task.phaseId) ? { ...task, phaseId: null } : task);
}

/** Review the effective scope when an older proposal leaves existing graph fields unchanged. */
export function proposalScope(draft: PlanDraft, saved: PlanDraft): PlanDraft {
  const prior = new Map(saved.tasks.map((task) => [task.key, task]));
  return { ...draft, phases: draft.phases ?? saved.phases, tasks: draft.tasks.map((task) => ({
    ...task,
    phaseId: task.phaseId === undefined ? prior.get(task.key)?.phaseId : task.phaseId,
    dependsOn: task.dependsOn ?? prior.get(task.key)?.dependsOn,
  })) };
}
