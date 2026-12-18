import type { Engine } from "../../identity/domain/engine.js";
import type { Card, CardEdit, Member } from "./card.js";
import { Forbidden, Invalid, NotFound } from "./errors.js";
import { type Actor, mayStart } from "./permission.js";

/**
 * The states of a run and every way it changes. Nothing else changes a run.
 *
 *   (none)  -> queued     the owner of an agent that a computer or the cloud starts leaves a card
 *                         in in_progress and given to it (`settle`)
 *   queued  -> running    a daemon takes it (`STEPS.take`): the daemon of a dev's computer, or the
 *                         one in the run's cloud sandbox (`serves`)
 *   running -> completed  the server, when an agent moves the card out of in_progress, for example
 *                         to review (`settle`, `STEPS.complete`)
 *   running -> stopped    the server, when a human moves the card out of in_progress: the human
 *                         interrupts the work (`settle`, `STEPS.stop`)
 *   running -> failed     the daemon reports it, with a message (`STEPS.fail`)
 *   queued, running -> removed   the card is no longer given to the run's agent, the agent now
 *                                starts another way, a queued run's card left in_progress, or the
 *                                card is deleted (`settle`)
 *
 * There is no "cancelled" state: a cancelled run is a removed run.
 */
export const RUN_STATES = ["queued", "running", "completed", "stopped", "failed"] as const;
export type RunState = (typeof RUN_STATES)[number];

/** A card has at most one active run. A completed, stopped or failed run is the record and is never active. */
export const ACTIVE_STATES = ["queued", "running"] as const;
export type ActiveState = (typeof ACTIVE_STATES)[number];

export const QUEUED: RunState = "queued";

/** A change from one state to another. A run that is not in `from` does not take the step. */
export type Step = { from: RunState; to: RunState };

export const STEPS = {
  take: { from: "queued", to: "running" },
  complete: { from: "running", to: "completed" },
  stop: { from: "running", to: "stopped" },
  fail: { from: "running", to: "failed" },
} as const satisfies Record<string, Step>;

/** What the owner answers a waiting agent: one of the choices shown (counted from 0), or a text. */
export type Answer = { choice: number } | { text: string };

/**
 * A running run waits for a human: the agent's terminal asks something. `text` is what the
 * terminal shows and `choices` are the choices it gives, if any. `answer` is what the owner
 * answered, until the daemon has typed it. The daemon sets and clears a wait; only the owner answers.
 */
export type Wait = { text: string; choices: string[]; answer: Answer | null };

/** Where a run's agent is started: on a computer of its owner, or in a cloud sandbox ACE makes for the run. */
export const RUN_STARTS = ["computer", "cloud"] as const;
export type RunStart = (typeof RUN_STARTS)[number];

/**
 * One attempt by an agent on a card. The card does not point to it. `start` is how its agent
 * started when it was queued. `engine` is the engine of its agent when it was queued: it never
 * changes after, whatever the agent is set to. `wait` is null when it does not wait.
 */
export type Run = {
  id: number;
  cardId: number;
  agentId: number;
  state: RunState;
  managedBy?: number;
  start: RunStart;
  engine: Engine;
  wait: Wait | null;
  createdAt: string;
};

/** The ids of a run, for its lines in the log. */
export function runIds(run: Pick<Run, "id" | "cardId" | "agentId">): { runId: number; cardId: number; agentId: number } {
  return { runId: run.id, cardId: run.cardId, agentId: run.agentId };
}

export function isActive(run: Pick<Run, "state">): boolean {
  return (ACTIVE_STATES as readonly RunState[]).includes(run.state);
}

/** A wait as its owner sees it. `answered`: the answer is given and the terminal has not gone on yet. */
export type ShownWait = { text: string; choices: string[]; answered: boolean };

/**
 * What a card answer shows next to the card. Never stored on the card.
 * - `run`: its active run, or null, with the engine it was queued with. `waits`: the run waits for
 *   the owner of its agent to answer.
 *   `wait`: what it asks, for that owner only (`mayStart`). The text comes from the owner's
 *   computer, so everyone else gets null.
 * - `startBy`: the user id of the only human who can start the card's agent, when the card waits
 *   for that (`waitsFor`). Else null.
 */
export type CardWithRun = Card & {
  run: { state: ActiveState; agentId: number; engine: Engine; waits: boolean; wait: ShownWait | null } | null;
  startBy: number | null;
};

export function withRun(card: Card, run: Run | null, actor: Actor, managedGrant = false): CardWithRun {
  const active = run !== null && isActive(run) ? run : null;
  const { wait = null } = active ?? {};
  // The wait belongs to the agent of the active run. A card that names another agent is a pair
  // that came apart, and its text is shown to nobody.
  const owner =
    active !== null && card.assignee !== null && card.assignee.id === active.agentId && controlsRun(actor, card.assignee, active, managedGrant);
  return {
    ...card,
    run: active && {
      state: active.state as ActiveState,
      agentId: active.agentId,
      engine: active.engine,
      waits: wait !== null,
      wait: wait && owner ? { text: wait.text, choices: wait.choices, answered: wait.answer !== null } : null,
    },
    startBy: waitsFor(card, active),
  };
}

/**
 * How the runs of this member start. Only an agent that a computer or the cloud starts has runs.
 * An agent started by hand never has one: its owner starts it. Null: no runs.
 */
export function runStart(member: Pick<Member, "kind" | "start">): RunStart | null {
  const start = RUN_STARTS.find((one) => one === member.start);
  return member.kind === "agent" && start ? start : null;
}

/**
 * The agent a new run of this card can be queued for: the card is in in_progress and given to an
 * agent that a computer or the cloud starts.
 */
export function runnableBy(card: Pick<Card, "status" | "assignee">): Member | null {
  return card.status === "in_progress" && card.assignee && runStart(card.assignee) ? card.assignee : null;
}

/** The owner a card waits for: it could have a run, it has no active one, so its agent's owner must start it. */
export function waitsFor(card: Pick<Card, "status" | "assignee">, active: Pick<Run, "state"> | null): number | null {
  return active === null ? (runnableBy(card)?.ownerId ?? null) : null;
}

/**
 * What to do with the runs of one card: end its active run, and/or queue a new one for an agent.
 * `end`: remove the run, or move it through the step of that name in `STEPS`.
 */
export type Settlement = { end: "remove" | "complete" | "stop" | null; queueFor: number | null };

/**
 * The rule asked after every change of a card.
 * - An active run lives only while its card is given to the run's agent and that agent starts
 *   the way the run was queued for. If the assignee changes or is cleared, by anyone, or the agent
 *   now starts another way (by hand, or the cloud in place of a computer), the run is removed,
 *   also when it is running.
 * - When the card leaves in_progress, by anyone: a queued run is removed. A running run is kept
 *   as the record, and who moved the card says how it ended: an agent delivers (completed), a
 *   human interrupts the work (stopped).
 * - A run is queued when the human who owns the assigned agent (`mayStart`) sets the status and/or
 *   the assignee, the card is then in in_progress and given to that agent, and the card has no
 *   active run. One active run per card. Setting the status to in_progress again is the "Start".
 * - A change by anyone else never queues. Another human can leave the card in in_progress and
 *   given to the agent: it then waits for the owner (`waitsFor`). An agent that takes a card is
 *   already working.
 */
export function settle(
  card: Pick<Card, "status" | "assignee">,
  active: Pick<Run, "agentId" | "state" | "start"> | null,
  actor: Actor,
  edit: Pick<CardEdit, "status" | "assigneeId">,
  managedStart = false,
): Settlement {
  let end: Settlement["end"] = null;
  if (active !== null) {
    if (card.assignee?.id !== active.agentId || runStart(card.assignee) !== active.start) end = "remove";
    else if (card.status !== "in_progress") {
      if (active.state !== STEPS.stop.from) end = "remove";
      else end = actor.kind === "human" ? "stop" : "complete";
    }
  }
  const free = active === null || end !== null;
  const asked = edit.status !== undefined || edit.assigneeId !== undefined;
  const agent = runnableBy(card);
  const requested = agent?.managed ? managedStart && actor.kind === "human" : asked && agent && mayStart(actor, agent);
  return { end, queueFor: free && requested && agent ? agent.id : null };
}

// The daemon: a program that takes the runs of a human's agents. It runs on that human's computer,
// or in the cloud sandbox ACE made for one run.

/**
 * Who serves runs: a computer of a human (`runId` null), or the cloud sandbox made for the run
 * `runId`. `computerId`: the computer's token, which its engine checks are kept under.
 */
export type Server = Actor & { runId: number | null; computerName: string | null; computerId: number | null };

/**
 * The wall between the two kinds. A computer serves only runs that start on a computer, never a
 * cloud run. A sandbox serves only the one cloud run it was made for.
 */
export function servedRuns(server: Pick<Server, "runId">): { start: RunStart; id: number | null } {
  return server.runId === null ? { start: "computer", id: null } : { start: "cloud", id: server.runId };
}

export function serves(server: Pick<Server, "runId">, run: Pick<Run, "id" | "start">): boolean {
  const { start, id } = servedRuns(server);
  return run.start === start && (id === null || run.id === id);
}

/** The agent of the run, when the daemon's human owns it. Null when the run is not theirs to serve. */
export function agentOf(run: Pick<Run, "agentId">, ownedAgents: Member[]): Member | null {
  return ownedAgents.find((agent) => agent.id === run.agentId) ?? null;
}

export function runNotFound(id: number): NotFound {
  return new NotFound(`Run ${id} not found.`);
}

/** Only a running run can fail. */
export function checkCanFail(run: Pick<Run, "id" | "state">): void {
  if (run.state !== STEPS.fail.from) throw notRunning(run);
}

export function notRunning(run: Pick<Run, "id">): Invalid {
  return new Invalid(`Run ${run.id} is not running. Only a running run can fail.`);
}

export const DAEMON_RESTARTED = "The daemon restarted while this run was running. The work may be unfinished.";

const FAILURE_MESSAGES = {
  agent: "The agent run ended without completing the work.",
  restarted: DAEMON_RESTARTED,
} as const;

export type FailureOutcome = keyof typeof FAILURE_MESSAGES;

/** Only sentences chosen by the server may go into shared comments and logs. */
export function failureComment(outcome: FailureOutcome): string {
  return `Run failed: ${FAILURE_MESSAGES[outcome]}`;
}

// A run that waits for an answer.

/** Only a running run can wait: its agent has a terminal. */
export function checkCanWait(run: Pick<Run, "id" | "state">): void {
  if (run.state !== STEPS.fail.from) throw new Invalid(`Run ${run.id} is not running. Only a running run can wait.`);
}

/** A new wait, as the daemon reports it. It has no answer: an answer to an older text is dropped. */
export function asked(text: string, choices: string[]): Wait {
  if (text.trim() === "") throw new Invalid("Give the text the terminal shows.");
  return { text, choices, answer: null };
}

/**
 * What a typed answer may hold. The daemon presses it key by key, and these are the keys it can
 * press. No other sign reaches the terminal, so it is refused here, where the owner sees why.
 */
export const ANSWER_TEXT = /^[A-Za-z0-9 ,.\/;-]+$/;

export const NOT_WAITING = "The agent does not wait for an answer.";
export const WAIT_CHANGED = "The agent now asks something else. Read it and answer again.";
export const ALREADY_ANSWERED = "This is already answered. The answer is on its way to the agent.";
export const MANAGED_START_DENIED = "You do not have access to run ACE in this workspace.";
export const ONLY_OWNER_ANSWERS = "Only the human who owns an agent can answer it.";

/**
 * Answering an agent types into a terminal on its owner's computer. So only its owner answers, as
 * only its owner starts it. The question comes from the agent of the active run: a card that names
 * another agent answers nothing.
 */
function controlsRun(actor: Actor, agent: { ownerId: number | null; managed?: boolean }, run: Pick<Run, "managedBy"> | null, managedGrant: boolean) {
  return agent.managed ? managedGrant && actor.kind === "human" && run?.managedBy === actor.userId : mayStart(actor, agent);
}

export function checkMayAnswer(
  actor: Actor,
  agent: { id: number; ownerId: number | null; managed?: boolean } | null,
  run: Pick<Run, "agentId" | "managedBy"> | null,
  managedGrant = false,
): void {
  if (agent === null || (run !== null && run.agentId !== agent.id) || !controlsRun(actor, agent, run, managedGrant)) {
    throw new Forbidden(ONLY_OWNER_ANSWERS);
  }
}

/**
 * The wait with the owner's answer. `to` is the text the owner saw: an answer to a text the
 * terminal no longer shows is refused, so a "yes" never lands on another question.
 */
export function answered(wait: Wait | null, to: string, answer: Answer): Wait {
  if (wait === null) throw new Invalid(NOT_WAITING);
  if (wait.text !== to) throw new Invalid(WAIT_CHANGED);
  if (wait.answer !== null) throw new Invalid(ALREADY_ANSWERED);
  if ("choice" in answer) {
    if (!Number.isInteger(answer.choice) || wait.choices[answer.choice] === undefined) {
      throw new Invalid("Pick one of the choices shown.");
    }
    return { ...wait, answer: { choice: answer.choice } };
  }
  if (!ANSWER_TEXT.test(answer.text)) {
    throw new Invalid("An answer can hold letters, digits, spaces and these signs: , . - / ;");
  }
  return { ...wait, answer: { text: answer.text } };
}

// A historical cloud assignment remains readable when hosted execution is unavailable.

export const NO_CLOUD = "ACE can not start an agent in the cloud: this server has no cloud provider set up.";
/**
 * No run is queued for a cloud agent that can not start: its owner is told why. The rest of the
 * settlement still happens, because the card change is already saved: an old run ends, and the
 * card stays in in_progress and waits for its owner's Start. `refusal` is the reason to tell the
 * owner; null when nothing was refused.
 */
export function refuseQueue(
  settlement: Settlement,
  queueAs: RunStart | null,
  problem: string | null,
): { settlement: Settlement; refusal: string | null } {
  if (settlement.queueFor === null || queueAs !== "cloud" || problem === null) {
    return { settlement, refusal: null };
  }
  return { settlement: { ...settlement, queueFor: null }, refusal: problem };
}
