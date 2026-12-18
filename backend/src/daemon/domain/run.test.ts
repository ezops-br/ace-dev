import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Engine } from "../../identity/domain/engine.js";
import {
  ATTACH_WAIT,
  type AceState,
  AceUnreachable,
  ComputerRemoved,
  SCREEN_LINES,
  SILENT_SECONDS,
  STOPPED_WITHOUT_MOVING,
  type Terminal,
  aceReply,
  decide,
  entryStep,
  authorizationSecret,
  hide,
  inputOn,
  keysFor,
  menuOn,
  removesTerminal,
  shownOf,
  terminalEnded,
  terminalLabel,
  terminalName,
} from "./run.js";

const working: Terminal = { ended: false, ending: null, status: "working", turn: 0, question: null };
const idle: Terminal = { ...working, status: "idle", turn: 1 };
const ended: Terminal = { ended: true, ending: "exited, exit code 1", status: null, turn: 1, question: null };
const look = (ace: AceState, terminal: Terminal, secondsSinceQuiet = 5) => ({ ace, terminal, secondsSinceQuiet });

test("the terminal of a run holds the run id in its name and its label", () => {
  assert.equal(terminalName(7), "ace-run-7");
  assert.equal(terminalLabel(7), "ace.run=7");
});

test("a run that completed or was cancelled leaves no terminal; a failed or stopped one keeps it for its owner", () => {
  assert.equal(removesTerminal("completed"), true);
  assert.equal(removesTerminal("cancelled"), true);
  assert.equal(removesTerminal("failed"), false);
  assert.equal(removesTerminal("stopped"), false);
});

test("the terminal at a run's address is removed only when it has the run's name and label and its program is over", () => {
  const finished = { name: "ace-run-7", labels: { "ace.run": "7" }, ended: true };
  assert.equal(entryStep(finished, 7), "remove");
  assert.equal(entryStep({ ...finished, labels: { "ace.run": "7", team: "x" } }, 7), "remove");
  // Not there: already done.
  assert.equal(entryStep(null, 7), "gone");
  // Its program still runs: it stays.
  assert.equal(entryStep({ ...finished, ended: false }, 7), "live");
  // Another name or label: it is not this run's, and it stays, finished or not.
  assert.equal(entryStep({ ...finished, labels: { "ace.run": "8" } }, 7), "not_this_run");
  assert.equal(entryStep({ ...finished, labels: {} }, 7), "not_this_run");
  assert.equal(entryStep({ ...finished, name: "ace-run-8" }, 7), "not_this_run");
  assert.equal(entryStep({ ...finished, name: null }, 7), "not_this_run");
  assert.equal(entryStep({ name: "my-shell", labels: {}, ended: false }, 7), "not_this_run");
});

test("ACE says the run is gone: cancelled, whatever the terminal shows", () => {
  for (const terminal of [working, idle, ended]) {
    assert.deepEqual(decide(look("gone", terminal), null), { kind: "over", why: "cancelled" });
  }
});

test("ACE says completed: over, also when the agent's turn has ended", () => {
  for (const terminal of [working, idle, ended]) {
    assert.deepEqual(decide(look("completed", terminal), STOPPED_WITHOUT_MOVING), { kind: "over", why: "completed" });
  }
});

test("ACE says stopped, a human moved the card away: over, also while the agent is working", () => {
  for (const terminal of [working, idle, ended]) {
    assert.deepEqual(decide(look("stopped", terminal), null), { kind: "over", why: "stopped" });
  }
});

test("ACE says failed, by someone else: over", () => {
  assert.deepEqual(decide(look("failed", working), null), { kind: "over", why: "failed" });
});

test("running and the terminal has ended: fail with how it ended, on the second look", () => {
  const reason = "The terminal of the agent ended (exited, exit code 1).";
  assert.equal(terminalEnded(ended.ending), reason);
  assert.equal(terminalEnded(null), "The terminal of the agent ended.");
  assert.deepEqual(decide(look("running", ended), null), { kind: "doubt", reason });
  assert.deepEqual(decide(look("running", ended), reason), { kind: "fail", reason });
});

test("running and the agent's turn has ended, idle or done: fail, on the second look", () => {
  for (const status of ["idle", "done"]) {
    const terminal = { ...idle, status };
    assert.deepEqual(decide(look("running", terminal), null), { kind: "doubt", reason: STOPPED_WITHOUT_MOVING });
    assert.deepEqual(decide(look("running", terminal), STOPPED_WITHOUT_MOVING), {
      kind: "fail",
      reason: STOPPED_WITHOUT_MOVING,
    });
  }
  assert.equal(STOPPED_WITHOUT_MOVING, "The agent stopped without moving the card.");
});

test("a doubt about one failure does not confirm another one", () => {
  assert.deepEqual(decide(look("running", ended), STOPPED_WITHOUT_MOVING).kind, "doubt");
});

test("idle before the first turn has ended is not a stop: the agent has not started yet", () => {
  assert.deepEqual(decide(look("running", { ...idle, turn: 0 }, 600), null), { kind: "wait", human: false });
});

test("working again after a turn is not a stop", () => {
  assert.deepEqual(decide(look("running", { ...working, turn: 3 }), STOPPED_WITHOUT_MOVING), {
    kind: "wait",
    human: false,
  });
});

test("running and blocked: the terminal waits for a human, for any length of time, and the run is not failed", () => {
  const blocked = { ...working, status: "blocked", question: "permission: Write hello.txt" };
  assert.deepEqual(decide(look("running", blocked, 9999), null), { kind: "wait", human: true });
  assert.deepEqual(decide(look("running", { ...blocked, question: null }, 0), null), { kind: "wait", human: true });
});

test("running, alive and no status some seconds after the start: it waits for a human, and the run is not failed", () => {
  const silent = { ...working, status: null };
  assert.equal(SILENT_SECONDS, 10);
  assert.deepEqual(decide(look("running", silent, 9), null), { kind: "wait", human: false });
  assert.deepEqual(decide(look("running", silent, 10), null), { kind: "wait", human: true });
  assert.deepEqual(decide(look("running", silent, 99999), null), { kind: "wait", human: true });
  // A silent terminal that ended is a failure, as before.
  assert.equal(decide(look("running", { ...ended, status: null }, 99), null).kind, "doubt");
});

test("otherwise keep waiting", () => {
  assert.deepEqual(decide(look("running", working, 9999), null), { kind: "wait", human: false });
  assert.deepEqual(decide(look("running", { ...working, status: "error" }), null), { kind: "wait", human: true, error: true });
});

// Claude run 23 of M0, as hc gave it at 18:38:28: alive, its own retries over, status error
// (with the provider's message, which the adapter does not read), turn 2, 194 s after its start.
const run23: Terminal = { ended: false, ending: null, status: "error", turn: 2, question: null };

test("running and the live agent reported an error (run 23): it waits for its owner, for any length of time, and the run is not failed", () => {
  const waitsOnError = { kind: "wait", human: true, error: true };
  assert.deepEqual(decide(look("running", run23, 194), null), waitsOnError);
  assert.deepEqual(decide(look("running", run23, 99999), null), waitsOnError);
  assert.deepEqual(decide(look("running", run23, 0), null), waitsOnError);
  // A doubt from the look before is not confirmed by an error.
  assert.deepEqual(decide(look("running", run23, 194), STOPPED_WITHOUT_MOVING), waitsOnError);
});

test("an error does not change what ACE says, or the two looks that confirm a real end", () => {
  assert.deepEqual(decide(look("completed", run23), null), { kind: "over", why: "completed" });
  assert.deepEqual(decide(look("gone", run23), null), { kind: "over", why: "cancelled" });
  assert.deepEqual(decide(look("stopped", run23), null), { kind: "over", why: "stopped" });
  assert.deepEqual(decide(look("failed", run23), null), { kind: "over", why: "failed" });
  // The terminal ended while its last status was error: the failure path, on the second look.
  const gone = { ...run23, ended: true, ending: "exited, exit code 1" };
  const reason = terminalEnded("exited, exit code 1");
  assert.deepEqual(decide(look("running", gone), null), { kind: "doubt", reason });
  assert.deepEqual(decide(look("running", gone), reason), { kind: "fail", reason });
  // An agent that works again (it retries by itself) is left alone.
  assert.deepEqual(decide(look("running", { ...run23, status: "working" }), null), { kind: "wait", human: false });
});

test("a 5xx, or a text that is not JSON, is not ACE's answer: try again, with the reason", () => {
  const tryAgain = (status: number, text: string, why: string) =>
    assert.throws(() => aceReply(status, text), (error) => error instanceof AceUnreachable && error.message === why);
  tryAgain(502, "<html><body>502 Bad Gateway</body></html>", "answer 502");
  tryAgain(503, "", "answer 503");
  tryAgain(500, '{"error":"boom"}', "answer 500");
  tryAgain(200, "<html>a page of a proxy</html>", "answer 200 that is not JSON");
  tryAgain(404, "Not Found", "answer 404 that is not JSON");
});

test("a 401 means ACE no longer knows the token; every other answer of ACE goes back as it is", () => {
  assert.throws(() => aceReply(401, '{"error":"A valid computer token is required."}'), ComputerRemoved);
  assert.throws(() => aceReply(401, "<html>401</html>"), ComputerRemoved);
  assert.deepEqual(aceReply(200, '{"run":null}'), { status: 200, body: { run: null } });
  assert.deepEqual(aceReply(200, ""), { status: 200, body: null });
  assert.deepEqual(aceReply(400, '{"error":"The run is not running."}'), { status: 400, body: { error: "The run is not running." } });
  assert.deepEqual(aceReply(404, '{"error":"Not found."}'), { status: 404, body: { error: "Not found." } });
});

test("a secret is hidden everywhere in a text, and an empty secret hides nothing", () => {
  assert.equal(
    hide("token ghs_abc, again ghs_abc; run tok-7 and sk-1", ["ghs_abc", "tok-7", "sk-1", ""]),
    "token [secret], again [secret]; run [secret] and [secret]",
  );
  assert.equal(hide("nothing here", []), "nothing here");
  assert.equal(hide("abc", [""]), "abc");
});

// A long value as Claude Code draws it: broken over lines, the next lines indented. hc gives a
// line the terminal itself wrapped as one line, so only such drawn breaks reach the daemon.
const TOKEN = "made-up-token-for-a-test-of-the-daemon-0123456789-wrapped-over-lines-plain-end";
const drawn = (prefix: string) => `${prefix}${TOKEN.slice(0, 30)}\n     ${TOKEN.slice(30, 60)}  \n     ${TOKEN.slice(60)}`;

test("a secret is hidden also when line breaks, with spaces around them, fall inside it", () => {
  assert.equal(hide(`  ⎿  AWS_SESSION_TOKEN=${drawn("")} done`, [TOKEN]), "  ⎿  AWS_SESSION_TOKEN=[secret] done");
  assert.equal(hide(`a\n${TOKEN}\nb`, [TOKEN]), "a\n[secret]\nb");
  // Signs of a regular expression in a secret are plain signs.
  assert.equal(hide("x a+b.c y a+bxc", ["a+b.c"]), "x [secret] y a+bxc");
});

/** A token of n signs, like an AWS session token, with signs of regular expressions in it too. */
const tokenOf = (n: number) => "made-up+/=(.*)[d]{2}?$^|\\-plain-words-0123456789-z".repeat(Math.ceil(n / 50)).slice(0, n);
/** The token as a program that draws its own lines shows it: 70 signs a line, the next lines indented. */
const wrappedOf = (token: string) => `  ⎿  AWS_SESSION_TOKEN=${token.match(/.{1,70}/gs)!.join("\n     ")} done`;

test("a long secret, of 800, 2000 or 4000 signs, is searched as plain text: nothing throws, and it is hidden on one line and over lines", () => {
  for (const n of [800, 2000, 4000]) {
    const token = tokenOf(n);
    assert.equal(token.length, n);
    assert.equal(hide("an ordinary screen\nwith two lines", [token]), "an ordinary screen\nwith two lines");
    assert.equal(hide(`x ${token} y`, [token]), "x [secret] y");
    assert.equal(hide(wrappedOf(token), [token]), "  ⎿  AWS_SESSION_TOKEN=[secret] done");
  }
});

test("the secret of an Authorization value is what follows its scheme; hiding it hides the whole value too", () => {
  const token = tokenOf(2000);
  assert.equal(authorizationSecret(`Bearer ${token}`), token);
  assert.equal(authorizationSecret("Basic bWFkZS11cA=="), "bWFkZS11cA==");
  assert.equal(authorizationSecret("no-scheme-made-up"), "no-scheme-made-up");
  const secret = authorizationSecret(`Bearer ${token}`);
  assert.equal(hide(`header Authorization: Bearer ${token}; alone ${token}`, [secret]), "header Authorization: Bearer [secret]; alone [secret]");
  assert.equal(hide(wrappedOf(token), [secret]), "  ⎿  AWS_SESSION_TOKEN=[secret] done");
});

test("breaks with tabs and a carriage return are breaks too, and a secret found twice is hidden twice", () => {
  assert.equal(hide("a abc\t\r\n\t def b; abcdef", ["abcdef"]), "a [secret] b; [secret]");
});

test("a secret set with a space or a tab at an end is still found, on one line and wrapped; one of blanks only hides nothing", () => {
  assert.equal(hide("ACE_TOKEN=tok \n", ["tok "]), "ACE_TOKEN=[secret] \n");
  assert.equal(hide("a tok-1 b", ["\ttok-1\t"]), "a [secret] b");
  assert.equal(hide("x abc\n   def y", ["abcdef "]), "x [secret] y");
  assert.equal(hide("x abc  \n\tdef y", [" abcdef\t"]), "x [secret] y");
  assert.equal(hide("a b\tc", [" ", "\t", " \t "]), "a b\tc");
});

test("a secret with a space at its end is hidden in what a waiting terminal asks", () => {
  assert.deepEqual(shownOf({ question: null }, "asks tok-1 \n \u276f 1. Yes\n   2. No", ["tok-1 "], "claude"), {
    text: "asks [secret]\n \u276f 1. Yes\n   2. No",
    choices: ["1. Yes", "2. No"],
  });
  assert.deepEqual(shownOf({ question: "permission: tok-1 now" }, "", [" tok-1"], "claude"), { text: "permission: [secret] now", choices: [] });
});

test("a near match costs little: 100,000 signs against a secret that differs only at its end", () => {
  const started = performance.now();
  assert.equal(hide("A".repeat(100_000), [`${"A".repeat(1000)}B`]), "A".repeat(100_000));
  assert.ok(performance.now() - started < 250);
});

test("a secret at the top edge of the lines kept is hidden in the whole screen first: no part of it is left", () => {
  // The question of a menu, longer than SCREEN_LINES lines: the secret starts on the line just above
  // the last SCREEN_LINES lines and ends inside them.
  const above = Array.from({ length: 5 }, (_, i) => `old ${i}`);
  const below = Array.from({ length: SCREEN_LINES - 4 }, (_, i) => `new ${i}`);
  const screen = [...above, drawn("  ⎿  AWS_SESSION_TOKEN="), ...below, " \u276f 1. Yes", "   2. No"].join("\n");
  const shown = shownOf({ question: null }, screen, [TOKEN], "claude").text;
  assert.equal(shown.split("\n").length, SCREEN_LINES);
  assert.ok(shown.includes("[secret]") && shown.endsWith("   2. No"));
  for (const part of [TOKEN.slice(0, 30), TOKEN.slice(30, 60), TOKEN.slice(60)]) assert.equal(shown.includes(part), false);
});

// The screens below are copied from real terminals (hc read), cut to their end.
const TRUST = [
  " Accessing workspace:",
  "",
  " /tmp/new-folder",
  "",
  " Security guide",
  "",
  " \u276f No, exit",
  "   Yes, I trust this folder",
  "",
  " Enter to confirm \u00b7 Esc to cancel",
].join("\n");
const PERMISSION = [
  "\u276f Run the shell command: touch second.txt",
  "",
  " touch second.txt",
  " Do you want to proceed?",
  " \u276f 1. Yes",
  "   2. Yes, and always allow access to /tmp/x from this project",
  "   3. Yes, and switch to auto mode",
  "   4. No",
  "",
  " Esc to cancel \u00b7 Tab to amend",
].join("\n");
const PROMPT = ["\u23fa Hello.", "", "\u2500\u2500\u2500\u2500", "\u276f ", "\u2500\u2500\u2500\u2500", "  ? for shortcuts"].join("\n");

test("the menu on a screen: the lines around the marked one that start in the same column", () => {
  assert.deepEqual(menuOn(TRUST, "claude"), { choices: ["No, exit", "Yes, I trust this folder"], selected: 0 });
  assert.deepEqual(menuOn(PERMISSION, "claude"), {
    choices: ["1. Yes", "2. Yes, and always allow access to /tmp/x from this project", "3. Yes, and switch to auto mode", "4. No"],
    selected: 0,
  });
  // The mark can be on any line, and a line further right belongs to the choice above it.
  const described = ["   1. Red", "      The warm one.", " \u276f 2. Blue", "      The cold one.", "   3. Other", "", " Enter to select"].join("\n");
  assert.deepEqual(menuOn(described, "claude"), { choices: ["1. Red", "2. Blue", "3. Other"], selected: 1 });
});

test("no menu: an empty prompt, a prompt with one line of text, a screen with no mark", () => {
  assert.equal(menuOn(PROMPT, "claude"), null);
  assert.equal(menuOn("\u276f Say hello and stop.\n\n\u23fa Hello.", "claude"), null);
  assert.equal(menuOn("Press enter to continue", "claude"), null);
  assert.equal(menuOn("", "claude"), null);
});

test("what a waiting terminal asks: its own word when it gave one, else the question block of its menu, else the attach text; with the choices", () => {
  assert.deepEqual(shownOf({ question: "permission: approve Bash: touch second.txt" }, PERMISSION, [], "claude"), {
    text: "permission: approve Bash: touch second.txt",
    choices: menuOn(PERMISSION, "claude")!.choices,
  });
  const silent = shownOf({ question: null }, TRUST, [], "claude");
  // Claude Code's trust screen: the card starts at its "Accessing workspace:" header, so the owner
  // sees the folder to trust. It ends at the last choice.
  assert.equal(silent.text, " Accessing workspace:\n /tmp/new-folder\n Security guide\n \u276f No, exit\n   Yes, I trust this folder");
  assert.deepEqual(silent.choices, ["No, exit", "Yes, I trust this folder"]);
  // The question of a menu goes onto the card up to its last SCREEN_LINES lines.
  const long = Array.from({ length: 500 }, (_, i) => `line ${i}`).join("\n");
  assert.equal(shownOf({ question: "" }, `${long}\n \u276f 1. Yes\n   2. No`, [], "claude").text.split("\n").length, SCREEN_LINES);
  // With no menu and no words from the terminal, nothing of the screen goes onto the card.
  for (const screen of [long, ""]) assert.deepEqual(shownOf({ question: null }, screen, [], "claude"), ATTACH_WAIT);
  assert.deepEqual(shownOf({ question: "answer: what next?" }, long, [], "claude"), { text: "answer: what next?", choices: [] });
});

test("a chosen choice is the arrow keys from the marked line to it, then enter", () => {
  const menu = menuOn(PERMISSION, "claude")!;
  assert.deepEqual(keysFor({ choice: 0 }, menu), ["enter"]);
  assert.deepEqual(keysFor({ choice: 3 }, menu), ["down", "down", "down", "enter"]);
  assert.deepEqual(keysFor({ choice: 1 }, menuOn(TRUST, "claude")), ["down", "enter"]);
  assert.deepEqual(keysFor({ choice: 0 }, { choices: ["a", "b", "c"], selected: 2 }), ["up", "up", "enter"]);
  // A choice that is not on the screen can not be given.
  assert.equal(keysFor({ choice: 4 }, menu), null);
  assert.equal(keysFor({ choice: 0 }, "text"), null);
  assert.equal(keysFor({ choice: 0 }, null), null);
});

test("a typed text is one key for each sign, then enter where a text is asked; where nothing is taken, no key", () => {
  assert.deepEqual(keysFor({ text: "Go on, 2." }, "text"), ["shift+g", "o", "space", "o", "n", ",", "space", "2", ".", "enter"]);
  assert.deepEqual(keysFor({ text: "a-b/c;d" }, "text"), ["a", "-", "b", "/", "c", ";", "d", "enter"]);
  assert.equal(keysFor({ text: "ok" }, null), null);
});

test("on a menu a typed text is its keys alone: enter would take the marked choice, whatever was typed", () => {
  assert.deepEqual(keysFor({ text: "4" }, menuOn(PERMISSION, "claude")), ["4"]);
  assert.deepEqual(keysFor({ text: "no" }, menuOn(PERMISSION, "claude")), ["n", "o"]);
});

test("a text with a sign that has no key can not be typed, and nothing is typed in part", () => {
  for (const text of ["", "why?", "a_b", "caf\u00e9", "a\nb"]) assert.equal(keysFor({ text }, "text"), null, text);
});

// Screens recorded in M0 (hc read), with the run folder, the card and run numbers, the computer
// name and the plan line replaced by neutral values. The line layout is the recorded one.
const recorded = (file: string) =>
  readFileSync(new URL(`../../../test/fixtures/screens/${file}`, import.meta.url), "utf8").replace(/\n$/, "");
/** Codex 0.174.0 asks to approve an ACE tool (runs 1–13): hc said only "blocked", kind "permission". */
const CODEX = recorded("codex-approval.txt");
/** The next approval, of a tool with an argument: Codex puts a lone empty line before and after it. */
const CODEX_NEXT = recorded("codex-approval-next.txt");
const CODEX_CHOICES = [
  "1. Allow                   Run the tool and continue",
  "2. Allow for this session  Run the tool and remember this choice for this session",
  "3. Always allow            Run the tool and remember this choice for future tool calls",
  "4. Cancel                  Cancel this tool call",
];
/** The menu as the card shows it: it ends at the last choice. */
const CODEX_MENU = [`  › ${CODEX_CHOICES[0]}`, ...CODEX_CHOICES.slice(1).map((choice) => `    ${choice}`)];
/** The same screen with the mark one line down, as after a down key. */
const CODEX_AT_2 = CODEX.replace("  › 1. Allow", "    1. Allow").replace("    2. Allow for", "  › 2. Allow for");
/** The same screen before the menu: Codex's › before the first message, which goes on over a second line. */
const CODEX_HISTORY = CODEX.slice(0, CODEX.indexOf("\n  Field 1/1"));
/** Claude Code 2.1.339 asks with its question tool (run 15): hc said "question" and the words. */
const CLAUDE = recorded("claude-question.txt");
const CLAUDE_CHOICES = ["1. alpha", "2. beta", "3. Type something else"];
/** An unnumbered list at the end of the screen, marked on "Yes": enter would say yes. */
const UNNUMBERED = "› Yes, continue\n  No, quit\n\n  Press enter to continue";
const CLAUDE_MENU = " Do you want to proceed?\n ❯ 1. Yes\n   2. No";

test("a Codex menu (›) is read: its numbered choices, and the marked one", () => {
  assert.deepEqual(menuOn(CODEX, "codex"), { choices: CODEX_CHOICES, selected: 0 });
  assert.deepEqual(menuOn(CODEX_AT_2, "codex"), { choices: CODEX_CHOICES, selected: 1 });
  // The › before the first message, higher on the screen, is not the menu.
  assert.ok(CODEX.startsWith(`${CODEX_HISTORY}\n`) && CODEX_HISTORY.includes("\n› Your card is 7 in ACE."));
});

test("a Codex screen with no menu read for sure gets no choice and no key, not even a typed text: the card says to attach", () => {
  for (const screen of [
    "›",
    "› ",
    "› Fix the bug in the parser.",
    CODEX_HISTORY,
    "› Yes\n  No",
    "› 1. Yes\n  3. No",
    "  1. Yes\n› 2. No\n  Other",
    "› 2. Yes\n  3. No",
    UNNUMBERED,
    CLAUDE_MENU,
  ]) {
    assert.equal(menuOn(screen, "codex"), null, screen);
    assert.deepEqual(shownOf({ question: null }, screen, [], "codex"), ATTACH_WAIT, screen);
    for (const answer of [{ text: "no" }, { text: "2" }, { choice: 0 }]) assert.equal(keysFor(answer, null), null, screen);
  }
  // With Claude Code's own mark, the same list is a menu: a typed text gets no enter there.
  assert.deepEqual(keysFor({ text: "no" }, menuOn(UNNUMBERED.replace("›", " ❯").replace("  No", "   No"), "claude")), ["n", "o"]);
});

test("a run reads only its own engine's mark: a › line below a Claude Code menu leaves that menu, and a ❯ menu on a Codex screen is no menu", () => {
  for (const below of ["› Fix the bug in the parser.", "› 1. Yes\n  2. No"]) {
    assert.deepEqual(menuOn(`${CLAUDE}\n${below}`, "claude"), { choices: CLAUDE_CHOICES, selected: 0 }, below);
  }
  assert.equal(menuOn(CLAUDE_MENU, "codex"), null);
  assert.deepEqual(menuOn(`${CODEX}\n❯ 1. Yes\n  2. No`, "codex"), { choices: CODEX_CHOICES, selected: 0 });
});

test("Codex asks with a kind only: the card shows the question block of its menu (the tool, its arguments, the choices), not the bare kind and not the screen above", () => {
  assert.deepEqual(shownOf({ question: null }, CODEX, [], "codex"), {
    text: ["  Field 1/1", '  Allow the ace MCP server to run tool "kanban_list_projects"?', ...CODEX_MENU].join("\n"),
    choices: CODEX_CHOICES,
  });
  assert.equal(
    shownOf({ question: null }, CODEX_NEXT, [], "codex").text,
    ["  Field 1/1", '  Allow the ace MCP server to run tool "kanban_read_card"?', "  id: 7", ...CODEX_MENU].join("\n"),
  );
});

test("a menu screen shows only its question block, with secrets hidden: output above or below it (a .env line, a proxy password) stays off the card, and a question that can not be told gets the attach text", () => {
  const secret = "made-up-run-token-for-a-codex-screen";
  const output = "• Ran cat .env\n  └ DB_PASSWORD=made-up-db-password\n    HTTPS_PROXY=http://user:pass@proxy.example:8080\n";
  const QUESTION = '  Allow the ace MCP server to run tool "kanban_list_projects"?';
  const BARE = " \u276f 1. Yes\n   2. No";
  const TRUST_MENU = " \u276f No, exit\n   Yes, I trust this folder";
  const cases: [string, string, Engine, string | null][] = [
    // Codex: the block starts at its "Field 1/1" header, and keeps the argument below the empty line.
    [
      "one empty line above the header",
      CODEX_NEXT.replace("  Field 1/1", `${output}\n  Field 1/1`).replace("  id: 7", `  body: ${secret}`),
      "codex",
      ["  Field 1/1", '  Allow the ace MCP server to run tool "kanban_read_card"?', "  body: [secret]", ...CODEX_MENU].join("\n"),
    ],
    // Output after the menu: the block ends at the last choice.
    ["below the menu", `${CODEX}\n${output}`, "codex", ["  Field 1/1", QUESTION, ...CODEX_MENU].join("\n")],
    // No header, or an earlier header with output below it: the question can not be told.
    ["a menu with no header", CODEX.replace("  Field 1/1", output), "codex", null],
    ["an earlier header above a menu with no header", CODEX.replace(QUESTION, `${QUESTION}\n${output}${QUESTION}`), "codex", null],
    ["an earlier header, then output as if it were arguments", CODEX.replace(QUESTION, `${QUESTION}\n\n${output}`), "codex", null],
    // Claude Code with no words from hc: below the nearest empty line, to the last choice.
    ["Claude Code", `${output}\n${CLAUDE_MENU}\n${output}`, "claude", CLAUDE_MENU],
    // Any other Claude Code menu shows its own block alone: text one empty line above it stays off.
    ["a Claude Code menu with a note one empty line above", `Earlier note from the agent.\n\n${BARE}`, "claude", BARE],
    [".env output, an empty line, then a Claude Code menu", `${output}\n${BARE}`, "claude", BARE],
    [".env output, an empty line, then trust choices with no header", `${output}\n${TRUST_MENU}`, "claude", TRUST_MENU],
    // A trust header above other output is not the trust screen's.
    ["a trust header above .env output", ` Accessing workspace:\n\n${output}\n${TRUST_MENU}`, "claude", TRUST_MENU],
  ];
  for (const [name, screen, engine, text] of cases) {
    const shown = shownOf({ question: null }, screen, [secret], engine);
    if (text === null) {
      assert.deepEqual(shown, ATTACH_WAIT, name);
      assert.equal(menuOn(screen, engine), null, name);
      continue;
    }
    assert.equal(shown.text, text, name);
    for (const leak of ["cat .env", "made-up-db-password", "user:pass", secret]) assert.ok(!shown.text.includes(leak), `${name}: ${leak}`);
    assert.equal(shown.choices.length, engine === "codex" ? 4 : 2, name);
  }
});

test("on a Codex menu, a choice is the arrows from the marked line, then enter; a typed digit is the digit alone", () => {
  assert.deepEqual(keysFor({ choice: 0 }, menuOn(CODEX, "codex")), ["enter"]);
  assert.deepEqual(keysFor({ choice: 1 }, menuOn(CODEX, "codex")), ["down", "enter"]);
  assert.deepEqual(keysFor({ choice: 3 }, menuOn(CODEX, "codex")), ["down", "down", "down", "enter"]);
  assert.deepEqual(keysFor({ choice: 0 }, menuOn(CODEX_AT_2, "codex")), ["up", "enter"]);
  assert.deepEqual(keysFor({ text: "2" }, menuOn(CODEX, "codex")), ["2"]);
});

test("a recorded Claude Code question is read as before: its words on the card, the numbered choices, the keys", () => {
  assert.deepEqual(menuOn(CLAUDE, "claude"), { choices: CLAUDE_CHOICES, selected: 0 });
  const question = "question: answer: Which word? (alpha · beta)";
  assert.deepEqual(shownOf({ question }, CLAUDE, [], "claude"), { text: question, choices: CLAUDE_CHOICES });
  // With no words from hc, the question block: it starts below the empty line above "Which word?",
  // so the title "Ask · Word" above that line is left out.
  assert.ok(shownOf({ question: null }, CLAUDE, [], "claude").text.startsWith("  Which word?\n  \u276f 1. alpha\n"));
  assert.deepEqual(keysFor({ choice: 1 }, menuOn(CLAUDE, "claude")), ["down", "enter"]);
  assert.deepEqual(keysFor({ text: "2" }, menuOn(CLAUDE, "claude")), ["2"]);
});

test("Claude Code's own first message is no menu: on the recorded screen cut before the question, the card says to attach and no key is typed, unless the terminal asked in words: then a typed text is sent once", () => {
  // Claude Code puts its ❯ at the left edge before the owner's message (and on its input line), and
  // the lines of a long message below it in one column. The ❯ of a menu is indented.
  const history = CLAUDE.slice(0, CLAUDE.indexOf("\n\u2500"));
  assert.ok(history.includes("\n\u276f Your card is 42 in ACE.") && !history.includes("alpha"));
  assert.equal(menuOn(history, "claude"), null);
  // No words from the terminal: a ❯ alone does not tell that a text is asked. Nothing of the screen
  // (the run folder, the message) goes onto the card, and no answer is typed.
  const silent = { question: null };
  assert.deepEqual(shownOf(silent, history, [], "claude"), ATTACH_WAIT);
  assert.equal(inputOn(silent, history, "claude"), null);
  for (const answer of [{ choice: 0 }, { choice: 1 }, { text: "ok" }]) assert.equal(keysFor(answer, inputOn(silent, history, "claude")), null);
  // The terminal asked in words: the card shows them, a stale choice gives no key, a text one enter.
  const asked = { question: "answer: what next?" };
  assert.deepEqual(shownOf(asked, history, [], "claude"), { text: "answer: what next?", choices: [] });
  for (const choice of [0, 1, 2]) assert.equal(keysFor({ choice }, inputOn(asked, history, "claude")), null);
  assert.deepEqual(keysFor({ text: "ok" }, inputOn(asked, history, "claude")), ["o", "k", "enter"]);
  // The full screen still has its menu below that message.
  assert.deepEqual(menuOn(CLAUDE, "claude"), { choices: CLAUDE_CHOICES, selected: 0 });
});
