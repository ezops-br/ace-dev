import type { Fields, Log } from "./line.js";

// The rules of the lines of a request and of a call to another service.

/** A request id from a client is kept only when it is short and safe. */
const SAFE_ID = /^[A-Za-z0-9._-]{1,64}$/;

/** The `x-request-id` header when it is 1 to 64 letters, digits, ".", "_" or "-". Null otherwise. */
export function requestIdFrom(header: string | string[] | undefined): string | null {
  return typeof header === "string" && SAFE_ID.test(header) ? header : null;
}

/**
 * A request is quiet, and writes no line, when it succeeded and it is a GET, or when its reply says
 * it is quiet. So the reads a daemon or the web repeats every few seconds write nothing, and every
 * request that fails writes its line.
 */
export function isQuiet(request: { method: string; status: number; quiet: boolean }): boolean {
  return request.status < 400 && (request.method === "GET" || request.quiet);
}

export type Ended =
  | { level: "info"; fields: Fields }
  | { level: "error"; error: unknown; fields: Fields };

/**
 * The last line of a request, or null when it is quiet. A 5xx or a thrown fault is an error, with
 * the fault or else the reason as `error`. A 4xx is a refusal: info, with its reason.
 */
export function requestEnd(request: {
  method: string;
  route: string | undefined;
  status: number;
  durationMs: number;
  quiet: boolean;
  reason: string | undefined;
  fault?: unknown;
}): Ended | null {
  const { method, route, status, durationMs, reason, fault } = request;
  const fields = { method, route, status, durationMs };
  if (fault !== undefined) return { level: "error", error: fault, fields };
  if (status >= 500) return { level: "error", error: reason ?? `HTTP ${status}`, fields };
  if (isQuiet(request)) return null;
  return { level: "info", fields: status >= 400 ? { ...fields, reason } : fields };
}

/**
 * The line of a call to another service. No answer (a thrown fault) or a 5xx is an error: the
 * service did not do its part. Any other status is info, a refusal of the service too.
 */
export function outsideCall(call: {
  service: string;
  asked: string;
  durationMs: number;
  status?: number;
  fault?: unknown;
}): Ended {
  const { service, asked, durationMs, status, fault } = call;
  const fields = { service, asked, status, durationMs };
  if (fault !== undefined) return { level: "error", error: fault, fields };
  if (status !== undefined && status >= 500) return { level: "error", error: `${service} answered ${status}`, fields };
  return { level: "info", fields };
}

/** Writes the line of a request or of a call that ended. */
export function writeEnded(log: Log, msg: string, ended: Ended): void {
  if (ended.level === "error") log.error(msg, ended.error, ended.fields);
  else log.info(msg, ended.fields);
}

/**
 * Runs one call to another service and writes its line. `elapsed` gives the milliseconds since the
 * call started: the clock is the caller's. What `work` throws is thrown on.
 */
export async function timedCall<T>(
  log: Log,
  call: { service: string; asked: string; work: () => Promise<T>; status: (answer: T) => number; elapsed: () => number },
): Promise<T> {
  const { service, asked, work, status, elapsed } = call;
  let answer: T;
  try {
    answer = await work();
  } catch (fault) {
    writeEnded(log, "Outside call", outsideCall({ service, asked, durationMs: elapsed(), fault }));
    throw fault;
  }
  writeEnded(log, "Outside call", outsideCall({ service, asked, durationMs: elapsed(), status: status(answer) }));
  return answer;
}
