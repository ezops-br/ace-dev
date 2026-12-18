import { Invalid, NotFound } from "../domain/errors.js";
import {
  checkDraft,
  checkRetry,
  checkRevision,
  draftScope,
  type Plan,
  PlanningConflict,
  type PlanningOwner,
} from "../domain/planning.js";
import {
  type Computer,
  type Dispatch,
  type FailureReason,
  resultDraft,
  type StoredRequest,
  type TakenRequest,
  type WorkResult,
} from "../domain/planning-agent.js";
import type { PlanningStore, PlanningTransaction, TurnParent } from "./ports.js";

export async function dispatch(tx: PlanningTransaction, turnId: number, input: Dispatch, plan: Plan | null) {
  const replay = await tx.requestByKey(turnId, input.clientRequestId);
  if (replay) {
    checkRetry(
      replay.agentId === input.agentId && replay.computerId === input.computerId && replay.kind === input.kind &&
        replay.revision === input.revision && replay.taskKey === input.taskKey,
    );
    return;
  }
  const prior = await tx.latestRequest(turnId);
  if (prior?.state === "completed") throw new PlanningConflict("This message already received a reply.");
  if (prior?.state === "running" || prior?.state === "queued") {
    const machine = await tx.device(prior.computerId);
    const available = machine && !machine.revoked && (prior.state === "running" || machine.connected);
    if (!prior.expired && available && await tx.agent(prior.agentId)) {
      throw new PlanningConflict("A response to this message is already pending.");
    }
    await tx.finish(prior.id, "failed", prior.expired ? "timeout" : available ? "agent_unavailable" : "offline");
  }
  const agent = await tx.agent(input.agentId);
  if (!agent) throw new NotFound("Computer agent not found.");
  const device = await tx.device(input.computerId);
  if (!device) throw new NotFound("Computer not found.");
  if (input.kind !== "chat") {
    if (!plan || input.revision === null) throw new Invalid("Choose the saved plan revision.");
    checkRevision(plan, input.revision);
    if (plan.status === "published") throw new PlanningConflict("The published scope is read-only.");
    if (input.kind === "refine" && !plan.tasks.some((t) => t.key === input.taskKey)) {
      throw new Invalid("Choose a task on this revision.");
    }
  }
  await tx.createRequest(turnId, input, agent.name, device);
}

export type PlanningAssistance = ReturnType<typeof planningAssistance>;

export function planningAssistance(store: PlanningStore) {
  async function parent(tx: PlanningTransaction, req: StoredRequest, lock: boolean) {
    if (req.planId !== null) {
      if (lock) await tx.lockPlan(req.projectId!, req.planId);
      return tx.plan(req.projectId!, req.planId);
    }
    if (lock) await tx.lockConversation(req.conversationId!);
    return tx.conversation(req.conversationId!);
  }

  function stale(req: StoredRequest, room: Awaited<ReturnType<typeof parent>>) {
    return req.kind !== "chat" && (!("revision" in room) || room.status === "published" || room.revision !== req.revision);
  }

  async function settle(
    computer: Computer,
    id: number,
    token: string,
    action: { type: "renew" } | { type: "complete"; result: WorkResult; hash: string } | { type: "fail"; reason: FailureReason },
  ) {
    const accepted = await store.write(computer, async (tx) => {
      await tx.requireComputer(computer.computerId);
      const found = await tx.request(id);
      if (!found || found.computerId !== computer.computerId || found.claimToken !== token) {
        throw new NotFound("Planning request not found.");
      }
      // Room lock first, as in a human edit or retry. Re-read the claim after acquiring both locks.
      const room = await parent(tx, found, true);
      const req = (await tx.request(id, true))!;
      if (req.state === "completed") return action.type === "complete" && action.hash === req.resultHash;
      if (req.state === "failed") return action.type === "fail" && action.reason === req.reason;
      if (req.state !== "running") return false;
      const agent = await tx.agent(req.agentId);
      if (!agent || req.expired || stale(req, room)) {
        await tx.finish(id, "failed", !agent ? "agent_unavailable" : req.expired ? "timeout" : "revision_changed");
        return false;
      }
      if (action.type === "renew") {
        await tx.heartbeat(computer.computerId, false);
        await tx.renew(id);
      } else if (action.type === "fail") {
        await tx.finish(id, "failed", action.reason);
      } else {
        const plan = "revision" in room ? room : null;
        const next = resultDraft(req.kind, action.result, plan, req.taskKey);
        if (next && plan) checkDraft(plan, req.revision!, next);
        const target: TurnParent = plan ? { planId: plan.id } : { conversationId: room.id };
        const proposal = next ? { revision: req.revision!, draft: next, taskKey: req.taskKey } : null;
        await tx.reply(target, req.turnId, req.agentName, action.result.text, proposal);
        if (plan) await tx.touchPlan(plan.id);
        else await tx.touchConversation(room.id);
        await tx.finish(id, "completed", null, action.hash);
      }
      return true;
    });
    if (!accepted) throw new PlanningConflict("This planning claim or its saved revision is no longer current.");
  }

  return {
    agents: (owner: PlanningOwner) => store.read(owner).agents(),
    async take(computer: Computer, available: boolean | null, images = false): Promise<TakenRequest | null> {
      return store.write(computer, async (tx) => {
        await tx.requireComputer(computer.computerId);
        await tx.heartbeat(computer.computerId, available);
        if (!available) return null;
        const req = await tx.nextRequest(computer.computerId, images);
        if (!req) return null;
        const agent = await tx.agent(req.agentId);
        const room = await parent(tx, req, false);
        if (!agent || stale(req, room)) {
          await tx.finish(req.id, "failed", !agent ? "agent_unavailable" : "revision_changed");
          return null;
        }
        const plan = "revision" in room ? room : null;
        const saved = plan && req.kind === "chat"
          ? (await tx.humanTurn({ planId: plan.id }, req.turnId)).submission.roomContext
          : undefined;
        const draft = saved ? draftScope(saved.draft) : plan ? draftScope(plan) : null;
        const source = plan && req.kind !== "chat" ? plan.sourceTurns : [];
        const image = req.conversationId && room.turns.some(turn => turn.id === req.turnId && turn.hasImage)
          ? await tx.conversationImage(req.conversationId, req.turnId) : undefined;
        await tx.heartbeat(computer.computerId, false);
        return {
          ...(image && { image }),
          id: req.id,
          claimToken: await tx.claim(req.id, computer.computerId),
          agent: { id: agent.id, name: agent.name },
          kind: req.kind,
          turns: [...source, ...room.turns.filter((turn) => turn.id <= req.turnId)].map(({ role, text }) => ({ role, text })),
          brief: saved?.brief ?? plan?.brief ?? ("result" in room ? room.result?.context : null) ?? null,
          draft,
          revision: req.revision,
          taskKey: req.taskKey,
        };
      });
    },
    renew: (computer: Computer, id: number, token: string) => settle(computer, id, token, { type: "renew" }),
    complete: (computer: Computer, id: number, token: string, result: WorkResult, hash: string) =>
      settle(computer, id, token, { type: "complete", result, hash }),
    fail: (computer: Computer, id: number, token: string, reason: FailureReason) =>
      settle(computer, id, token, { type: "fail", reason }),
  };
}
