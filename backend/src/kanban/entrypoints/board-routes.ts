import { z } from "zod";
import type { Route } from "../../identity/entrypoints/http.js";
import type { board } from "../application/board.js";
import { failure } from "./routes.js";

const id = z.coerce.number().int().positive().max(2 ** 31 - 1);
const newLabel = z.object({ name: z.string() });
const labelSet = z.object({ labelIds: z.array(z.number().int().positive().max(2 ** 31 - 1)) });
const column = z.enum(["backlog", "todo"]);
const move = z.object({ cardId: id, anchorId: id, side: z.enum(["before", "after"]) });
const review = z.object({ occurrence: id, decision: z.enum(["approve", "request_changes"]), reason: z.string(), image: z.string().optional() });

export function boardRoutes(actions: ReturnType<typeof board>): Route[] {
  const routes: Route[] = [
    {
      method: "GET", path: "/projects/:p/labels",
      handler: async ({ params }, caller) => ({
        status: 200, body: await actions.labels(caller.workspaceId, id.parse(params.p)),
      }),
    },
    {
      method: "POST", path: "/projects/:p/labels",
      handler: async ({ params, body }, caller) => ({
        status: 201, body: await actions.createLabel(caller.workspaceId, id.parse(params.p), newLabel.parse(body).name),
      }),
    },
    {
      method: "PUT", path: "/cards/:id/labels",
      handler: async ({ params, body }, caller) => {
        await actions.setLabels(caller.workspaceId, id.parse(params.id), labelSet.parse(body).labelIds);
        return { status: 204 };
      },
    },
    {
      method: "PUT", path: "/projects/:p/columns/:column/order",
      handler: async ({ params, body }, caller) => {
        await actions.order(caller.workspaceId, id.parse(params.p), column.parse(params.column), move.parse(body));
        return { status: 204 };
      },
    },
    {
      method: "GET", path: "/cards/:id/reviews",
      handler: async ({ params }, caller) => ({
        status: 200, body: await actions.reviews(caller.workspaceId, id.parse(params.id)),
      }),
    },
    {
      method: "GET", path: "/cards/:id/reviews/:occurrence/image",
      handler: async ({ params }, caller) => ({
        status: 200, body: await actions.reviewImage(caller.workspaceId, id.parse(params.id), id.parse(params.occurrence)),
      }),
    },
    {
      method: "POST", path: "/cards/:id/reviews", maxBodyBytes: 2 * 1024 * 1024,
      handler: async ({ body, params }, caller) => ({
        status: 200, body: await actions.review(caller.workspaceId, id.parse(params.id), caller, review.parse(body)),
      }),
    },
  ];
  return routes.map(route => ({ ...route, handler: (input, caller) => route.handler(input, caller).catch(failure) }));
}
