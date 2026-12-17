import type { Log } from "../../log/domain/line.js";
import type { Card, CardEdit, Status } from "../domain/card.js";
import type { Actor } from "../domain/permission.js";
import { Forbidden, Invalid } from "../domain/errors.js";
import {
  type Answer,
  type CardWithRun,
  type Settlement,
  WAIT_CHANGED,
  MANAGED_START_DENIED,
  NO_CLOUD,
  answered,
  checkMayAnswer,
  refuseQueue,
  runIds,
  runStart,
  runnableBy,
  settle,
  withRun,
} from "../domain/run.js";
import type { Cards } from "./cards.js";
import type { CloudRuns, RunStore, RunTokens } from "./ports.js";

export type Runs = Omit<ReturnType<typeof runs>, "settleChange">;
export type SettleChange = ReturnType<typeof runs>["settleChange"];

/** The line of a run that ends when its card changes. A removed run is a cancelled one. */
const ENDED: Record<NonNullable<Settlement["end"]>, string> = {
  remove: "Run cancelled",
  complete: "Run completed",
  stop: "Run stopped",
};

/**
 * The card use cases with the runs around them: every change of a card settles the card's runs
 * (domain/run.ts), and every card answer shows the active run. The card use cases know nothing
 * about this. A run that ends here loses its token. A run queued for an agent that starts in the
 * cloud is launched through the hosted adapter after commit. Each change of a run writes a line to `log`.
 */
export function runs(store: RunStore, cards: Cards, tokens: RunTokens, cloud: CloudRuns | null, log: Log) {
  async function shown(workspaceId: number, found: Card[], actor: Actor): Promise<CardWithRun[]> {
    const [active, granted] = await Promise.all([
      store.active(found.map((card) => card.id)),
      actor.kind === "human" && found.some(card => card.assignee?.managed)
        ? store.managedAgentFor(workspaceId, actor.userId) : null,
    ]);
    return found.map((card) => withRun(card, active.find((run) => run.cardId === card.id) ?? null, actor, granted === card.assignee?.id));
  }

  async function settleChange(workspaceId: number, card: Card, actor: Actor, edit: CardEdit, save = store.settle, managedStart = false) {
    const agent = runnableBy(card);
    const queueAs = agent && runStart(agent);
    const admission = cloud && agent && queueAs === "cloud" && (!agent.managed || managedStart)
      ? await cloud.check(agent, workspaceId, managedStart ? actor.userId : undefined) : null;
    // The card change is saved before this. A cloud run that can not start is refused after the
    // settlement went through, so the card and its runs stay coherent: an old run ends and the
    // card waits for its owner's Start, with no run queued.
    const decided = { refusal: null as string | null, end: null as Settlement["end"] };
    const { ended, queued, refusal } = await save(
      { id: card.id, status: card.status, assigneeId: card.assignee?.id ?? null, ...(managedStart && { managedBy: actor.userId }) },
      queueAs,
      (active) => {
        const decision = refuseQueue(settle(card, active, actor, edit, managedStart), queueAs, cloud ? admission?.problem ?? null : NO_CLOUD);
        decided.refusal ??= decision.refusal;
        decided.end = decision.settlement.end;
        return decision.settlement;
      },
    );
    const ids = { workspaceId, projectId: card.projectId };
    // When the card belongs to a schedule, its transaction commits before a sandbox can read it.
    const afterSave = async () => {
      if (ended) {
        await tokens.revoke([ended.id]);
        if (decided.end) log.info(ENDED[decided.end], { ...ids, ...runIds(ended) });
      }
      if (queued) log.info("Run queued", { ...ids, ...runIds(queued), start: queued.start });
      // Not awaited: a sandbox takes many seconds. A failure there fails the run, with a comment.
      if (queued?.start === "cloud" && cloud && admission && agent) {
        void cloud.launch(queued, agent, workspaceId, card.projectId, admission.plan);
      }
    };
    return { runId: queued?.id, refusal: refusal ?? decided.refusal, afterSave };
  }

  async function settled(workspaceId: number, card: Card, actor: Actor, edit: CardEdit): Promise<CardWithRun> {
    const { refusal, afterSave } = await settleChange(workspaceId, card, actor, edit);
    await afterSave();
    if (refusal !== null) throw new Invalid(refusal);
    return (await shown(workspaceId, [card], actor))[0]!;
  }

  return {
    // The card and assignment have just been saved together with the schedule's last card.
    // Use the same settlement as a Start on the board, including the actual queued run id.
    settleChange,

    async startManaged(workspaceId: number, actor: Actor, id: number): Promise<CardWithRun> {
      const card = await cards.read(workspaceId, id);
      const agent = runnableBy(card);
      if (!agent?.managed) throw new Invalid("Choose an In progress card assigned to ACE.");
      if (actor.kind !== "human" || await store.managedAgentFor(workspaceId, actor.userId) !== agent.id) {
        throw new Forbidden(MANAGED_START_DENIED);
      }
      const { refusal, afterSave } = await settleChange(workspaceId, card, actor, {}, store.settle, true);
      await afterSave();
      if (refusal) throw new Invalid(refusal);
      return (await shown(workspaceId, [await cards.read(workspaceId, id)], actor))[0]!;
    },

    async create(
      workspaceId: number,
      actor: Actor,
      input: { projectId: number; title: string; description?: string; status?: Status; assigneeId?: number | null; parentId?: number; clientRequestId?: string },
    ): Promise<CardWithRun> {
      // Filing a ticket never starts its agent. Its owner can start it on the card.
      return (await shown(workspaceId, [await cards.create(workspaceId, actor, input)], actor))[0]!;
    },

    async read(workspaceId: number, actor: Actor, id: number): Promise<CardWithRun> {
      return (await shown(workspaceId, [await cards.read(workspaceId, id)], actor))[0]!;
    },

    async list(workspaceId: number, actor: Actor, projectId: number, status?: Status): Promise<CardWithRun[]> {
      return shown(workspaceId, await cards.list(workspaceId, projectId, status), actor);
    },

    /**
     * The owner of the card's agent answers what its terminal asks. `to` is the text the owner
     * saw. The daemon reads the answer from the run and types it.
     */
    async answer(workspaceId: number, actor: Actor, id: number, to: string, answer: Answer): Promise<CardWithRun> {
      const card = await cards.read(workspaceId, id);
      const run = (await store.active([id]))[0] ?? null;
      const grant = card.assignee?.managed && actor.kind === "human"
        && await store.managedAgentFor(workspaceId, actor.userId) === card.assignee.id;
      checkMayAnswer(actor, card.assignee, run, grant);
      const wait = answered(run?.wait ?? null, to, answer);
      // The wait can change between the read and the write. Then the answer is for an old text.
      if (!(await store.setWait(run!.id, wait, run!.wait!))) throw new Invalid(WAIT_CHANGED);
      log.info("Run answered", { workspaceId, projectId: card.projectId, ...runIds(run!) });
      return (await shown(workspaceId, [card], actor))[0]!;
    },

    async update(workspaceId: number, actor: Actor, id: number, edit: CardEdit): Promise<CardWithRun> {
      return settled(workspaceId, await cards.update(workspaceId, actor, id, edit), actor, edit);
    },

    // A PR changes neither the status nor the assignee, so the runs are only shown, not settled.
    async addPr(workspaceId: number, actor: Actor, id: number, url: string): Promise<CardWithRun> {
      return (await shown(workspaceId, [await cards.addPr(workspaceId, id, url)], actor))[0]!;
    },

    async removePr(workspaceId: number, actor: Actor, id: number, prId: number): Promise<CardWithRun> {
      return (await shown(workspaceId, [await cards.removePr(workspaceId, id, prId)], actor))[0]!;
    },

    /**
     * For users who left the workspace: every card given to one of them is given to nobody. It is
     * a card change like any other, so the rule of domain/run.ts removes the active run.
     */
    async unassign(workspaceId: number, actor: Actor, userIds: number[]): Promise<void> {
      for (const id of await cards.assignedTo(workspaceId, userIds)) {
        await settled(workspaceId, await cards.update(workspaceId, actor, id, { assigneeId: null }), actor, { assigneeId: null });
      }
    },

    /**
     * For agents whose way to start changed: the runs of every card given to one of them are
     * settled again (domain/run.ts). No card changes and no run is queued.
     */
    async resettle(workspaceId: number, actor: Actor, agentIds: number[]): Promise<void> {
      for (const id of await cards.assignedTo(workspaceId, agentIds)) {
        await settled(workspaceId, await cards.read(workspaceId, id), actor, {});
      }
    },

    /** The database deletes the runs of a deleted card. The token of its active run goes with it. */
    async remove(workspaceId: number, actor: Actor, id: number): Promise<void> {
      const active = await store.active([id]);
      await cards.remove(workspaceId, actor, id);
      await tokens.revoke(active.map((run) => run.id));
      for (const run of active) log.info(ENDED.remove, { workspaceId, ...runIds(run) });
    },
  };
}
