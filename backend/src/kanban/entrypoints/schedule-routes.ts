import { z } from "zod";
import type { Route } from "../../identity/entrypoints/http.js";
import type { Schedules } from "../application/schedules.js";
import { failure } from "./routes.js";

const id = z.coerce.number().int().min(1).max(2 ** 31 - 1);
const input = z.object({
  agentId: id, title: z.string(), brief: z.string(), days: z.array(z.number()),
  at: z.string(), timeZone: z.string(),
});

export function scheduleRoutes(schedules: Schedules): Route[] {
  const routes: Route[] = [
    {
      method: "GET", path: "/projects/:p/schedules",
      handler: async ({ params }, caller) => ({
        status: 200, body: await schedules.list(caller.workspaceId, caller, id.parse(params.p)),
      }),
    },
    {
      method: "POST", path: "/projects/:p/schedules",
      handler: async ({ params, body }, caller) => ({
        status: 201, body: await schedules.create(caller.workspaceId, caller, id.parse(params.p), input.parse(body)),
      }),
    },
    {
      method: "PATCH", path: "/schedules/:id",
      handler: async ({ params, body }, caller) => ({
        status: 200, body: await schedules.change(caller.workspaceId, caller, id.parse(params.id),
          z.union([z.strictObject({ enabled: z.boolean() }), input.strict()]).parse(body)),
      }),
    },
    {
      method: "POST", path: "/schedules/:id/fire",
      handler: async ({ params, body }, caller) => {
        z.strictObject({}).parse(body ?? {});
        return { status: 200, body: await schedules.fireNow(caller.workspaceId, caller, id.parse(params.id)) };
      },
    },
    {
      method: "DELETE", path: "/schedules/:id",
      handler: async ({ params }, caller) => {
        await schedules.remove(caller.workspaceId, caller, id.parse(params.id));
        return { status: 204 };
      },
    },
  ];
  return routes.map(route => ({ ...route, handler: (input, caller) => route.handler(input, caller).catch(failure) }));
}
