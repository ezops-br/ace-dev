import { z } from "zod";
import {
  ENGINE_REPORT_VERSION,
  ENGINE_STATUSES,
  type EngineReport,
  type EngineStatuses,
  MAX_REPORT_AGE_SECONDS,
} from "../../identity/domain/engine.js";
import type { Route } from "../../identity/entrypoints/http.js";
import type { Daemon } from "../application/daemon.js";
import type { Run } from "../domain/run.js";
import { failure } from "./routes.js";

const runPath = z.object({ id: z.coerce.number().int().min(1).max(2 ** 31 - 1) });

// What the terminal asks, cut by the daemon, and its choices.
const waiting = z.object({ text: z.string().max(20_000), choices: z.array(z.string().max(500)).max(20) });

// The engine report of a take. An older daemon sends no body, or no `engines`. A report of another
// version, another engine or another status is refused before any run is taken.
const status = z.enum(ENGINE_STATUSES);
const takeBody = z
  .object({
    engines: z
      .strictObject({
        version: z.literal(ENGINE_REPORT_VERSION),
        checkedSecondsAgo: z.number().int().min(0).max(MAX_REPORT_AGE_SECONDS),
        claude: status,
        codex: status,
      })
      .optional(),
  })
  .optional();

function reportOf(body: z.infer<typeof takeBody>): EngineReport | null {
  if (body?.engines === undefined) return null;
  const { claude, codex, checkedSecondsAgo } = body.engines;
  return { statuses: { claude, codex } satisfies EngineStatuses, checkedSecondsAgo };
}

/** `answer`: what the owner answered the wait the daemon reported last. Null when there is none. */
const shown = (run: Run) => ({ id: run.id, state: run.state, cardId: run.cardId, answer: run.wait?.answer ?? null });

/**
 * The token routes for a daemon, under /api/daemon. The caller comes from a computer token. The
 * use cases see only the runs of the agents the caller owns.
 */
export function daemonRoutes(daemon: Daemon): Route[] {
  const routes: Route[] = [
    {
      // Answers { run: null } when no run waits. The daemon asks every few seconds: a take that
      // gives no run changes no run, so it is quiet in the log.
      method: "POST",
      path: "/daemon/runs/take",
      maxBodyBytes: 1024,
      handler: async ({ query, body }, caller) => {
        const input = takeBody.safeParse(body);
        if (!input.success) return { status: 400, body: { error: "The engine report is not one this server reads." } };
        const run = await daemon.take(caller.workspaceId, caller, query.images === "1", reportOf(input.data));
        return { status: 200, body: { run }, quiet: run === null };
      },
    },
    {
      method: "POST",
      path: "/daemon/runs/fail-running",
      handler: async (_input, caller) => ({
        status: 200,
        body: { failed: (await daemon.failRunning(caller.workspaceId, caller)).map(shown) },
      }),
    },
    {
      method: "GET",
      path: "/daemon/runs/:id",
      handler: async ({ params }, caller) => {
        const run = await daemon.read(caller.workspaceId, caller, runPath.parse(params).id);
        return { status: 200, body: shown(run) };
      },
    },
    {
      method: "POST",
      path: "/daemon/runs/:id/fail",
      // Old daemons send terminal output in the body. The server records its own outcome.
      handler: async ({ params }, caller) => ({
        status: 200,
        body: shown(await daemon.fail(caller.workspaceId, caller, runPath.parse(params).id)),
      }),
    },
    {
      // The agent's terminal waits for a human. A new report replaces the one before and its answer.
      method: "PUT",
      path: "/daemon/runs/:id/wait",
      handler: async ({ params, body }, caller) => ({
        status: 200,
        body: shown(await daemon.wait(caller.workspaceId, caller, runPath.parse(params).id, waiting.parse(body))),
      }),
    },
    {
      // The terminal goes on.
      method: "DELETE",
      path: "/daemon/runs/:id/wait",
      handler: async ({ params }, caller) => ({
        status: 200,
        body: shown(await daemon.wait(caller.workspaceId, caller, runPath.parse(params).id, null)),
      }),
    },
  ];
  return routes.map((route) => ({
    ...route,
    handler: (input, caller) => route.handler(input, caller).catch(failure),
  }));
}
