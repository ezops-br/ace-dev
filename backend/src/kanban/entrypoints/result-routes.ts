import { z } from "zod";
import type { Route } from "../../identity/entrypoints/http.js";
import type { projectResults } from "../application/results.js";
import { failure } from "./routes.js";

const int = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.number().int().max(2147483647));
export function resultRoutes(app: ReturnType<typeof projectResults>): Route[] {
  const base = "/projects/:p/results",
    detail = base + "/:id";
  const routes: Route[] = [
    {
      method: "GET",
      path: base,
      handler: async ({ params }, caller) => ({ status: 200, body: await app.list(caller, int.parse(params.p)) }),
    },
    {
      method: "POST",
      path: base + "/pull-request",
      handler: async ({ params, body }, caller) => ({
        status: 200,
        body: await app.pull(
          caller,
          int.parse(params.p),
          z.strictObject({ url: z.string().max(2048) }).parse(body).url,
        ),
      }),
    },
    {
      method: "POST",
      path: base + "/deployment",
      handler: async ({ params, body }, caller) => ({
        status: 200,
        body: await app.deployment(
          caller,
          int.parse(params.p),
          z.strictObject({ repo: z.string().max(200) }).parse(body).repo,
        ),
      }),
    },
    {
      method: "GET",
      path: detail,
      handler: async ({ params }, caller) => ({
        status: 200,
        body: await app.read(caller, int.parse(params.p), int.parse(params.id)),
      }),
    },
    {
      method: "POST",
      path: detail + "/discussion",
      handler: async ({ params }, caller) => ({
        status: 200,
        body: await app.discuss(caller, int.parse(params.p), int.parse(params.id)),
      }),
    },
    {
      method: "POST",
      path: detail + "/card",
      handler: async ({ params, body }, caller) => {
        const fields = z
          .strictObject({ title: z.string().max(1000), description: z.string().max(100000).default("") })
          .parse(body);
        return {
          status: 200,
          body: await app.card(caller, int.parse(params.p), int.parse(params.id), fields.title, fields.description),
        };
      },
    },
  ];
  return routes.map((route) => ({ ...route, handler: (input, caller) => route.handler(input, caller).catch(failure) }));
}
