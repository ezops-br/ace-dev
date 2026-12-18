import { AsyncLocalStorage } from "node:async_hooks";
import { type Log, type Notes, type RequestLog, errorText, idsOf, line } from "../domain/line.js";
import { timedCall } from "../domain/request.js";

/**
 * The log on stdout: one `console.log` for each line, so one Loki line for each. The notes of the
 * current request live in an `AsyncLocalStorage`. `write` and `now` are given by a test.
 */
export function stdoutLog(write: (text: string) => void = (text) => console.log(text), now = () => new Date()): RequestLog {
  const requests = new AsyncLocalStorage<Notes>();
  const ids = () => idsOf(requests.getStore());

  const log: Log = {
    info: (msg, fields = {}) => write(line("info", msg, { ...ids(), ...fields }, now())),
    error: (msg, error, fields = {}) => write(line("error", msg, { ...ids(), ...fields, error: errorText(error) }, now())),
    note(notes) {
      const store = requests.getStore();
      if (!store) return;
      for (const [key, value] of Object.entries(notes)) if (value !== undefined) Object.assign(store, { [key]: value });
    },
    call(service, asked, work, status) {
      const started = performance.now();
      return timedCall(log, { service, asked, work, status, elapsed: () => Math.round(performance.now() - started) });
    },
  };

  return { log, within: (notes, work) => requests.run(notes, work) };
}
