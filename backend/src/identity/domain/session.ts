export const SESSION_DAYS = 30;

/**
 * The name of the session cookie. It is ACE's own: legacy ACE sets "ace_session" for the whole
 * domain, so a browser can send both, and the two must never be mixed up.
 */
export const SESSION_COOKIE = "ace_next_session";

/** The browser may send the session only over HTTPS when the server's own address is HTTPS. */
export function secureCookie(aceUrl: string): boolean {
  return aceUrl.startsWith("https://");
}

/** When a session that starts now stops working. */
export function sessionExpiry(now: Date): Date {
  return new Date(now.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);
}

export function isExpired(expiresAt: Date, now: Date): boolean {
  return expiresAt <= now;
}
