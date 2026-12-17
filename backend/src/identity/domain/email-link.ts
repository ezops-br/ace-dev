// The link ACE sends by email so that a human chooses their password. One kind of link serves a
// new account and a forgotten password: using it sets the password, which confirms the email.

/** How long a link works. */
export const LINK_MINUTES = 60;

/** The least time between two links of one human. */
export const LINK_GAP_SECONDS = 60;

/** The link of one human, as ACE keeps it: never the secret, only its hash. */
export type EmailLink = { secretHash: string; createdAt: Date; expiresAt: Date; usedAt: Date | null };

/** Why a link can not be used. The message is for the human. */
export class LinkRefused extends Error {
  constructor(readonly reason: "invalid" | "used" | "expired") {
    super(
      reason === "invalid"
        ? "This link does not work."
        : reason === "used"
          ? "This link was already used."
          : "This link has expired.",
    );
  }
}

/** The email could not be sent. The message is for the human. */
export class MailNotSent extends Error {
  constructor(options?: { cause?: unknown }) {
    super("ACE could not send the email. Try again.", options);
  }
}

export function newLink(secretHash: string, now: Date): EmailLink {
  return { secretHash, createdAt: now, expiresAt: new Date(now.getTime() + LINK_MINUTES * 60 * 1000), usedAt: null };
}

/**
 * A new link may be made when the human has none, or their last one is a minute old. Sooner, a
 * sign up or a link request changes nothing, and the link already sent stays good.
 */
export function mayIssue(last: EmailLink | null, now: Date): boolean {
  return last === null || now.getTime() - last.createdAt.getTime() >= LINK_GAP_SECONDS * 1000;
}

/** The link, when it can be used now. `link` is null when no link has this secret any more. */
export function checkLink(link: EmailLink | null, now: Date): EmailLink {
  if (link === null) throw new LinkRefused("invalid");
  if (link.usedAt !== null) throw new LinkRefused("used");
  if (now >= link.expiresAt) throw new LinkRefused("expired");
  return link;
}
