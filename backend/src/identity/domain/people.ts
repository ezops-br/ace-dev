import type { Kind, Member, Role } from "./user.js";

// The people of a workspace: its human members. Only an owner adds or removes one.

/** A human member of a workspace, as the other members see it. */
export type Person = { id: number; name: string; email: string; role: Role };

/** An action the caller may not do. The message is for the human. */
export class NotAllowed extends Error {}
/** No human member with this id in the workspace. */
export class NoSuchPerson extends Error {}
/** The human is in the workspace already. */
export class AlreadyMember extends Error {}

export const ONLY_AN_OWNER = "Only an owner of this workspace can add or remove people.";

export function mayManagePeople(actor: { kind: Kind; role: Role }): boolean {
  return actor.kind === "human" && actor.role === "owner";
}

export function checkMayManagePeople(actor: { kind: Kind; role: Role }): void {
  if (!mayManagePeople(actor)) throw new NotAllowed(ONLY_AN_OWNER);
}

/** A human joins a workspace once. */
export function checkNotMember(user: { id: number }, people: Person[]): void {
  if (people.some((person) => person.id === user.id)) {
    throw new AlreadyMember("This person is already in this workspace.");
  }
}

/**
 * Who can be removed, and by whom. `people` is the workspace as it is now, so the one who removes
 * must still be an owner in it. A workspace always keeps an owner, and nobody removes themself.
 * Returns the person to remove.
 */
export function checkRemoval(byId: number, personId: number, people: Person[]): Person {
  const person = people.find((one) => one.id === personId);
  if (!person) throw new NoSuchPerson("No such person in this workspace.");
  const owners = people.filter((one) => one.role === "owner");
  if (person.role === "owner" && owners.length === 1) {
    throw new NotAllowed(`${person.name} is the last owner of this workspace and can not be removed.`);
  }
  if (person.id === byId) throw new NotAllowed("You can not remove yourself from a workspace.");
  if (!owners.some((one) => one.id === byId)) throw new NotAllowed(ONLY_AN_OWNER);
  return person;
}

/**
 * What removing a human from a workspace means: the human leaves it, and so does every agent they
 * own there. The users returned lose their membership and their tokens (agent tokens, run tokens
 * and computers) of this workspace. Nothing else changes: the user rows stay, with their other
 * workspaces and their sessions, which no longer open this workspace.
 */
export function leaving(personId: number, members: Member[]): number[] {
  return members.filter((member) => member.id === personId || member.ownerId === personId).map((member) => member.id);
}
