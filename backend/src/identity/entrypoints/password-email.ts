import { LINK_MINUTES } from "../domain/email-link.js";

// The one email of step 23: the link to choose a password, for a new account and a forgotten
// password alike. The recipient address is the only input from the person.

/** "1 hour", "2 hours", "30 minutes". */
export function lifeInWords(minutes: number): string {
  if (minutes % 60 !== 0) return `${minutes} minutes`;
  const hours = minutes / 60;
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * The email for `to`, with the link `<webUrl>/set-password#secret=…&email=…`. Both after "#", so a
 * browser never sends them to a server; the page shows the email, and only the secret decides.
 */
export function passwordEmail(webUrl: string, to: string, secret: string) {
  const link = `${webUrl}/set-password#${new URLSearchParams({ secret, email: to })}`;
  const note = `The link works once, for ${lifeInWords(LINK_MINUTES)}. If you did not ask for it, ignore this email: nothing changes.`;
  const subject = "Choose your ACE password";
  const text = [
    "Choose your password",
    "",
    "Use this link to choose the password of your ACE account:",
    link,
    "",
    note,
    "",
  ].join("\n");
  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${subject}</title></head>
<body style="margin:0;background:#ffffff;color:#0f1729;font-family:Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;max-width:480px;margin:0 auto;">
<tr><td style="padding:32px 24px;text-align:left;">
<h1 style="margin:0;font-size:22px;line-height:28px;font-weight:600;">Choose your password</h1>
<p style="margin:12px 0 0;font-size:15px;line-height:24px;">Use this link to choose the password of your ACE account.</p>
<p style="margin:24px 0 0;"><a href="${escape(link)}" style="display:inline-block;background:#0f766e;color:#ffffff;font-size:15px;font-weight:500;line-height:20px;padding:10px 20px;border-radius:10px;text-decoration:none;">Choose my password</a></p>
<p style="margin:24px 0 0;font-size:14px;line-height:21px;color:#5d6f76;">${escape(note)}</p>
</td></tr>
</table>
</body>
</html>
`;
  return { to, subject, html, text };
}
