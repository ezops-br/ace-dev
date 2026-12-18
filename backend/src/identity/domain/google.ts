import type { ProviderAccount } from "./sign-in.js";
import { emailKey } from "./user.js";

// Google's own button gives the page an ID token, and the page posts it to ACE (step 24). These are
// the checks of the request and of the token's claims; the adapter checks the signature.

/** The cookie that keeps the secret of the browser's nonce. */
export const GOOGLE_COOKIE = "ace_next_google";

/** How long the cookie lives: as long as an ID token from Google's button. */
export const GOOGLE_COOKIE_MINUTES = 60;

/** The two ways Google writes its issuer. */
export const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

/** The least time between two reads of Google's keys made by a `kid` that is not in them. */
export const KEYS_READ_GAP_SECONDS = 60;

/** Why a Google sign-in is refused before ACE knows who it is. The message is for the human. */
export class GoogleRefused extends Error {
  constructor(readonly reason: "origin" | "expired" | "unchecked") {
    super(
      reason === "origin"
        ? "Google sign-in works only from the ACE web."
        : reason === "expired"
          ? "This Google sign-in has expired. Try again."
          : "Google's answer could not be checked.",
    );
  }
}

/** Google's keys could not be read. The message is for the human. */
export class GoogleUnreachable extends Error {
  constructor(options?: { cause?: unknown }) {
    super("ACE could not reach Google. Try again.", options);
  }
}

/** The request comes from the ACE web: a browser sends its origin with every POST. */
export function checkOrigin(origin: string | undefined, webUrl: string): void {
  if (origin !== webUrl) throw new GoogleRefused("origin");
}

/**
 * Who the ID token says the person is, once its claims pass: `iss` is Google, `aud` is our client
 * id, `exp` has not passed and `nonce` is the one of this browser. The signature is checked before.
 * The email counts only when Google says it is verified. Google is the authority for it when it
 * ends with `@gmail.com` or the token has `hd`, a Google Workspace account.
 */
export function googleAccount(claims: Record<string, unknown>, expected: { clientId: string; nonce: string; now: Date }): ProviderAccount {
  if (typeof claims.iss !== "string" || !GOOGLE_ISSUERS.includes(claims.iss)) throw new GoogleRefused("unchecked");
  if (claims.aud !== expected.clientId) throw new GoogleRefused("unchecked");
  if (typeof claims.sub !== "string" || claims.sub === "") throw new GoogleRefused("unchecked");
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= expected.now.getTime()) throw new GoogleRefused("expired");
  if (claims.nonce !== expected.nonce) throw new GoogleRefused("expired");
  const email = claims.email_verified === true && typeof claims.email === "string" ? emailKey(claims.email) : null;
  const workspace = typeof claims.hd === "string" && claims.hd !== "";
  return {
    provider: "google",
    id: claims.sub,
    name: typeof claims.name === "string" ? claims.name : null,
    login: null,
    email,
    authority: email !== null && (email.endsWith("@gmail.com") || workspace),
  };
}

/** Until when keys read at `readAt` are kept: the `max-age` of the answer's Cache-Control. With none, they are not kept. */
export function keysKeptUntil(cacheControl: string | null, readAt: Date): Date {
  const maxAge = /(?:^|[\s,])max-age=(\d+)/i.exec(cacheControl ?? "")?.[1];
  return new Date(readAt.getTime() + Number(maxAge ?? 0) * 1000);
}

/**
 * Whether a `kid` that is not in the keys may make ACE read them again: Google does not say that a
 * new key is published before it signs with it. At most once a minute, so made-up `kid`s do not turn
 * each request into a call to Google.
 */
export function mayReadKeysAgain(lastReadAt: Date | null, now: Date): boolean {
  return lastReadAt === null || now.getTime() - lastReadAt.getTime() >= KEYS_READ_GAP_SECONDS * 1000;
}
