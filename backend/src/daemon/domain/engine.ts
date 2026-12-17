import { ENGINE_NAMES, type Engine, type EngineReport, type EngineStatus } from "../../identity/domain/engine.js";

// How the daemon checks the engines of its computer. A check never asks an engine to do any work:
// it runs the engine's own sign-in status command and reads the answer.

/** What a status command gave: no such program, no answer in time, or its exit code and output. */
export type CheckAnswer =
  | { kind: "missing" }
  | { kind: "no_answer" }
  | { kind: "exited"; code: number | null; stdout: string; stderr: string };

/** The status command of each engine, as the installed CLIs answer it (Claude Code 2.1, Codex 0.174). */
export const STATUS_COMMANDS: Record<Engine, string[]> = {
  claude: ["auth", "status", "--json"],
  codex: ["login", "status"],
};

/** A status command that takes longer than this gives no answer: the engine is `unknown`. */
export const CHECK_TIMEOUT_MS = 5000;

/** The daemon checks again when its last check is this old: well under the server's 30 s, while it polls every 3 s. */
export const RECHECK_SECONDS = 15;

/**
 * Claude Code answers `auth status --json` with exit code 0 and `"loggedIn": true` when it is signed
 * in, and exit code 1 and `"loggedIn": false` when it is not. Ready needs both signs; anything else
 * is not clear.
 */
export function claudeStatus(answer: CheckAnswer): EngineStatus {
  if (answer.kind === "missing") return "missing";
  if (answer.kind === "no_answer") return "unknown";
  let shown: unknown;
  try {
    shown = JSON.parse(answer.stdout);
  } catch {
    return "unknown";
  }
  const loggedIn = (shown as { loggedIn?: unknown } | null)?.loggedIn;
  if (answer.code === 0 && loggedIn === true) return "ready";
  if (loggedIn === false) return "signed_out";
  return "unknown";
}

/**
 * Codex answers `login status` with exit code 0 and "Logged in using ..." when it is signed in, and
 * exit code 1 and "Not logged in" when it is not, on stderr. Anything else is not clear.
 */
export function codexStatus(answer: CheckAnswer): EngineStatus {
  if (answer.kind === "missing") return "missing";
  if (answer.kind === "no_answer") return "unknown";
  const text = `${answer.stdout}\n${answer.stderr}`;
  if (answer.code === 0 && /^Logged in\b/m.test(text)) return "ready";
  if (/^Not logged in\b/m.test(text)) return "signed_out";
  return "unknown";
}

export const STATUS_OF: Record<Engine, (answer: CheckAnswer) => EngineStatus> = { claude: claudeStatus, codex: codexStatus };

/** The report of a check made at `checkedAt`, sent at `now` (both in ms): its age, in whole seconds. */
export function reportAt(statuses: EngineReport["statuses"], checkedAt: number, now: number): EngineReport {
  return { statuses, checkedSecondsAgo: Math.max(0, Math.floor((now - checkedAt) / 1000)) };
}

/**
 * Whether this daemon may start a taken run: its engine is one this daemon knows, and the check it
 * sent with the take says it is ready. Never another engine in its place. A run with no engine comes
 * from an older server: it is a Claude Code run.
 */
export function mayStart(engine: Engine | null, report: EngineReport): engine is Engine {
  return engine !== null && report.statuses[engine] === "ready";
}

/** The fixed sentence a run gets when this computer can not start its engine. No output of a command goes to ACE. */
export function notReady(engine: Engine | null): string {
  return engine === null
    ? "This daemon does not know the engine of this run. Update the daemon."
    : `${ENGINE_NAMES[engine]} is not ready on this computer.`;
}
