// The words of the view after a request for a password link. In the local edition the server
// writes the link to its log, not to an email, so the view says where to find it.

/** The command that shows the app's log, run in the ACE folder. */
export const LOG_COMMAND = "docker compose logs app";

/**
 * The words for the mode. `life` and `wait` are the server's numbers in words, or null. With
 * `localEdition` they are the same for any email, so the page never tells whether an account has it.
 * `before` and `after` go around the command; null when the link goes by email. `ready` is the
 * text before the button that asks again; null: the button alone.
 */
export function checkEmailWords(localEdition: boolean, life: string | null, wait: string | null) {
  if (localEdition) {
    return {
      title: "Open the reset link from your terminal",
      before: "If the email matches your local account, a reset link appears in the ACE app log. In the ACE folder, run:",
      after: `Then open the newest reset link from this request.${life ? ` It works for ${life}.` : ""}`,
      waiting: wait && `You can request a new link in ${wait}.`,
      // The same answer comes when no link was made, so it does not say that one was.
      again: "Run the command again. If a new reset link appears in the log, open it.",
      ready: null,
      resend: "Request a new link",
      sending: "Requesting…",
    };
  }
  return {
    title: "Check your email",
    before: null,
    after: null,
    // With no wait from the server the page can not know when a new send works, so it offers none.
    waiting: `Did not get it? Look in your spam folder.${wait ? ` You can ask for a new link in ${wait}.` : ""}`,
    again: "Sent again. Open the newest email: each new link replaces the old one.",
    ready: "Did not get it? Look in your spam folder, or",
    resend: "send it again",
    sending: "Sending...",
  };
}
