// One line of the server's log: one JSON object on one line. It is built here, and only here.

export type Level = "info" | "error";

/** The ids a line can carry, with the names of the team's Grafana queries. */
export const ID_KEYS = ["requestId", "workspaceId", "userId", "agentId", "computerId", "projectId", "cardId", "runId", "scheduleId"] as const;

/** An id that is not known is left out. */
export type Ids = { requestId?: string; workspaceId?: number; userId?: number; agentId?: number; computerId?: number; projectId?: number; cardId?: number; runId?: number; scheduleId?: number };

/** What a line says beside its message: plain values. An undefined or null value is left out. */
export type Fields = Ids & Record<string, string | number | boolean | null | undefined>;

/**
 * What the request a line belongs to knows: its ids, which go on every line it causes, and for its
 * last line the pattern of its route, the reason of a refusal, and whether its reply is quiet.
 */
export type Notes = Ids & { route?: string; reason?: string; quiet?: boolean };

/** The server's log, as every package gets it through wiring. */
export type Log = {
  info(msg: string, fields?: Fields): void;
  /** A fault: an exception, a 5xx, a call that got no answer. `error` goes on the line as text. */
  error(msg: string, error: unknown, fields?: Fields): void;
  /** Adds to the notes of the current request. Does nothing outside a request. */
  note(notes: Notes): void;
  /**
   * Runs one call to another service and writes its line (`outsideCall`). `status` reads the
   * status from the answer. What `work` throws is thrown on.
   */
  call<T>(service: string, asked: string, work: () => Promise<T>, status: (answer: T) => number): Promise<T>;
};

/** The log and the notes of the request that runs now. */
export type RequestLog = {
  log: Log;
  /** Runs `work` as one request: every line it causes, also after an await, gets the ids of `notes`. */
  within<T>(notes: Notes, work: () => T): T;
};

/** The ids among the notes of a request. */
export function idsOf(notes: Notes | undefined): Ids {
  return Object.fromEntries(ID_KEYS.flatMap((key) => (notes?.[key] === undefined ? [] : [[key, notes[key]]])));
}

/** The alert's rule: it fires on every line that matches. */
export const ALERT = /(^|[^a-zA-Z])(error|err)([^a-zA-Z]|$)/i;

/** The same words, all of them. The sign after a word is only looked at, so two words in a row are both found. */
const ALERT_WORDS = /(^|[^a-zA-Z])(?:error|err)(?=[^a-zA-Z]|$)/gi;

/** Written in place of "error" or "err" on an info line. */
export const IN_PLACE_OF_ALERT_WORD = "fault";

/**
 * The line: `ts`, `level`, `msg`, then the fields, with no undefined or null value. On an info line
 * the words the alert fires on are replaced in the whole text, as the alert reads it: a text from
 * outside ACE, like a git message in a failure, may hold them.
 */
export function line(level: Level, msg: string, fields: Fields, at: Date): string {
  const out: Record<string, unknown> = { ts: at.toISOString(), level, msg };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null && !(key in out)) out[key] = value;
  }
  const text = JSON.stringify(out);
  return level === "info" ? text.replace(ALERT_WORDS, `$1${IN_PLACE_OF_ALERT_WORD}`) : text;
}

/** The text of a fault for the key `error`: its stack (or its name and message), and its cause. */
export function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause === undefined ? "" : ` Cause: ${errorText(error.cause)}`;
  return `${error.stack ?? `${error.name}: ${error.message}`}${cause}`;
}
