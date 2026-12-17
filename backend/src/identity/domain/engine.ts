// Engines: the programs a computer starts an agent with, for the cards given to the agent.

/** Claude Code is the first engine and the default: an agent or a run made before engines existed uses it. */
export const ENGINES = ["claude", "codex"] as const;
export type Engine = (typeof ENGINES)[number];
export const DEFAULT_ENGINE: Engine = "claude";

/** The names people read. */
export const ENGINE_NAMES: Record<Engine, string> = { claude: "Claude Code", codex: "Codex" };

/**
 * What a daemon found when it checked an engine on its computer, without asking the engine to do
 * any work: `ready` (installed and signed in), `missing` (not installed), `signed_out` (installed,
 * needs a sign-in) or `unknown` (the check gave no clear answer). Only `ready` lets a run start.
 */
export const ENGINE_STATUSES = ["ready", "missing", "signed_out", "unknown"] as const;
export type EngineStatus = (typeof ENGINE_STATUSES)[number];

/** The status of each engine. */
export type EngineStatuses = Record<Engine, EngineStatus>;

/** What a daemon sends with each take: the statuses, and how many seconds ago it checked them. */
export type EngineReport = { statuses: EngineStatuses; checkedSecondsAgo: number };

/** The only version of the report this server reads. Another version is refused. */
export const ENGINE_REPORT_VERSION = 1;

/** A report can not say it is older than this: a bigger number is a wrong report. */
export const MAX_REPORT_AGE_SECONDS = 86_400;

/** A check older than this proves nothing now: no run is given on it, and people see it as old. */
export const ENGINE_CHECK_FRESH_SECONDS = 30;

/** ACE writes the same statuses again only when the new check is at least this much newer. */
export const ENGINE_CHECK_REFRESH_SECONDS = 10;

/**
 * The engines a computer may take a run of now, from the report of this take. No report: an older
 * daemon, which knows only Claude Code. An old check gives no engine.
 */
export function readyEngines(report: EngineReport | null): Engine[] {
  if (report === null) return [DEFAULT_ENGINE];
  if (report.checkedSecondsAgo > ENGINE_CHECK_FRESH_SECONDS) return [];
  return ENGINES.filter((engine) => report.statuses[engine] === "ready");
}

/** The last check of a computer, as ACE keeps it to show. `checkedAt` is when the daemon checked, on the server's clock. */
export type EngineCheck = { statuses: EngineStatuses; checkedAt: Date };

/** The check a report gives, received at `now`: the time is moved back by the report's age, never forward. */
export function checkOf(report: EngineReport, now: Date): EngineCheck {
  return { statuses: report.statuses, checkedAt: new Date(now.getTime() - report.checkedSecondsAgo * 1000) };
}

/**
 * Whether ACE keeps `next` in place of the check it has: the first one, a change of status, or the
 * same statuses checked again at least ENGINE_CHECK_REFRESH_SECONDS later. Never an older check.
 */
export function replacesCheck(kept: EngineCheck | null, next: EngineCheck): boolean {
  if (kept === null) return true;
  const newer = next.checkedAt.getTime() - kept.checkedAt.getTime();
  if (newer < 0) return false;
  const changed = ENGINES.some((engine) => kept.statuses[engine] !== next.statuses[engine]);
  return changed || newer >= ENGINE_CHECK_REFRESH_SECONDS * 1000;
}

/**
 * Whether a kept check still tells the truth now. A computer that is not connected has no current
 * check, however recent it is: a fresh check never hides a lost connection.
 */
export function isCurrentCheck(check: EngineCheck, connected: boolean, now: Date): boolean {
  return connected && now.getTime() - check.checkedAt.getTime() <= ENGINE_CHECK_FRESH_SECONDS * 1000;
}
