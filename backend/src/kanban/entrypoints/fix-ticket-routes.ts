import { z } from "zod";
import type { Route } from "../../identity/entrypoints/http.js";
import type { FixTickets } from "../application/fix-ticket.js";
import { failure } from "./routes.js";

const id = z.coerce.number().int().min(1).max(2 ** 31 - 1);
// A GitHub Actions run id is not a database id: it is larger than 2^31, and still a safe integer.
const runId = z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
// The failed workflow run the human picked, and the words they edited.
const newFixTicket = z.object({ workflowId: runId, title: z.string(), description: z.string().optional() });

/**
 * The create route of a fix ticket (step 30), mounted beside `kanbanRoutes` so that the card routes
 * and the other steps' callers keep their signatures. The dialog's words come in the pipeline
 * answer; only this route reads the run again. A refusal is mapped by `failure`, the same way as
 * the card routes; the caller's workspace comes from the session, and the use case applies the
 * workspace wall.
 */
export function fixTicketRoutes(fixTickets: FixTickets): Route[] {
  const routes: Route[] = [
    {
      // The card and the comment on the card it came from are written in one step.
      method: "POST",
      path: "/cards/:id/fix",
      handler: async ({ params, body }, caller) => ({
        status: 201,
        body: await fixTickets.create(
          caller.workspaceId,
          caller,
          { id: caller.userId, name: caller.name, kind: caller.kind },
          id.parse(params.id),
          newFixTicket.parse(body),
        ),
      }),
    },
  ];
  return routes.map((route) => ({
    ...route,
    handler: (input, caller) => route.handler(input, caller).catch(failure),
  }));
}
