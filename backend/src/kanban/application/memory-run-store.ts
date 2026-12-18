import { DEFAULT_ENGINE, type Engine } from "../../identity/domain/engine.js";
import { QUEUED, type Run, STEPS, isActive } from "../domain/run.js";
import type { RunFilter, RunStore } from "./ports.js";

/**
 * In-memory run store for the use case tests. It keeps the database's promise: one active run per
 * card. It knows no workspace: the tests that use it have one. `engineOf` gives the engine an agent
 * has now, as the users table does: a run keeps the one its agent has when it is queued.
 */
export function memoryRunStore(engineOf: (agentId: number) => Engine = () => DEFAULT_ENGINE): RunStore & { all(): Run[] } {
  let rows: Run[] = [];
  let nextId = 1;
  /** Which computer took each run: what the database keeps in runs.computer_name. */
  const claimedBy = new Map<number, string | null>();
  const activeOf = (cardId: number) => rows.find((run) => run.cardId === cardId && isActive(run)) ?? null;
  const served = (run: Run, of: RunFilter) => run.start === of.start && (of.id === null || run.id === of.id);
  const moved = (run: Run, state: Run["state"]) => {
    const next = { ...run, state };
    rows = rows.map((row) => (row === run ? next : row));
    return next;
  };
  return {
    all: () => rows,
    managedAgentFor: async () => null,
    async active(cardIds) {
      return rows.filter((run) => cardIds.includes(run.cardId) && isActive(run));
    },
    async settle(card, queueAs, decide) {
      const active = activeOf(card.id);
      const { end, queueFor } = decide(active);
      if (active && end === "remove") rows = rows.filter((run) => run !== active);
      if (active && end && end !== "remove") moved(active, STEPS[end].to);
      if (queueFor !== null) {
        if (activeOf(card.id)) throw new Error("One active run per card.");
        rows.push({ id: nextId++, cardId: card.id, ...(card.managedBy && { managedBy: card.managedBy }), agentId: queueFor, state: QUEUED, start: queueAs!, engine: engineOf(queueFor), wait: null, createdAt: "2026-01-01T00:00:00.000Z" });
      }
      return { ended: end ? active : null, queued: queueFor !== null ? rows.at(-1)! : null };
    },
    async find(id) {
      return rows.find((run) => run.id === id) ?? null;
    },
    async take(agentIds, _workspaceId, of, engines, computerName) {
      const run = rows.find(
        (row) =>
          row.state === STEPS.take.from && agentIds.includes(row.agentId) && served(row, of) && (engines === null || engines.includes(row.engine)),
      );
      if (!run) return null;
      claimedBy.set(run.id, computerName);
      return moved(run, STEPS.take.to);
    },
    async running(agentIds, _workspaceId, of, computerName) {
      return rows.filter(
        (run) =>
          run.state === STEPS.fail.from &&
          agentIds.includes(run.agentId) &&
          served(run, of) &&
          (computerName === null || claimedBy.get(run.id) === computerName),
      );
    },
    async move(id, step) {
      const run = rows.find((row) => row.id === id && row.state === step.from);
      return run ? moved(run, step.to) : null;
    },
    async setWait(id, wait, from) {
      const run = rows.find((row) => row.id === id && row.state === STEPS.fail.from);
      if (!run || (from !== undefined && JSON.stringify(run.wait) !== JSON.stringify(from))) return null;
      const next = { ...run, wait };
      rows = rows.map((row) => (row === run ? next : row));
      return next;
    },
  };
}
