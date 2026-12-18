import { checkTitle, type Member, type Status } from "./card.js";
import { Forbidden, Invalid, NotFound } from "./errors.js";
import { mayStart, type Actor } from "./permission.js";
import { runStart } from "./run.js";

export type ScheduleTime = { days: number[]; at: string; timeZone: string };
export type ScheduleInput = ScheduleTime & { agentId: number; title: string; brief: string };
export type Schedule = ScheduleInput & {
  id: number;
  projectId: number;
  workspaceId: number;
  enabled: boolean;
  nextAt: Date | null;
  lastCard: { id: number; status: Status } | null;
  problem: string | null;
};

export function checkSchedule(input: ScheduleInput): ScheduleInput {
  checkTitle(input.title);
  if (!input.brief.trim()) throw new Invalid("Give instructions for the agent.");
  const days = [...new Set(input.days)].sort((a, b) => a - b);
  if (!days.length || days.some(d => !Number.isInteger(d) || d < 1 || d > 7)) {
    throw new Invalid("Choose at least one day from Monday to Sunday.");
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.at)) throw new Invalid("Give a time from 00:00 to 23:59.");
  try {
    // Intl also accepts numeric offsets. A standing order needs a named zone with its clock changes.
    if (/^[+-]/.test(input.timeZone)) throw new RangeError();
    new Intl.DateTimeFormat("en", { timeZone: input.timeZone });
  } catch {
    throw new Invalid("Choose a known time zone.");
  }
  return { ...input, days };
}

export function checkReader(actor: Actor) {
  if (actor.kind !== "human") throw new Forbidden("Only a human can see schedules.");
}

export function checkManager(actor: Actor, agent: Member | undefined): void {
  if (agent?.kind !== "agent") throw new NotFound("No such agent in this workspace.");
  if (!mayStart(actor, agent)) throw new Forbidden("Only the owner of the agent can manage its schedules.");
}

export function standingOrder(agentId: number, members: Member[]) {
  const agent = members.find(m => m.id === agentId && m.kind === "agent");
  const owner = members.find(m => m.id === agent?.ownerId && m.kind === "human");
  if (!agent || !owner) return { state: "removed" } as const;
  if (!runStart(agent)) return { state: "paused", problem: `Paused: ${agent.name} now starts by hand.` } as const;
  return { state: "ready", actor: { userId: owner.id, kind: "human", role: "member" } } as const;
}

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;

/** Represent the local clock as if it read UTC, so calendar dates and minutes can be compared. */
function localClock(timeZone: string) {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  return (utc: number) => {
    const p = Object.fromEntries(fmt.formatToParts(utc).map(part => [part.type, part.value]));
    return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!);
  };
}

/** Try both offsets either side of this day. In a repeated hour only the earlier instant counts.
 * In a gap, find the first real minute after the jump (the jump need not be one hour). */
function resolveMinute(local: number, clock: (utc: number) => number): number {
  const before = local - 2 * DAY;
  const after = local + 2 * DAY;
  const first = local - (clock(before) - before);
  const second = local - (clock(after) - after);
  let low = Math.min(first, second);
  let high = Math.max(first, second);
  if (clock(low) === local) return low;
  if (clock(high) === local) return high;
  while (high - low > MINUTE) {
    const mid = low + Math.floor((high - low) / (2 * MINUTE)) * MINUTE;
    if (clock(mid) >= local) high = mid;
    else low = mid;
  }
  return high;
}

export function nextTime(time: ScheduleTime, after: Date): Date {
  const clock = localClock(time.timeZone);
  const today = Math.floor(clock(after.getTime()) / DAY) * DAY;
  const minute = Number(time.at.slice(0, 2)) * 60 + Number(time.at.slice(3));
  for (let date = today; ; date += DAY) {
    if (!time.days.includes(new Date(date).getUTCDay() || 7)) continue;
    const instant = resolveMinute(date + minute * MINUTE, clock);
    if (instant > after.getTime()) return new Date(instant);
  }
}

export function scheduledTitle(schedule: ScheduleInput, now: Date): string {
  const date = now.toLocaleDateString("en-GB", { timeZone: schedule.timeZone, day: "numeric", month: "short", year: "numeric" });
  return `${schedule.title} · ${date}`;
}

export function skipProblem(schedule: Schedule, due: Date): string | null {
  if (!schedule.lastCard || schedule.lastCard.status === "done") return null;
  const timeZone = schedule.timeZone;
  const day = due.toLocaleDateString("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short" }).replace(",", "");
  const time = due.toLocaleTimeString("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" });
  return `Skipped on ${day} at ${time}: #${schedule.lastCard.id} is not done.`;
}

export function refusedCard(id: number, reason: string): string {
  return `#${id} did not start. ${reason}`;
}

/** Only a pause survives its last card. The stored problem still records what happened at the last time. */
export function shownSchedule(schedule: Schedule): Schedule {
  if (schedule.enabled && (!schedule.lastCard || schedule.lastCard.status === "done")) {
    return { ...schedule, problem: null };
  }
  return schedule;
}

export type ScheduleChange = ScheduleInput | { enabled: boolean };

export function requireStandingOrder(agentId: number, members: Member[]) {
  const order = standingOrder(agentId, members);
  if (order.state !== "ready") throw new Invalid("Choose an agent that starts on a computer or in the cloud.");
  return order;
}

/** A replay keeps the timer and its explanation. An edit never resumes a paused schedule. */
export function changeSchedule(current: Schedule, change: ScheduleChange, actor: Actor, members: Member[], now: Date) {
  checkManager(actor, members.find(m => m.id === current.agentId));
  const toggle = "enabled" in change;
  const enabled = toggle ? change.enabled : current.enabled;
  if (toggle && enabled === current.enabled) return null;
  const input = toggle ? current : checkSchedule(change);
  if (!toggle) checkManager(actor, members.find(m => m.id === input.agentId));
  if (!toggle || enabled) requireStandingOrder(input.agentId, members);
  return { ...input, enabled, nextAt: enabled ? nextTime(input, now) : null };
}
