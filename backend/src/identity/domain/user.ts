export const KINDS = ["human", "agent"] as const;
export type Kind = (typeof KINDS)[number];

export const ROLES = ["owner", "member"] as const;
export type Role = (typeof ROLES)[number];

/**
 * How an agent starts. `computer`: a connected computer of its owner starts it for the cards given
 * to it. `cloud`: ACE starts it in a cloud sandbox for the cards given to it. `hand`: its owner
 * connects a tool through MCP and tells it what to do; ACE never starts it.
 */
export const STARTS = ["computer", "cloud", "hand"] as const;
export type Start = (typeof STARTS)[number];

export const DEFAULT_START: Start = "computer";

export type User = {
  id: number;
  name: string;
  kind: Kind;
  email: string | null;
  /** Never the password itself. Only a human has one. */
  passwordHash: string | null;
  suspended?: boolean;
  ownerId: number | null;
  /** Only an agent has one. */
  start: Start | null;
};

/** A user as the other members of a workspace see it. */
export type Member = Pick<User, "id" | "name" | "kind" | "ownerId" | "start"> & { managed?: boolean };

export type NewUser = Omit<User, "id">;

/** A wrong input for a user. The message is for the human. */
export class InvalidUser extends Error {}

function checkName(name: string): string {
  if (name.trim() === "") throw new InvalidUser("Name must not be empty.");
  return name;
}

export const MIN_PASSWORD_LENGTH = 8;

export function checkPassword(password: string): string {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new InvalidUser(`A password needs at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  return password;
}

/**
 * The kept form of an email: no spaces around it, lower case. ACE compares every email in it and
 * saves a new one in it; an email saved before step 23 keeps its spelling.
 */
export function emailKey(email: string): string {
  return email.trim().toLowerCase();
}

/** An email a human can be made with, in its kept form. */
export function checkEmail(email: string): string {
  const key = emailKey(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(key)) throw new InvalidUser("Give a valid email, like ana@example.com.");
  return key;
}

/**
 * A human has an email, no owner and no way to start. A human made by public sign up has no
 * password until they use their link.
 */
export function newHuman(name: string, email: string, passwordHash: string | null): NewUser {
  return { name: checkName(name), kind: "human", email: checkEmail(email), passwordHash, ownerId: null, start: null };
}

/**
 * A human is confirmed once they have a password or a Google or GitHub sign-in (`hasLogin`): only
 * the link sent to their mailbox, an owner, the seed or the human themself ever sets a password. A
 * human made by public sign up is not confirmed until they use their link, and such an account does
 * not hold its email.
 */
export function isConfirmed(user: Pick<User, "passwordHash">, hasLogin: boolean): boolean {
  return user.passwordHash !== null || hasLogin;
}

/** An agent has one human owner, a way to start, no email and no password. */
export function newAgent(name: string, owner: Pick<User, "id" | "kind">, start: Start = DEFAULT_START): NewUser {
  if (owner.kind !== "human") throw new Error("The owner of an agent must be a human.");
  return { name: checkName(name), kind: "agent", email: null, passwordHash: null, ownerId: owner.id, start };
}

/**
 * The workspace of a new token. A token works in one workspace only, and its user must be a
 * member of it. With no id asked, a user with exactly one workspace gets that one. Null when
 * the choice is not clear or not allowed.
 */
export function pickWorkspace(memberOf: { id: number }[], asked?: number): number | null {
  if (asked === undefined) return memberOf.length === 1 ? memberOf[0]!.id : null;
  return memberOf.some((workspace) => workspace.id === asked) ? asked : null;
}
