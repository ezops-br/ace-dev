import assert from "node:assert/strict";
import { test } from "node:test";
import { type CheckAnswer, claudeStatus, codexStatus, mayStart, notReady, reportAt } from "./engine.js";

const exited = (code: number | null, stdout: string, stderr = ""): CheckAnswer => ({ kind: "exited", code, stdout, stderr });

// The shapes of the installed CLIs, with made-up values (Claude Code 2.1.337, Codex 0.174.0).
const CLAUDE_IN = JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", email: "made-up@example.com" });
const CLAUDE_OUT = JSON.stringify({ loggedIn: false, authMethod: "none", apiProvider: "firstParty" });

test("Claude Code: signed in is ready, signed out needs a sign-in, no program is missing", () => {
  assert.equal(claudeStatus(exited(0, CLAUDE_IN)), "ready");
  assert.equal(claudeStatus(exited(1, CLAUDE_OUT)), "signed_out");
  assert.equal(claudeStatus({ kind: "missing" }), "missing");
});

test("Claude Code: no answer in time, a crash, or an answer of another shape is never ready", () => {
  assert.equal(claudeStatus({ kind: "no_answer" }), "unknown");
  assert.equal(claudeStatus(exited(1, CLAUDE_IN)), "unknown");
  assert.equal(claudeStatus(exited(null, "")), "unknown");
  assert.equal(claudeStatus(exited(0, "Logged in")), "unknown");
  assert.equal(claudeStatus(exited(0, JSON.stringify({ loggedIn: "yes" }))), "unknown");
  assert.equal(claudeStatus(exited(0, "null")), "unknown");
});

test("Codex: signed in is ready, signed out needs a sign-in, no program is missing", () => {
  assert.equal(codexStatus(exited(0, "", "Logged in using ChatGPT\n")), "ready");
  assert.equal(codexStatus(exited(0, "Logged in using an API key - sk-made-up\n")), "ready");
  assert.equal(codexStatus(exited(1, "", "Not logged in\n")), "signed_out");
  assert.equal(codexStatus({ kind: "missing" }), "missing");
});

test("Codex: no answer in time, a failed exit, or other words is never ready", () => {
  assert.equal(codexStatus({ kind: "no_answer" }), "unknown");
  assert.equal(codexStatus(exited(1, "", "Logged in using ChatGPT")), "unknown");
  assert.equal(codexStatus(exited(0, "", "error: unexpected argument")), "unknown");
  assert.equal(codexStatus(exited(null, "", "")), "unknown");
});

test("a report says the age of its check in whole seconds, never less than 0", () => {
  const statuses = { claude: "ready", codex: "missing" } as const;
  assert.deepEqual(reportAt(statuses, 1000, 15_999), { statuses, checkedSecondsAgo: 14 });
  assert.deepEqual(reportAt(statuses, 1000, 500), { statuses, checkedSecondsAgo: 0 });
});

test("a taken run starts only with its own engine, and only when the check sent with the take says it is ready", () => {
  const report = { statuses: { claude: "ready", codex: "signed_out" }, checkedSecondsAgo: 2 } as const;
  assert.equal(mayStart("claude", report), true);
  assert.equal(mayStart("codex", report), false);
  // An engine this daemon does not know: never Claude Code in its place.
  assert.equal(mayStart(null, report), false);
  assert.equal(notReady("codex"), "Codex is not ready on this computer.");
  assert.equal(notReady("claude"), "Claude Code is not ready on this computer.");
  assert.match(notReady(null), /Update the daemon/);
});
