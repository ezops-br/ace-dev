import type { Log } from "../../log/domain/line.js";

/** One email, ready to go. */
export type OutgoingEmail = { to: string; subject: string; html: string; text: string };

/**
 * Writes each email to the server's log: the person who runs ACE on this computer takes the link
 * from there. This is the one line that holds an email address and a secret, on purpose (step 23):
 * a server on HTTPS never uses this transport (domain/settings.ts), because a link in a shared log
 * would open the account.
 */
export function logTransport(log: Log) {
  return {
    async send({ to, subject, text }: OutgoingEmail): Promise<void> {
      log.info("Email written to the log: this server sends no email", { to, subject, text });
    },
  };
}
