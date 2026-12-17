import type { IncomingMessage, ServerResponse } from "node:http";
import { stdoutLog } from "./adapters/stdout-log.js";
import type { Log } from "./domain/line.js";
import { loggedRequests } from "./entrypoints/http.js";

/**
 * The server's log on stdout, one JSON line each, and the wrapper of the HTTP handler that gives
 * each request its id and its last line.
 */
export function logOnStdout(): {
  log: Log;
  requests(handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>): (req: IncomingMessage, res: ServerResponse) => void;
} {
  const requestLog = stdoutLog();
  return { log: requestLog.log, requests: (handle) => loggedRequests(requestLog, handle) };
}
