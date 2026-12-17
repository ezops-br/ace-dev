const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** When a plan was last changed, in words: "2 hours ago", "Yesterday", "Last week", then a date. */
export function updatedLabel(iso: string, now: number = Date.now()): string {
  const then = new Date(iso);
  const age = now - then.getTime();
  if (Number.isNaN(age) || age < MINUTE) return "just now";
  const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"} ago`;
  if (age < HOUR) return plural(Math.floor(age / MINUTE), "minute");
  if (age < DAY) return plural(Math.floor(age / HOUR), "hour");
  const days = Math.floor(age / DAY);
  if (days === 1) return "Yesterday";
  if (days < 7) return plural(days, "day");
  if (days < 14) return "Last week";
  const sameYear = then.getFullYear() === new Date(now).getFullYear();
  return then.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}
