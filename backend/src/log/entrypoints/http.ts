import { randomUUID } from "node:crypto";
import { type IncomingMessage, STATUS_CODES, type ServerResponse } from "node:http";
import type { Notes, RequestLog } from "../domain/line.js";
import { requestEnd, requestIdFrom, writeEnded } from "../domain/request.js";

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

/**
 * Wraps the server's handler. Each request gets its id, sent back in `x-request-id` and put on
 * every line it causes, and one line when it ends, unless it is quiet. A handler that throws
 * answers 500, and that line is an error with the fault.
 */
export function loggedRequests({ log, within }: RequestLog, handle: Handler) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const requestId = requestIdFrom(req.headers["x-request-id"]) ?? randomUUID();
    res.setHeader("x-request-id", requestId);
    const notes: Notes = { requestId };
    const started = performance.now();
    let fault: unknown;
    res.once("close", () => {
      const status = res.statusCode;
      const ended = requestEnd({
        method: req.method ?? "",
        route: notes.route,
        status,
        durationMs: Math.round(performance.now() - started),
        quiet: notes.quiet ?? false,
        reason: notes.reason ?? STATUS_CODES[status],
        fault,
      });
      if (ended === null) return;
      within(notes, () => writeEnded(log, "Request", ended));
    });
    within(notes, () =>
      handle(req, res).catch((thrown) => {
        fault = thrown;
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }),
    );
  };
}
