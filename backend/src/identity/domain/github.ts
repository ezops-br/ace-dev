import type { ProviderAccount } from "./sign-in.js";
import { emailKey } from "./user.js";

// The trip to GitHub (step 24): the browser goes to GitHub's sign-in page of the App of step 22
// and comes back with a code and the state. The state holds the secret of a cookie of the browser
// that started, so a sign-in started in another browser fails.

/** The cookie that keeps the secret of a trip to GitHub. */
export const SIGN_IN_COOKIE = "ace_next_sign_in";

/** How long a trip to GitHub may take. */
export const SIGN_IN_COOKIE_MINUTES = 10;

/** A sign-in state starts with this; a state of step 22 starts with a workspace id. */
export const SIGN_IN_STATE = "sign-in.";

export function signInState(secret: string): string {
  return `${SIGN_IN_STATE}${secret}`;
}

/** Why a GitHub sign-in is refused before ACE knows who it is. The message is for the human. */
export class GitHubRefused extends Error {
  constructor(readonly reason: "expired" | "code") {
    super(reason === "expired" ? "This GitHub sign-in has expired. Try again." : "GitHub did not accept this sign-in. Try again.");
  }
}

/** GitHub gave no answer ACE can use. The message is for the human. */
export class GitHubUnreachable extends Error {
  constructor() {
    super("ACE could not reach GitHub. Try again.");
  }
}

/** The state GitHub sent back holds the secret of this browser's cookie: else the trip expired or started elsewhere. */
export function checkSignInState(state: string, cookieSecret: string): void {
  if (cookieSecret === "" || state !== signInState(cookieSecret)) throw new GitHubRefused("expired");
}

/** Who GitHub says the person is (`GET /user` and `GET /user/emails`). */
export type GitHubPerson = {
  id: number;
  login: string;
  name: string | null;
  /** Empty when the App has no "Email addresses" permission. */
  emails: { email: string; primary: boolean; verified: boolean }[];
};

/**
 * The account of a GitHub person. The email is the primary one, and only when GitHub says it is
 * verified. GitHub is never the authority for an email: a verified email shows that the person had
 * that mailbox once, not that they have it now.
 */
export function githubAccount(person: GitHubPerson): ProviderAccount {
  const primary = person.emails.find((email) => email.primary && email.verified);
  return {
    provider: "github",
    id: String(person.id),
    name: person.name,
    login: person.login,
    email: primary ? emailKey(primary.email) : null,
    authority: false,
  };
}
