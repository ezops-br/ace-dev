// One run on the dev's computer: its terminal, and the rule that says when it is over.

import type { Engine } from "../../identity/domain/engine.js";

/** The name of the terminal of a run. The dev watches it with `hc attach <name>`. */
export function terminalName(runId: number): string {
  return `ace-run-${runId}`;
}

/** The label that marks the terminal of a run. */
export function terminalLabel(runId: number): string {
  return `ace.run=${runId}`;
}

/** One terminal, as hc gives it by its address: its name, its labels, and whether its program is over. */
export type Entry = { name: string | null; labels: Record<string, string>; ended: boolean };

/**
 * What to do with the terminal of a run once the run is over, found by the address its start gave:
 * hc never gives that address to another terminal, so a terminal of the same name started by
 * another daemon is never found here. It is removed only when it still has this run's name and
 * label and its program is over. A terminal that is not there is already done.
 */
export function entryStep(entry: Entry | null, runId: number): "remove" | "gone" | "not_this_run" | "live" {
  if (entry === null) return "gone";
  const [key, value] = terminalLabel(runId).split("=");
  if (entry.name !== terminalName(runId) || entry.labels[key!] !== value) return "not_this_run";
  return entry.ended ? "remove" : "live";
}

/** What ACE says about a run. "gone" is a run ACE no longer has: it was cancelled. */
export type AceState = "running" | "completed" | "stopped" | "failed" | "gone";

/** What the terminal of a run shows. */
export type Terminal = {
  /** Its program is over, or the terminal is not there. */
  ended: boolean;
  /** How it ended, for example "exit code 1". Null while it runs. */
  ending: string | null;
  /** The agent's own word: working, blocked, idle, done, error. Null when it never said one. */
  status: string | null;
  /** How many times the agent stopped working. */
  turn: number;
  /**
   * What the agent asks a human, when it is blocked and said it in words. Null when it gave only a
   * kind of question (Codex says "permission" and no more): then the screen shows what it asks.
   */
  question: string | null;
};

/** `secondsSinceQuiet`: the time since the terminal started, or since the last answer was typed into it. */
export type Look = { ace: AceState; terminal: Terminal; secondsSinceQuiet: number };

/** How ACE ended a run. */
export type RunEnd = "cancelled" | "completed" | "stopped" | "failed";

/**
 * A run that completed, or that was cancelled, leaves no terminal behind. A run that failed, or
 * that a human stopped, keeps its finished terminal: its owner reads the last screen there, and the
 * screen is never copied to a log.
 */
export function removesTerminal(end: RunEnd): boolean {
  return end === "completed" || end === "cancelled";
}

export type Decision =
  /**
   * The run goes on. `human`: the terminal waits for a human, so ACE must show what it asks.
   * `error`: it waits because the agent reported an error. ACE then shows ERROR_WAIT only, and no
   * answer is typed: the screen and the agent's message are not read, so no raw error reaches a
   * card and no key takes a choice the owner did not see.
   */
  | { kind: "wait"; human: boolean; error?: true }
  /** The run is over in ACE. Only the terminal is left to stop. */
  | { kind: "over"; why: RunEnd }
  /** The run looks failed. Look once more before it is reported. */
  | { kind: "doubt"; reason: string }
  /** The run failed. Report the reason to ACE. */
  | { kind: "fail"; reason: string };

/**
 * A live terminal that gave no status this long after it started, or after an answer was typed,
 * sits on a dialog that reports nothing (for example "Do you trust this folder?").
 */
export const SILENT_SECONDS = 10;

export const STOPPED_WITHOUT_MOVING = "The agent stopped without moving the card.";

export function terminalEnded(ending: string | null): string {
  return `The terminal of the agent ended${ending ? ` (${ending})` : ""}.`;
}

/** Why the run failed, as seen in one look. Null when it did not fail. */
function failure({ terminal }: Look): string | null {
  if (terminal.ended) return terminalEnded(terminal.ending);
  const turnEnded = (terminal.status === "idle" || terminal.status === "done") && terminal.turn >= 1;
  if (turnEnded) return STOPPED_WITHOUT_MOVING;
  return null;
}

/**
 * What to do with a run after one look. ACE is asked first: what it says wins over the terminal.
 * A failure is reported only when two looks in a row see the same one (`doubt` is the reason of
 * the look before), so a run that completed a moment ago is not failed. A terminal that waits for
 * a human, blocked or silent, never fails the run: its owner answers on the card. So does a live
 * agent that reported an error (it gave up after its own retries): its owner goes on in its
 * terminal, or unassigns it.
 */
export function decide(look: Look, doubt: string | null): Decision {
  if (look.ace === "gone") return { kind: "over", why: "cancelled" };
  if (look.ace !== "running") return { kind: "over", why: look.ace };
  const reason = failure(look);
  if (reason !== null) return reason === doubt ? { kind: "fail", reason } : { kind: "doubt", reason };
  const { status } = look.terminal;
  if (status === "error") return { kind: "wait", human: true, error: true };
  return { kind: "wait", human: status === "blocked" || (status === null && look.secondsSinceQuiet >= SILENT_SECONDS) };
}

/**
 * ACE does not know the token of this computer (401): a human removed the computer in the web.
 * The daemon can do nothing more: it stops the terminal of its run and ends.
 */
export class ComputerRemoved extends Error {}

/**
 * ACE can not be reached: no answer came in time, or the answer is not ACE's own. The daemon does
 * not end: it asks again at its poll pace, and its run goes on. The message says why.
 */
export class AceUnreachable extends Error {}

/**
 * What a reply to the daemon means. ACE answers every daemon route with a status under 500 and
 * JSON (or nothing). A 5xx, or a text that is not JSON (the error page of a proxy in front of a
 * server that is down), is not ACE's answer: try again (AceUnreachable). A 401 is ACE's: it no
 * longer knows the token (ComputerRemoved). Every other reply goes back as it is.
 */
export function aceReply(status: number, text: string): { status: number; body: unknown } {
  if (status === 401) throw new ComputerRemoved();
  if (status >= 500) throw new AceUnreachable(`answer ${status}`);
  if (text === "") return { status, body: null };
  try {
    return { status, body: JSON.parse(text) };
  } catch {
    throw new AceUnreachable(`answer ${status} that is not JSON`);
  }
}

/** How many lines of the question of a menu go onto the card, at most. */
export const SCREEN_LINES = 20;

/** A line that holds a letter or a digit: not an empty line, not a drawn line. */
const WORDS = /[\p{L}\p{N}]/u;

/** The last lines of the screen that hold a letter or a digit (not empty lines, not drawn lines), without spaces at the end. */
function endOfScreen(screen: string): string {
  return screen
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => WORDS.test(line))
    .slice(-SCREEN_LINES)
    .join("\n");
}

/**
 * The text with every line break taken out, with the spaces and tabs around it (and a \r before
 * it), and where each sign that is left came from in the text. A program that draws its own lines
 * puts such a break inside a long value. One pass over the text, with no regular expression: the
 * cost grows with the length of the text only.
 */
function withoutBreaks(text: string): { flat: string; from: Uint32Array } {
  const dropped = new Uint8Array(text.length);
  for (let k = text.indexOf("\n"); k !== -1; k = text.indexOf("\n", k + 1)) {
    dropped[k] = 1;
    for (let i = k - 1; i >= 0 && !dropped[i] && (text[i] === " " || text[i] === "\t" || text[i] === "\r"); i--) dropped[i] = 1;
    for (let i = k + 1; i < text.length && (text[i] === " " || text[i] === "\t"); i++) dropped[i] = 1;
  }
  const from = new Uint32Array(text.length);
  let flat = "";
  let length = 0;
  for (let i = 0; i < text.length; ) {
    if (dropped[i]) {
      i++;
      continue;
    }
    const start = i;
    while (i < text.length && !dropped[i]) from[length++] = i++;
    flat += text.slice(start, i);
  }
  return { flat, from };
}

/** The text with each place of one secret replaced by `[secret]`, found by plain search in the text without its breaks. */
function hideOne(text: string, secret: string): string {
  const { flat, from } = withoutBreaks(text);
  let clean = "";
  let done = 0;
  for (let at = flat.indexOf(secret); at !== -1; at = flat.indexOf(secret, at + secret.length)) {
    clean += `${text.slice(done, from[at])}[secret]`;
    done = from[at + secret.length - 1]! + 1;
  }
  return clean + text.slice(done);
}

/** The secret with the spaces and tabs at its two ends taken off, as a value pasted with a space after it. */
function trimBlanks(secret: string): string {
  const blank = (sign: string | undefined) => sign === " " || sign === "\t";
  let start = 0;
  let end = secret.length;
  while (start < end && blank(secret[start])) start++;
  while (end > start && blank(secret[end - 1])) end--;
  return secret.slice(start, end);
}

/**
 * The text with each secret replaced by `[secret]`, the mark the server uses too. Every text the
 * daemon sends to ACE can reach a card, and a screen can show a token. hc gives a line the
 * terminal wrapped as one line, but a program that draws its own lines (Claude Code) breaks a long
 * value over several, with spaces at the start: the secret is found there too. A secret is only
 * ever searched for as plain text, never made into a pattern, so it can be in no error. Each
 * secret is searched for with the spaces and tabs at its ends taken off (the copy without breaks
 * has none before a line break), and one that is empty then is skipped.
 */
export function hide(text: string, secrets: string[]): string {
  return secrets.map(trimBlanks).filter((secret) => secret !== "").reduce(hideOne, text);
}

/**
 * The secret in the value of an Authorization header: what follows its scheme ("Bearer abc" gives
 * "abc"). Hiding it hides the whole value too, and also the token where a screen shows it alone.
 */
export function authorizationSecret(value: string): string {
  return value.slice(value.indexOf(" ") + 1);
}

// A terminal that waits for a human. Nothing here knows the program in it beyond the run's engine:
// only its status, as hc reports it, and the text on its screen.

/** A list on the screen with a mark on one line: the choices, top to bottom, and the marked one. */
export type Menu = { choices: string[]; selected: number };

/**
 * A line that starts with the mark the engine puts before the chosen line of a list: ❯ (U+276F)
 * for Claude Code, › (U+203A) for Codex. A run reads only its own engine's mark: the other one is
 * text on its screen, and a line with it must not hide the real menu or stand in for it. Claude
 * Code's mark is indented on a menu: at the left edge it is Claude Code's own, before the owner's
 * message (whose wrapped lines sit below it in one column) and on its input line.
 */
const MARKED: Record<Engine, RegExp> = { claude: /^\s+\u276f \S/, codex: /^\s*\u203a \S/ };

/** The last line of the screen that starts with the engine's mark. -1 when there is none. */
function markedLine(lines: string[], engine: Engine): number {
  return lines.findLastIndex((line) => MARKED[engine].test(line));
}

/** A menu read on the screen, with the lines of its first choice (top) and of its last one (bottom). */
type ReadMenu = Menu & { top: number; bottom: number };

/**
 * The menu on the screen of a run of this engine, or null. It is the last line that starts with
 * the engine's mark, with the lines right above and below it whose words start in the same
 * column. A line that starts further right belongs to the choice above it. An empty line, or one
 * that starts further left, ends the list. A mark with one line only is not a menu (it is a
 * prompt). A Codex list is a menu only when its lines are numbered 1, 2, 3... in order: Codex also
 * puts its mark before a line the user typed, in its input and in its history, and such a line can
 * go on over the next lines. Null when the screen can not be read as a menu for sure: a choice is
 * never guessed.
 */
function readMenu(lines: string[], engine: Engine): ReadMenu | null {
  const at = markedLine(lines, engine);
  if (at < 0) return null;
  const mark = lines[at]!.trimStart()[0]!;
  const column = lines[at]!.indexOf(mark) + 2;
  const startOf = (line: string) => line.replace(mark, " ").search(/\S/);
  const above: number[] = [];
  for (let i = at - 1; i >= 0 && startOf(lines[i]!) >= column; i--) {
    if (startOf(lines[i]!) === column) above.unshift(i);
  }
  const below: number[] = [];
  for (let i = at + 1; i < lines.length && startOf(lines[i]!) >= column; i++) {
    if (startOf(lines[i]!) === column) below.push(i);
  }
  const rows = [...above, at, ...below];
  const choices = rows.map((i) => lines[i]!.slice(column).trim());
  if (choices.length < 2) return null;
  if (engine === "codex" && !choices.every((choice, i) => choice.startsWith(`${i + 1}. `))) return null;
  return { choices, selected: above.length, top: rows[0]!, bottom: rows.at(-1)! };
}

/** The line at the top of a Codex question (an approval of a tool): "Field 1/1". */
const CODEX_HEADER = /^\s*Field \d+\/\d+\s*$/;

/** A line of the arguments of a tool in a Codex question: "id: 7". */
const CODEX_ARGUMENT = /^\s*[\w.-]+: \S/;

/** The line at the top of Claude Code's trust screen, above the folder: "Accessing workspace:". */
const CLAUDE_TRUST_HEADER = /^\s*Accessing workspace:\s*$/;

/** How far above its menu the header of Claude Code's trust screen is looked for. */
const CLAUDE_TRUST_LINES = 10;

/**
 * The line where the question of the menu with these choices that starts at `top` starts, or -1
 * when that can not be told for sure.
 * - Codex, as on the recorded screens: its "Field n/m" header, the question on the next line (it
 *   ends with "?"), then the menu, or one empty line, the tool's arguments ("name: value" lines),
 *   one empty line and the menu. No › line and no other header in between. Any other layout gives -1: an earlier header
 *   with other output below it is not this menu's question.
 * - Claude Code: below the nearest empty or drawn line above the menu. Its trust screen puts the
 *   folder and a warning above the menu, each between empty lines: there the question starts at the
 *   "Accessing workspace:" header, when it sits at most CLAUDE_TRUST_LINES lines above the menu, every
 *   line in between is empty or one line between empty lines, and a choice trusts the folder. Any
 *   other menu shows only its own block, so output one empty line above it stays off the card.
 */
function questionStart(lines: string[], top: number, choices: string[], engine: Engine): number {
  const words = (i: number) => i >= 0 && WORDS.test(lines[i]!);
  const empty = (i: number) => i >= 0 && lines[i]!.trim() === "";
  if (engine === "claude") {
    let start = top;
    while (words(start - 1)) start--;
    if (start < top || !choices.some((choice) => /trust this folder/i.test(choice))) return start;
    for (let i = top - 1; i >= 0 && top - i <= CLAUDE_TRUST_LINES && (empty(i) || (words(i) && empty(i + 1))); i--) {
      if (CLAUDE_TRUST_HEADER.test(lines[i]!)) return i;
    }
    return start;
  }
  let i = top - 1;
  if (empty(i)) {
    i--;
    if (!CODEX_ARGUMENT.test(lines[i] ?? "")) return -1;
    while (CODEX_ARGUMENT.test(lines[i] ?? "")) i--;
    if (!empty(i)) return -1;
    i--;
  }
  if (!words(i) || !lines[i]!.trimEnd().endsWith("?") || !CODEX_HEADER.test(lines[i - 1] ?? "")) return -1;
  i--;
  for (let k = i + 1; k < top; k++) if (MARKED.codex.test(lines[k]!) || CODEX_HEADER.test(lines[k]!)) return -1;
  return i;
}

/**
 * The menu on the screen and its question: the lines from where the question starts to the last
 * choice, so that output above or below it (which can show a file or an address with its
 * password) stays off the card. Null when there is no menu, or when its question can not be told
 * for sure.
 */
function promptOn(screen: string, engine: Engine): { menu: Menu; question: string } | null {
  const lines = screen.split("\n");
  const read = readMenu(lines, engine);
  if (read === null) return null;
  const start = questionStart(lines, read.top, read.choices, engine);
  if (start < 0) return null;
  return { menu: { choices: read.choices, selected: read.selected }, question: lines.slice(start, read.bottom + 1).join("\n") };
}

/** The menu on the screen of a run of this engine, or null (promptOn): a choice is never guessed. */
export function menuOn(screen: string, engine: Engine): Menu | null {
  return promptOn(screen, engine)?.menu ?? null;
}

/**
 * Whether a screen with no menu read takes a typed text: only a Claude Code one whose terminal asked
 * in words (hc reports a Claude Code question). A ❯ on the screen does not tell that its input waits
 * for a text: it can be the owner's message above, or a menu not read, where enter takes the marked
 * choice whatever was typed. No Codex screen with no menu read is known from a recorded one to be
 * safe to type into.
 */
function textAsked(question: string | null, engine: Engine): boolean {
  return engine === "claude" && Boolean(question);
}

/**
 * What a waiting screen takes from the card: its menu, or "text" when a text is asked (textAsked).
 * Null when it takes nothing: the card says to attach (ATTACH_WAIT), and no key is typed.
 */
export type Input = Menu | "text" | null;

/** What the screen of a run of this engine takes from the card, with the question its terminal reported. */
export function inputOn(terminal: Pick<Terminal, "question">, screen: string, engine: Engine): Input {
  return menuOn(screen, engine) ?? (textAsked(terminal.question, engine) ? "text" : null);
}

/** What ACE shows the owner of the agent: the text, and the choices when the screen has a menu. */
export type Shown = { text: string; choices: string[] };

/**
 * What ACE shows while the agent waits on an error it reported. A fixed text: an error can hold a
 * proxy address with its password or account data, and the screen the output of a command. No
 * answer from the card is typed on an error: an error may be reported on a menu (a usage limit that
 * offers another model), where enter takes the marked choice, and no recorded screen shows a prompt
 * that is known to be safe to type into.
 */
export const ERROR_WAIT: Shown = {
  text: "The agent reported an error and its screen can not be answered from the card. Attach to the terminal to continue, or unassign the agent to stop.",
  choices: [],
};

/**
 * What ACE shows while an agent waits on a screen that takes nothing from the card (inputOn): no
 * menu read for sure (a list with no numbers, a screen not seen before), and no text asked in
 * words. A fixed text, and no answer from the card is typed there (keysFor): the owner goes on in
 * the terminal. The screen is not shown: with no menu, where its question starts is not known.
 */
export const ATTACH_WAIT: Shown = {
  text: "The agent waits on a screen that can not be answered from the card. Attach to the terminal to continue, or unassign the agent to stop.",
  choices: [],
};

/**
 * What a waiting terminal of this engine asks, with every secret hidden. The text is the
 * terminal's own word when it gave one (a blocked agent says what it asks), else the question of
 * the menu on the screen (promptOn). A screen that takes nothing from the card (inputOn) gets
 * ATTACH_WAIT. The secrets are hidden in the whole screen first: a cut could leave a part of one.
 */
export function shownOf(terminal: Pick<Terminal, "question">, screen: string, secrets: string[], engine: Engine): Shown {
  const prompt = promptOn(hide(screen, secrets), engine);
  const words = terminal.question ? hide(terminal.question, secrets) : "";
  if (prompt !== null) return { text: words || endOfScreen(prompt.question), choices: prompt.menu.choices };
  return textAsked(terminal.question, engine) ? { text: words, choices: [] } : ATTACH_WAIT;
}

/** What the owner answered in ACE: one of the choices shown (counted from 0), or a typed text. */
export type Answer = { choice: number } | { text: string };

/** The key that types one sign, or null when there is no such key. */
function keyOf(sign: string): string | null {
  if (sign === " ") return "space";
  if (/^[a-z0-9,.\/;-]$/.test(sign)) return sign;
  if (/^[A-Z]$/.test(sign)) return `shift+${sign.toLowerCase()}`;
  return null;
}

/**
 * The keys that give an answer to a screen that takes this input (inputOn). Null when the answer
 * can not be given, and always when the screen takes nothing (ATTACH_WAIT).
 * - A choice: the arrow keys from the marked line to that choice, then enter.
 * - A text: one key for each sign. Then enter, but only where a text is asked: on a menu enter
 *   takes the marked choice, whatever was typed, so a typed "no" would say yes. There, the typed
 *   keys alone are the answer (many menus take a digit).
 */
export function keysFor(answer: Answer, input: Input): string[] | null {
  if (input === null) return null;
  if ("choice" in answer) {
    if (input === "text" || input.choices[answer.choice] === undefined) return null;
    const steps = answer.choice - input.selected;
    return [...Array<string>(Math.abs(steps)).fill(steps > 0 ? "down" : "up"), "enter"];
  }
  const keys = [...answer.text].map(keyOf);
  if (keys.length === 0 || keys.includes(null)) return null;
  return input === "text" ? [...(keys as string[]), "enter"] : (keys as string[]);
}
