import type { Ace, PlanningQueue } from "../application/ports.js";
import { planningClaim } from "../domain/planning.js";
import { AceUnreachable, aceReply } from "../domain/run.js";
import { DEFAULT_ENGINE, ENGINE_REPORT_VERSION, ENGINES, type Engine } from "../../identity/domain/engine.js";

/** How long one call waits for the whole answer of ACE. */
const ANSWER_SECONDS = 10;

/** Why no answer came: the time ran out, or the network error, for example "connect ECONNREFUSED 127.0.0.1:3000". */
function noAnswer(error: unknown): string {
  if (error instanceof Error && error.name === "TimeoutError") return `no answer in ${ANSWER_SECONDS} s`;
  // fetch says only "fetch failed"; the cause says why. For "localhost" it has a code and no message.
  const cause: any = error instanceof Error ? error.cause : undefined;
  return `no answer: ${cause?.message || cause?.code || String(error)}`;
}

const OLD_SERVER = "This ACE server is older than the daemon: it sent no repositories for the run. Update the server.";

/** ACE over HTTP, on the token routes under /api/daemon. Outgoing calls only. */
export function httpAce(aceUrl: string, token: string): Ace & PlanningQueue {
  async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    let status: number;
    let text: string;
    try {
      const response = await fetch(`${aceUrl}/api/daemon${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: path.startsWith("/planning/") ? "error" : "follow",
        signal: AbortSignal.timeout(ANSWER_SECONDS * 1000),
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      throw new AceUnreachable(noAnswer(error));
    }
    return aceReply(status, text);
  }

  function refused(what: string, answer: { status: number; body: any }): Error {
    return new Error(`ACE refused to ${what} (${answer.status}): ${answer.body?.error ?? "no reason given"}`);
  }

  return {
    async takePlanning(available) {
      // Older servers ignore the query. New servers send graph fields only to daemons that can read them.
      const answer = await call("POST", "/planning/take?graph=1&images=1&subscriptionPlanning=1", available ? {} : { available: false });
      // Cloud sandbox tokens and older ACE servers continue serving their ordinary card runs.
      if (answer.status === 403 || answer.status === 404) return null;
      if (answer.status !== 200) throw refused("give a planning request", answer);
      return answer.body.request === null ? null : planningClaim.parse(answer.body.request);
    },

    async renewPlanning({ id, claimToken }) {
      const answer = await call("POST", `/planning/${id}/renew`, { claimToken });
      if ([403, 404, 409].includes(answer.status)) return "lost";
      if (answer.status !== 204) throw refused("renew a planning request", answer);
      return "accepted";
    },

    async finishPlanning({ id, claimToken }, outcome) {
      const action = "reason" in outcome ? "fail" : "complete";
      const answer = await call("POST", `/planning/${id}/${action}`, { claimToken, ...outcome });
      if ([403, 404, 409].includes(answer.status)) return "lost";
      if (answer.status === 400) return "invalid";
      if (answer.status !== 204) throw refused("finish a planning request", answer);
      return "accepted";
    },

    async failRunning() {
      const answer = await call("POST", "/runs/fail-running");
      if (answer.status !== 200) throw refused("fail the runs left running", answer);
      return answer.body.failed.length;
    },

    async take({ statuses, checkedSecondsAgo }) {
      // An older server reads no body: it gives a run of any engine, which the daemon checks.
      const engines = { version: ENGINE_REPORT_VERSION, checkedSecondsAgo, ...statuses };
      const answer = await call("POST", "/runs/take?images=1", { engines });
      if (answer.status !== 200) throw refused("give a run", answer);
      const run = answer.body.run;
      if (run === null) return null;
      if (!Array.isArray(run.repos)) {
        // An older ACE server sends no repositories. Fail the run with a reason, instead of crashing later.
        await call("POST", `/runs/${run.id}/fail`, { message: OLD_SERVER });
        return null;
      }
      // An ACE older than step 33 sends no servers: the agent has ACE's own only. An ACE older than
      // engines sends none: its runs are Claude Code runs. An engine this daemon does not know is null.
      const engine: Engine | null = Object.hasOwn(run, "engine")
        ? ENGINES.find((one) => one === run.engine) ?? null
        : DEFAULT_ENGINE;
      return { id: run.id, cardId: run.cardId, engine, token: run.token, repos: run.repos, mcpServers: run.mcpServers ?? [], ...(run.reviewImage && { reviewImage: run.reviewImage }) };
    },

    async read(runId) {
      const answer = await call("GET", `/runs/${runId}`);
      if (answer.status === 404) return { state: "gone", answer: null };
      if (answer.status !== 200) throw refused(`show run ${runId}`, answer);
      return { state: answer.body.state, answer: answer.body.answer };
    },

    async wait(runId, shown) {
      const answer =
        shown === null ? await call("DELETE", `/runs/${runId}/wait`) : await call("PUT", `/runs/${runId}/wait`, shown);
      // 400: the run is no longer running. 404: it is gone. Both mean it is already over.
      if (![200, 400, 404].includes(answer.status)) throw refused(`keep the wait of run ${runId}`, answer);
    },

    async fail(runId, message) {
      const answer = await call("POST", `/runs/${runId}/fail`, { message });
      // 400: the run is no longer running. 404: it is gone. Both mean it is already over.
      if (![200, 400, 404].includes(answer.status)) throw refused(`fail run ${runId}`, answer);
    },
  };
}
