import type { Status } from "./card.js";
import { Forbidden } from "./errors.js";

/** Who makes a call, as far as the rules care. Plain data: kanban knows nothing else about a caller. */
export type Actor = { userId: number; kind: "human" | "agent"; role: "owner" | "member" };

/** The three columns of the table. An agent is an agent whatever its role says. */
export type Who = "owner" | "member" | "agent";

export function who(actor: Actor): Who {
  return actor.kind === "agent" ? "agent" : actor.role;
}

const DONE: Status = "done";

/**
 * Who may do what. This is the whole list of limits: anything not named here (read, create a
 * card, edit, move to any other status, comment, add a PR address, give a card to yourself,
 * start an agent you own) is allowed for every caller in the workspace. `refusal` is the sentence a caller gets when the answer is no.
 */
export const PERMISSIONS = {
  moveToDone: { owner: true, member: true, agent: false, refusal: `Only a human can move a card to ${DONE}.` },
  deleteCard: { owner: true, member: true, agent: false, refusal: "Only a human can delete a card." },
  assignToAnyone: {
    owner: true,
    member: true,
    agent: false,
    refusal: "An agent can assign a card only to itself, not to another user and not to nobody.",
  },
  createProject: { owner: true, member: true, agent: false, refusal: "Only a human can create a project." },
  editProject: { owner: true, member: true, agent: false, refusal: "Only a human can change a project's name and key." },
  describeProject: { owner: true, member: true, agent: false, refusal: "Only a human can change the description of a project." },
  editProjectKnowledge: { owner: true, member: true, agent: false, refusal: "Only a human can save project knowledge." },
  // The repositories decide where every member's agent works, so only an owner chooses them.
  chooseRepos: {
    owner: true,
    member: false,
    agent: false,
    refusal: "Only an owner of the workspace can choose the repositories of a project.",
  },
  // Nobody may: a human starts only the agents they own (`mayStart`).
  startAgentOfAnother: {
    owner: false,
    member: false,
    agent: false,
    refusal: "Only the human who owns an agent can start it.",
  },
} as const;

export type Action = keyof typeof PERMISSIONS;

export function may(actor: Actor, action: Action): boolean {
  return PERMISSIONS[action][who(actor)];
}

export function checkMay(actor: Actor, action: Action): void {
  if (!may(actor, action)) throw new Forbidden(PERMISSIONS[action].refusal);
}

/** Putting a card in done is the guarded move, on create and on update alike. */
export function checkMayPutIn(actor: Actor, status: Status | undefined): void {
  if (status === DONE) checkMay(actor, "moveToDone");
}

/** Giving a card to yourself is free. Another user, or nobody, is the guarded choice. */
export function checkMayAssign(actor: Actor, assigneeId: number | null | undefined): void {
  if (assigneeId !== undefined && assigneeId !== actor.userId) checkMay(actor, "assignToAnyone");
}

/**
 * Starting an agent runs it on the computer of its owner. So a human starts only the agents they
 * own. The role in the workspace gives nothing here: an agent of another human is the guarded
 * choice, and nobody has it.
 */
export function mayStart(actor: Actor, agent: { ownerId: number | null }): boolean {
  return (actor.kind === "human" && agent.ownerId === actor.userId) || may(actor, "startAgentOfAnother");
}

/** The refusal sentences that apply to one kind of caller, in table order. */
export function limitsOf(caller: Who): string[] {
  return Object.values(PERMISSIONS)
    .filter((rule) => !rule[caller])
    .map((rule) => rule.refusal);
}
