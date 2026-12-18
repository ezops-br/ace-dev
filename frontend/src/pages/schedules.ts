// The words of a schedule row. Pure, so the rule is tested.

import type { Schedule } from "../api";

export const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const WEEKDAYS = [1, 2, 3, 4, 5];

/** The days as a short phrase: "Every day", "Weekdays", "Every Monday", "Mon, Wed and Fri". Days are 1 (Monday) to 7. */
export function daysLabel(days: number[]) {
  if (days.length === 7) return "Every day";
  if (days.join() === WEEKDAYS.join()) return "Weekdays";
  if (days.length === 1) return `Every ${DAYS[days[0]! - 1]}`;
  const short = days.map((day) => DAYS[day - 1]!.slice(0, 3));
  return `${short.slice(0, -1).join(", ")} and ${short.at(-1)}`;
}

/** The state line of a row: the problem, then the next time in the schedule's zone. A paused one has no next time. */
export function stateLine(schedule: Pick<Schedule, "nextAt" | "problem" | "timeZone">) {
  if (!schedule.nextAt) return schedule.problem ?? "Paused.";
  const date = new Date(schedule.nextAt);
  const timeZone = schedule.timeZone;
  const day = date
    .toLocaleDateString("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short" })
    .replace(",", "");
  const time = date.toLocaleTimeString("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" });
  return [schedule.problem, `Next: ${day} at ${time}.`].filter(Boolean).join(" ");
}
