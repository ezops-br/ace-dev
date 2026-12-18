import { type Log, type Notes, type RequestLog, errorText, idsOf, line } from "./line.js";
import { timedCall } from "./request.js";

export type MemoryLog = Log & RequestLog & { lines: Record<string, unknown>[]; texts: string[] };

/**
 * A log for tests: it keeps each line as the server would write it, and `lines` reads them back as
 * objects. It has no clock: every time is 0. It knows one request at a time, the last one given to
 * `within`, so a test sends its requests one after another.
 */
export function memoryLog(): MemoryLog {
  const texts: string[] = [];
  let current: Notes | undefined;
  const keep = (text: string) => texts.push(text);
  const log: MemoryLog = {
    texts,
    get lines() {
      return texts.map((text) => JSON.parse(text));
    },
    get log() {
      return log;
    },
    info: (msg, fields = {}) => keep(line("info", msg, { ...idsOf(current), ...fields }, new Date(0))),
    error: (msg, error, fields = {}) => keep(line("error", msg, { ...idsOf(current), ...fields, error: errorText(error) }, new Date(0))),
    note(notes) {
      if (current) for (const [key, value] of Object.entries(notes)) if (value !== undefined) Object.assign(current, { [key]: value });
    },
    call: (service, asked, work, status) => timedCall(log, { service, asked, work, status, elapsed: () => 0 }),
    within(notes, work) {
      current = notes;
      return work();
    },
  };
  return log;
}
