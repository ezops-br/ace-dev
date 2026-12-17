import {
  checkDestination,
  checkDraft,
  checkPublication,
  checkRetry,
  checkRevision,
  checkTurn,
  draftScope,
  GUEST_LINK_HOURS,
  guestScope,
  type NewPlanTurn,
  type NewTurn,
  type Plan,
  type PlanDraft,
  PlanningConflict,
  type PlanningOwner,
  type RetryTurn,
  sameDraft,
  titleFromBrief,
} from "../domain/planning.js";
import { Invalid } from "../domain/errors.js";
import { checkImage } from "../domain/image.js";
import { dispatch } from "./planning-assistance.js";
import type { PlanningStore, PlanningTransaction, TurnOptions, TurnParent } from "./ports.js";

export type Planning = ReturnType<typeof planning>;

/** A repeated key is an acknowledgement of the original submission, including after a lost response. */
async function submit(tx: PlanningTransaction, parent: TurnParent, turn: NewPlanTurn, plan: Plan | null) {
  const { agentId, computerId, kind, revision, taskKey } = turn;
  if ((agentId === null) !== (computerId === null)) throw new Invalid("Select both an agent and its computer.");
  if ((kind === "chat") !== (revision === undefined) || (kind === "refine") !== (taskKey !== undefined)) {
    throw new Invalid("Choose the revision and task for this request.");
  }
  const options: TurnOptions = { agentId, computerId, kind, revision, taskKey };
  // Ordinary room replies have no revision guard. Preserve the scope that accompanied the user's message.
  if (plan && kind === "chat") options.roomContext = { brief: plan.brief, draft: draftScope(plan) };
  const saved = await tx.append(parent, turn, options);
  if (!saved.created) {
    const old = saved.submission;
    checkRetry(
      saved.text === turn.text && (old.agentId ?? null) === agentId && (old.computerId ?? null) === computerId &&
        (old.kind ?? "chat") === kind && old.revision === revision && old.taskKey === taskKey,
    );
    return false;
  }
  if (plan && revision !== undefined) {
    checkRevision(plan, revision);
    if (plan.status === "published") throw new PlanningConflict("The published scope is read-only.");
    if (taskKey && !plan.tasks.some((task) => task.key === taskKey)) throw new Invalid("Choose a task on this revision.");
  }
  if (agentId !== null && computerId !== null) {
    await dispatch(tx, saved.id, {
      agentId,
      computerId,
      kind,
      revision: revision ?? null,
      taskKey: taskKey ?? null,
      clientRequestId: turn.clientRequestId,
    }, plan);
  }
  return true;
}

async function retry(tx: PlanningTransaction, parent: TurnParent, turnId: number, input: RetryTurn, plan: Plan | null) {
  const { submission } = await tx.humanTurn(parent, turnId);
  await dispatch(tx, turnId, {
    ...input,
    kind: submission.kind ?? "chat",
    revision: submission.revision ?? null,
    taskKey: submission.taskKey ?? null,
  }, plan);
}

export function planning(store: PlanningStore) {
  return {
    conversations: (owner: PlanningOwner) => store.read(owner).conversations(),
    conversationImage: (owner: PlanningOwner, id: number, turnId: number) => store.read(owner).conversationImage(id, turnId),
    conversation: (owner: PlanningOwner, id: number) => store.read(owner).conversation(id),
    plan: (owner: PlanningOwner, projectId: number, id: number) => store.read(owner).viewPlan(projectId, id),
    guestSnapshot: (token: string) => store.guestSnapshot(token),

    guestLink(owner: PlanningOwner, projectId: number, id: number) {
      return store.write(owner, async (tx) => {
        await tx.lockPlan(projectId, id);
        return tx.guestLink(id);
      });
    },
    createGuestLink(owner: PlanningOwner, projectId: number, id: number, revision: number) {
      return store.write(owner, async (tx) => {
        await tx.lockPlan(projectId, id);
        const snapshot = guestScope(await tx.plan(projectId, id), revision);
        const active = await tx.guestLink(id);
        if (!active) return tx.saveGuestLink(id, snapshot, GUEST_LINK_HOURS);
        if (active.revision !== revision) throw new PlanningConflict("Revoke the existing guest link before sharing a new revision.");
        return active;
      });
    },
    revokeGuestLink(owner: PlanningOwner, projectId: number, id: number, token: string) {
      return store.write(owner, async (tx) => {
        await tx.lockPlan(projectId, id);
        await tx.revokeGuestLink(id, token);
      });
    },

    async plans(owner: PlanningOwner, projectId?: number) {
      const reader = store.read(owner);
      if (projectId !== undefined) await reader.requireProject(projectId);
      return reader.plans(projectId);
    },

    async createConversation(owner: PlanningOwner, projectId: number | null, opening: NewTurn) {
      if (!await checkImage(opening.image)) checkTurn(opening.text);
      return store.write(owner, async (tx) => {
        if (projectId !== null) await tx.requireProject(projectId);
        const made = await tx.insertConversation(projectId, opening.clientRequestId, titleFromBrief(opening.text.trim() || "Image"));
        await submit(tx, { conversationId: made.id }, { ...opening, kind: "chat" }, null);
        const conversation = await tx.conversation(made.id);
        checkRetry(conversation.projectId === projectId && conversation.turns[0]?.text === opening.text);
        return conversation;
      });
    },

    async addConversationTurn(owner: PlanningOwner, id: number, turn: NewTurn) {
      if (!await checkImage(turn.image)) checkTurn(turn.text);
      return store.write(owner, async (tx) => {
        await tx.lockConversation(id);
        if (await submit(tx, { conversationId: id }, { ...turn, kind: "chat" }, null)) await tx.touchConversation(id);
        return tx.conversation(id);
      });
    },

    async retryConversationTurn(owner: PlanningOwner, id: number, turnId: number, input: RetryTurn) {
      return store.write(owner, async (tx) => {
        await tx.lockConversation(id);
        await retry(tx, { conversationId: id }, turnId, input, null);
        return tx.conversation(id);
      });
    },
    async handoff(owner: PlanningOwner, id: number, projectId: number, brief: string) {
      checkTurn(brief);
      return store.write(owner, async (tx) => {
        // Appends take this same lock before allocating a turn id. No later append can enter the frozen prefix.
        await tx.lockConversation(id);
        await tx.requireProject(projectId);
        const conversation = await tx.conversation(id);
        checkDestination(conversation, projectId);
        if (conversation.plan) {
          const existing = await tx.plan(projectId, conversation.plan.id);
          checkRetry(existing.brief === brief);
          return existing;
        }
        const lastTurn = conversation.turns.at(-1);
        if (!lastTurn) throw new Invalid("Save a message before opening Planning.");
        const made = await tx.insertPlan({
          projectId,
          brief,
          title: titleFromBrief(brief),
          origin: { conversationId: id, throughTurnId: lastTurn.id, snapshot: conversation.turns },
        });
        await tx.touchConversation(id);
        return tx.plan(projectId, made.id);
      });
    },

    async createPlan(owner: PlanningOwner, projectId: number, opening: NewTurn) {
      checkTurn(opening.text);
      return store.write(owner, async (tx) => {
        await tx.requireProject(projectId);
        const made = await tx.insertPlan({
          projectId,
          brief: opening.text,
          title: titleFromBrief(opening.text),
          origin: { requestId: opening.clientRequestId },
        });
        checkRetry(made.projectId === projectId);
        const plan = await tx.plan(projectId, made.id);
        await submit(tx, { planId: made.id }, { ...opening, kind: "plan", revision: 1 }, plan);
        return tx.plan(projectId, made.id);
      });
    },

    async addPlanTurn(owner: PlanningOwner, projectId: number, id: number, turn: NewPlanTurn) {
      checkTurn(turn.text);
      return store.write(owner, async (tx) => {
        await tx.lockPlan(projectId, id);
        if (await submit(tx, { planId: id }, turn, await tx.plan(projectId, id))) await tx.touchPlan(id);
        return tx.plan(projectId, id);
      });
    },
    async retryPlanTurn(owner: PlanningOwner, projectId: number, id: number, turnId: number, input: RetryTurn) {
      return store.write(owner, async (tx) => {
        await tx.lockPlan(projectId, id);
        await retry(tx, { planId: id }, turnId, input, await tx.plan(projectId, id));
        return tx.plan(projectId, id);
      });
    },
    async share(owner: PlanningOwner, projectId: number, id: number, revision: number, brief: string, input: PlanDraft) {
      checkTurn(brief);
      return store.write(owner, async (tx) => {
        await tx.lockPlan(projectId, id);
        const plan = await tx.plan(projectId, id);
        const draft = draftScope(input, plan);
        if (plan.visibility === "project") {
          checkRetry(
            plan.brief === brief && sameDraft(plan, draft) && (revision === plan.revision || revision + 1 === plan.revision),
          );
          return plan;
        }
        checkRevision(plan, revision);
        if (plan.status === "published") {
          if (!sameDraft(plan, draft)) throw new PlanningConflict("The published scope is read-only.");
        } else checkDraft(plan, revision, draft);
        await tx.share(id, brief, draft);
        return tx.plan(projectId, id);
      });
    },

    async save(owner: PlanningOwner, projectId: number, id: number, revision: number, input: PlanDraft) {
      return store.write(owner, async (tx) => {
        await tx.lockPlan(projectId, id);
        const plan = await tx.plan(projectId, id);
        const draft = draftScope(input, plan);
        checkDraft(plan, revision, draft);
        if (sameDraft(plan, draft)) return plan;
        await tx.replaceDraft(id, draft);
        return tx.plan(projectId, id);
      });
    },

    async publish(owner: PlanningOwner, projectId: number, id: number, revision: number) {
      return store.write(owner, async (tx) => {
        await tx.lockPlan(projectId, id);
        const plan = await tx.plan(projectId, id);
        checkPublication(plan, revision);
        if (plan.status === "published") return plan;
        const ids: number[] = [];
        for (const task of plan.tasks) ids.push(await tx.insertTodoCard(projectId, task));
        await tx.recordPublication(id, ids);
        return tx.plan(projectId, id);
      });
    },
  };
}
