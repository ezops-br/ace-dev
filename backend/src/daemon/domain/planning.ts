import { z } from "zod";
import type { FailureReason, TakenRequest, WorkResult } from "../../kanban/domain/planning-agent.js";

const text = z.string().refine((value) => !/[\u0000\uD800-\uDFFF]/u.test(value));
const nonblank = text.refine((value) => value.trim().length > 0);
const id = z.number().int().positive();
const key = z.uuid().transform((value) => value.toLowerCase());
const taskText = z.strictObject({ key, title: nonblank, description: text });
const phase = z.strictObject({ id: key, label: nonblank });
const task = taskText.extend({ phaseId: key.nullable().optional(), dependsOn: z.array(key).optional() });
const draft = z.strictObject({
  title: nonblank, overview: text, assumptions: z.array(text), tasks: z.array(task), phases: z.array(phase).optional(),
});
const context = z.object({
  image: z.string().optional(),
  id, claimToken: nonblank, agent: z.object({ id, name: nonblank }),
  turns: z.array(z.object({ role: z.enum(["user", "assistant"]), text })),
});

export const planningClaim = z.discriminatedUnion("kind", [
  context.extend({ kind: z.literal("chat"), brief: text.nullable(), revision: z.null(), draft: draft.nullable(), taskKey: z.null() }),
  context.extend({ kind: z.literal("plan"), brief: text, revision: id, draft, taskKey: z.null() }),
  context.extend({ kind: z.literal("refine"), brief: text, revision: id, draft, taskKey: key }),
]).refine((request) => request.kind !== "refine" || request.draft.tasks.some((item) => item.key === request.taskKey));

export type PlanningClaim = z.infer<typeof planningClaim> & TakenRequest;
export type PlanningResult = WorkResult;
export type PlanningFailure = FailureReason;
export type PlanningOutcome = PlanningResult | { reason: PlanningFailure };

export class PlanningError extends Error {
  constructor(readonly reason: PlanningFailure) { super(reason); }
}

// Local names let a proposal refer to a new task or phase before the daemon assigns its UUID.
const reference = z.union([key, z.string().regex(/^new:[a-zA-Z0-9][a-zA-Z0-9_-]*$/)]);
const proposedTask = taskText.extend({
  key: reference.nullable(), phaseId: reference.nullable().optional(), dependsOn: z.array(reference).optional(),
});
const proposedDraft = draft.extend({
  tasks: z.array(proposedTask), phases: z.array(phase.extend({ id: reference })).optional(),
});
const fullProposal = z.strictObject({ text: nonblank, draft: proposedDraft });
const singleProposal = z.strictObject({ text: nonblank, task: taskText });

function proposalIds(refs: (string | null)[], saved: Set<string>, newKey: () => string) {
  const byRef = new Map<string, string>();
  const used = new Set<string>();
  const ids = refs.map((ref) => {
    const fresh = ref === null || ref.startsWith("new:");
    if (!fresh && !saved.has(ref)) throw new PlanningError("invalid_output");
    const assigned = fresh ? key.parse(newKey()) : ref;
    if (used.has(assigned) || (fresh && saved.has(assigned)) || (ref !== null && byRef.has(ref))) {
      throw new PlanningError("invalid_output");
    }
    used.add(assigned);
    if (ref !== null) byRef.set(ref, assigned);
    return assigned;
  });
  return {
    ids,
    resolve(ref: string) {
      const found = byRef.get(ref);
      if (found === undefined) throw new PlanningError("invalid_output");
      return found;
    },
  };
}

/** Resolve references in either order. Task order and Markdown never create an edge. */
function resolveDraft(current: z.infer<typeof draft>, proposed: z.infer<typeof proposedDraft>, newKey: () => string) {
  const previous = new Map(current.tasks.map((task) => [task.key, task]));
  const phases = proposed.phases ?? current.phases;
  const phaseIds = proposalIds((phases ?? []).map((p) => p.id), new Set(current.phases?.map((p) => p.id)), newKey);
  const taskIds = proposalIds(proposed.tasks.map((t) => t.key), new Set(previous.keys()), newKey);
  const tasks = proposed.tasks.map((item, index) => {
    const saved = item.key === null ? undefined : previous.get(item.key);
    const phaseId = item.phaseId === undefined ? saved?.phaseId : item.phaseId;
    const dependsOn = item.dependsOn ?? saved?.dependsOn;
    return {
      key: taskIds.ids[index]!, title: item.title, description: item.description,
      ...(phaseId === undefined ? {} : { phaseId: phaseId === null ? null : phaseIds.resolve(phaseId) }),
      ...(dependsOn === undefined ? {} : { dependsOn: dependsOn.map(taskIds.resolve) }),
    };
  });
  return {
    ...proposed, tasks,
    ...(phases === undefined ? {} : { phases: phases.map((p, index) => ({ id: phaseIds.ids[index]!, label: p.label })) }),
  };
}

/** Check the local harness's final text before sending anything to ACE. */
export function planningResult(request: PlanningClaim, answer: string, newKey: () => string): PlanningResult {
  try {
    if (request.kind === "chat") return { text: nonblank.parse(answer).trim() };
    // Accept a single JSON code block as well as a bare JSON document.
    const content = answer.trim().match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i)?.[1] ?? answer;
    const json: unknown = JSON.parse(content);
    if (request.kind === "refine") {
      const proposed = singleProposal.parse(json);
      if (proposed.task.key !== request.taskKey) throw new PlanningError("invalid_output");
      return proposed;
    }
    const proposed = fullProposal.parse(json);
    return { text: proposed.text, draft: resolveDraft(request.draft, proposed.draft, newKey) };
  } catch {
    throw new PlanningError("invalid_output");
  }
}
