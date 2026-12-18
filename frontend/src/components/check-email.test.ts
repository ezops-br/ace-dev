import assert from "node:assert/strict";
import { test } from "node:test";
import { LOG_COMMAND, checkEmailWords } from "./check-email.ts";

test("without the local edition, the view is today's: check your email, the spam folder and the wait", () => {
  assert.deepEqual(checkEmailWords(false, "1 hour", "a minute"), {
    title: "Check your email",
    before: null,
    after: null,
    waiting: "Did not get it? Look in your spam folder. You can ask for a new link in a minute.",
    again: "Sent again. Open the newest email: each new link replaces the old one.",
    ready: "Did not get it? Look in your spam folder, or",
    resend: "send it again",
    sending: "Sending...",
  });
  assert.equal(checkEmailWords(false, null, null).waiting, "Did not get it? Look in your spam folder.");
});

test("in the local edition, the view sends the person to the app's log, with the server's life and wait", () => {
  const words = checkEmailWords(true, "1 hour", "a minute");
  assert.equal(words.title, "Open the reset link from your terminal");
  assert.equal(LOG_COMMAND, "docker compose logs app");
  assert.equal(
    `${words.before} ${LOG_COMMAND} ${words.after}`,
    "If the email matches your local account, a reset link appears in the ACE app log. In the ACE folder, run: " +
      "docker compose logs app Then open the newest reset link from this request. It works for 1 hour.",
  );
  assert.equal(words.waiting, "You can request a new link in a minute.");
  // The same answer comes when no link was made, so it does not say that one was.
  assert.equal(words.again, "Run the command again. If a new reset link appears in the log, open it.");
  assert.deepEqual([words.ready, words.resend, words.sending], [null, "Request a new link", "Requesting…"]);
  // No email is sent, so no word sends the person to their inbox.
  assert.doesNotMatch(JSON.stringify(words), /spam|newest email|we sent/i);
});

test("in the local edition, a missing life or wait leaves out only its sentence", () => {
  const words = checkEmailWords(true, null, null);
  assert.equal(words.after, "Then open the newest reset link from this request.");
  assert.equal(words.waiting, null);
});
