import { InvalidUser, type User } from "./user.js";

// Signing in and changing a password with a password. The use case reads, hashes and locks; these
// decide from what it found. A password is checked before the user is locked, because checking is
// slow; under the lock the use case asks again whether that password is still the one saved, since
// a reset or another change may have come between.

export const WRONG_CURRENT = "The current password is wrong.";

/** The one answer to a sign-in that is refused, whatever the reason: a stranger learns nothing about the email. */
export const WRONG_LOGIN = "Wrong email or password.";

/** A user signs in with a password only when they have one and it matched. */
export function signsIn(user: Pick<User, "passwordHash" | "suspended"> | null, matched: boolean): boolean {
  return user !== null && !user.suspended && user.passwordHash !== null && matched;
}

/** The password that was checked is still the one saved: nothing changed it since. */
export function samePassword(checkedHash: string, locked: Pick<User, "passwordHash" | "suspended"> | null): boolean {
  return locked !== null && !locked.suspended && locked.passwordHash === checkedHash;
}

export function checkCurrentPassword(matched: boolean): void {
  if (!matched) throw new InvalidUser(WRONG_CURRENT);
}

/**
 * Whether a change of password is saved, under the lock. False when its session ended meanwhile (a
 * reset ends every session): the human is signed out. Refused when the password it checked is no
 * longer the one saved (another session changed it).
 */
export function changeSaves(checkedHash: string, locked: Pick<User, "passwordHash" | "suspended"> | null, sessionAlive: boolean): boolean {
  if (locked === null || !sessionAlive) return false;
  if (!samePassword(checkedHash, locked)) throw new InvalidUser(WRONG_CURRENT);
  return true;
}
