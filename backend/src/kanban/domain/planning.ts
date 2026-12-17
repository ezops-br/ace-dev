import { checkTitle } from "./card.js";
import { Forbidden, Invalid } from "./errors.js";

export type PlanningOwner = { workspaceId: number; userId: number };
export type NewTurn = { image?: string; clientRequestId: string; text: string; agentId: number | null; computerId: number | null };
export type NewPlanTurn = NewTurn & { kind: "chat" | "plan" | "refine"; revision?: number; taskKey?: string };
export type RetryTurn = { clientRequestId: string; agentId: number; computerId: number };
export type ChatTurn = {
  hasImage?: true;
  id: number;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  agentName: string | null;
  origin?: "mcp";
  agentId?: number;
  mcpAction?: "intake" | "proposal";
  intent: { kind: "chat" | "plan" | "refine"; revision: number | null; taskKey: string | null } | null;
  work: {
    agentId: number;
    agentName: string;
    computerId: number;
    computerName: string;
    state: "offline" | "queued" | "running" | "completed" | "failed";
    reason: string | null;
  } | null;
  proposal: { revision: number; draft: PlanDraft; taskKey: string | null } | null;
};
export type PlanRef = { id: number; projectId: number };
export type ConversationSummary = {
  id: number;
  title: string;
  projectId: number | null;
  updatedAt: string;
  plan: PlanRef | null;
};
export type Conversation = ConversationSummary & { turns: ChatTurn[]; result?: {id:number; context:string} };
export type PlanPhase = { id: string; label: string };
export type PlanTask = { key: string; title: string; description: string; phaseId?: string | null; dependsOn?: string[] };
export type PlanDraft = { title: string; overview: string; assumptions: string[]; phases?: PlanPhase[]; tasks: PlanTask[] };
export type PlanSummary = PlanRef & {
  title: string;
  revision: number;
  status: "draft" | "published";
  updatedAt: string;
  access: "creator" | "reader";
  visibility: "private" | "project";
};
export type Plan = PlanSummary & PlanDraft & {
  brief: string;
  sourceConversationId: number | null;
  sourceTurns: ChatTurn[];
  turns: ChatTurn[];
  cardIds: number[];
};
export type PublicPlan = PlanSummary & PlanDraft & { brief: string; cardIds: number[] };
export type GuestPlan = PlanDraft & { brief: string; revision: number };
export type GuestPlanLink = { token: string; revision: number; expiresAt: string };
export const GUEST_LINK_HOURS = 7 * 24;

/** A guest receives the exact reviewed scope with no room, author, conversation or board identifiers. */
export function guestScope(plan: Plan, revision: number): GuestPlan {
  checkRevision(plan, revision);
  if (plan.visibility !== "project") throw new PlanningConflict("Review and share this scope with the project first.");
  return { ...draftScope(plan), brief: plan.brief, revision };
}

/** Project only editable fields. Older writers can change text without knowing about a saved graph. */
export function draftScope(draft: PlanDraft, previous?: PlanDraft): PlanDraft {
  const phases = draft.phases ?? previous?.phases;
  const byKey = new Map(previous?.tasks.map((task) => [task.key, task]));
  return {
    title: draft.title,
    overview: draft.overview,
    assumptions: [...draft.assumptions],
    ...(phases ? { phases: phases.map(({ id, label }) => ({ id, label })) } : {}),
    tasks: draft.tasks.map(({ key, title, description, phaseId, dependsOn }) => {
      const original = byKey.get(key);
      const phase = phaseId === undefined ? original?.phaseId : phaseId;
      const prerequisites = dependsOn ?? original?.dependsOn;
      return {
        key,
        title,
        description,
        ...(phase !== undefined ? { phaseId: phase } : {}),
        ...(prerequisites ? { dependsOn: [...prerequisites] } : {}),
      };
    }),
  };
}

export function shownTurn(turn: ChatTurn, current?: PlanDraft & { revision: number }): ChatTurn {
  const { id, role, text, createdAt, agentName, work, proposal } = turn;
  return {
    id,
    role,
    text,
    createdAt,
    agentName: agentName ?? null,
    ...(turn.hasImage ? { hasImage: true } : {}),
    ...(turn.origin === "mcp" ? { origin: turn.origin, agentId: turn.agentId, mcpAction: turn.mcpAction } : {}),
    work: work ?? null,
    intent: turn.intent ?? (role === "user" ? { kind: "chat", revision: null, taskKey: null } : null),
    proposal: proposal
      ? {
        revision: proposal.revision,
        taskKey: proposal.taskKey ?? null,
        draft: draftScope(proposal.draft, current?.revision === proposal.revision ? current : undefined),
      }
      : null,
  };
}

export class PlanningConflict extends Error {}

export function personalWorkspace(caller: PlanningOwner & { kind: "human" | "agent" }): PlanningOwner {
  if (caller.kind !== "human") throw new Forbidden("Only a signed-in person can open chats and plans.");
  return { workspaceId: caller.workspaceId, userId: caller.userId };
}

/** A title for a list. The conversation and the plan retain the complete, unmodified brief. */
export function titleFromBrief(brief: string): string {
  return Array.from(brief.trim().split(/\r?\n/, 1)[0]!).slice(0, 80).join("");
}

export function checkTurn(text: string): void {
  if (text.trim() === "") throw new Invalid("Write a message first.");
}

export function checkRetry(sameInput: boolean): void {
  if (!sameInput) throw new PlanningConflict("This request was already used with different input.");
}

export function checkDestination(conversation: Conversation, projectId: number): void {
  if (conversation.plan && conversation.plan.projectId !== projectId) {
    throw new PlanningConflict("This conversation already has a plan in another project.");
  }
  if (conversation.projectId !== null && conversation.projectId !== projectId) {
    throw new PlanningConflict("Open the plan in the conversation's project.");
  }
}

export function checkRevision(plan: PlanSummary, revision: number): void {
  if (plan.revision !== revision) throw new PlanningConflict("The plan has a newer revision. Reload it to review your changes.");
}

export function checkDraft(plan: PlanSummary, revision: number, draft: PlanDraft): void {
  checkRevision(plan, revision);
  if (plan.status === "published") throw new PlanningConflict("The published scope is read-only.");
  checkScope(draft);
}

/** A personal agent's intake opens at this revision. Its draft is a private proposal for that revision. */
export const INTAKE_REVISION = 1;

/**
 * The private room message of a personal agent's intake. A draft becomes a proposal the creator
 * reviews; it does not change the saved scope. A summary explains the draft, so it needs one.
 */
export function intakeTurn(brief: string, summary?: string, draft?: PlanDraft): { text: string; draft?: PlanDraft } {
  checkTurn(brief);
  if (!draft) {
    if (summary !== undefined) throw new Invalid("Send a draft with the summary.");
    return { text: brief };
  }
  if (summary !== undefined) checkTurn(summary);
  const scope = draftScope(draft);
  checkScope(scope);
  return { text: summary ?? brief, draft: scope };
}

/** A scope's titles, unique task and phase IDs, and a prerequisite graph without cycles. */
export function checkScope(draft: PlanDraft): void {
  checkTitle(draft.title);
  const keys = new Set<string>();
  for (const task of draft.tasks) {
    checkTitle(task.title);
    if (keys.has(task.key)) throw new Invalid("Each task must have a different key.");
    keys.add(task.key);
  }
  const phases = new Set<string>();
  for (const phase of draft.phases ?? []) {
    if (!phase.label.trim()) throw new Invalid("A phase needs a label.");
    if (phases.has(phase.id)) throw new Invalid("Each phase must have a different ID.");
    phases.add(phase.id);
  }
  // Visit tasks whose prerequisites have all been visited. A cycle leaves a nonempty remainder.
  const remaining = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  const ready: string[] = [];
  for (const task of draft.tasks) {
    if (task.phaseId != null && !phases.has(task.phaseId)) throw new Invalid("Choose a phase in this plan.");
    const required = task.dependsOn ?? [];
    if (new Set(required).size !== required.length) throw new Invalid("List each prerequisite only once.");
    for (const key of required) {
      if (!keys.has(key)) throw new Invalid("Every prerequisite must be a task in this plan.");
      if (key === task.key) throw new Invalid("A task cannot depend on itself.");
      const children = dependents.get(key);
      if (children) children.push(task.key);
      else dependents.set(key, [task.key]);
    }
    remaining.set(task.key, required.length);
    if (required.length === 0) ready.push(task.key);
  }
  for (let i = 0; i < ready.length; i++) {
    for (const key of dependents.get(ready[i]!) ?? []) {
      const count = remaining.get(key)! - 1;
      remaining.set(key, count);
      if (count === 0) ready.push(key);
    }
  }
  if (ready.length !== keys.size) throw new Invalid("Task prerequisites must not form a cycle.");
}

export function sameDraft(left: PlanDraft, right: PlanDraft): boolean {
  const leftPhases = left.phases ?? [], rightPhases = right.phases ?? [];
  return left.title === right.title && left.overview === right.overview &&
    left.assumptions.length === right.assumptions.length && left.assumptions.every((a, i) => a === right.assumptions[i]) &&
    leftPhases.length === rightPhases.length &&
    leftPhases.every((phase, i) => phase.id === rightPhases[i]!.id && phase.label === rightPhases[i]!.label) &&
    left.tasks.length === right.tasks.length && left.tasks.every((task, index) => {
      const other = right.tasks[index]!;
      const deps = task.dependsOn ?? [], others = other.dependsOn ?? [];
      return task.key === other.key && task.title === other.title && task.description === other.description &&
        (task.phaseId ?? null) === (other.phaseId ?? null) && deps.length === others.length && deps.every((key, i) =>
          key === others[i]
        );
    });
}

export function checkPublication(plan: Plan, revision: number): void {
  checkRevision(plan, revision);
  if (plan.tasks.length === 0) throw new Invalid("Add at least one task before publishing.");
}
