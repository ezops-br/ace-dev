import { type User, isConfirmed } from "./user.js";

// Public sign up, and what a new account for an email does to the account that has it.

/** Sign up is closed on this server. The message is for the human. */
export class SignUpClosed extends Error {
  constructor() {
    super("Sign up is closed on this server.");
  }
}

export function checkSignUpOpen(open: boolean): void {
  if (!open) throw new SignUpClosed();
}

/**
 * What a sign up does to the account that has its email. `hasLogin`: that account has a Google or
 * GitHub sign-in. `create`: there is none. `rename`: the account is not confirmed, so it does not
 * hold its email, and takes the new name. `keep`: the account is confirmed and nothing about it
 * changes; the link it gets is a reset.
 */
export function signUpChange(existing: User | null, hasLogin: boolean): "create" | "rename" | "keep" {
  if (existing === null) return "create";
  return isConfirmed(existing, hasLogin) ? "keep" : "rename";
}

/**
 * What "Add a person" does to the account that has the email. `hasLogin`: that account has a Google
 * or GitHub sign-in. `create`: there is none. `replace`: the account is not confirmed, so the person
 * the owner adds takes its place, with the owner's name and first password. `join`: a confirmed
 * account joins with its own name and password.
 */
export function addPersonChange(existing: User | null, hasLogin: boolean): "create" | "replace" | "join" {
  if (existing === null) return "create";
  return isConfirmed(existing, hasLogin) ? "join" : "replace";
}

/** The workspace a human gets the first time they get in, when they are in none. */
export function ownWorkspaceName(name: string): string {
  return `${name}'s workspace`;
}

export function needsOwnWorkspace(workspaces: number): boolean {
  return workspaces === 0;
}
