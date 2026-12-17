import assert from "node:assert/strict";
import { test } from "node:test";
import type { Caller } from "../../identity/domain/caller.js";
import type { FixTickets } from "../application/fix-ticket.js";
import { Forbidden, NotFound } from "../domain/errors.js";
import { fixTicketRoutes } from "./fix-ticket-routes.js";

const caller: Caller = {
  userId: 1, name: "Mario", kind: "human", workspaceId: 7, role: "member",
  runId: null, computerName: null, computerId: null,
};
const route = (routes: ReturnType<typeof fixTicketRoutes>) =>
  routes.find((one) => one.method === "POST" && one.path === "/cards/:id/fix")!;
const post = (routes: ReturnType<typeof fixTicketRoutes>, body: unknown, id = "412") =>
  route(routes).handler({ params: { id }, query: {}, body }, caller);

test("the create route passes the caller, the author and the typed words to one use case", async () => {
  const seen: unknown[] = [];
  const routes = fixTicketRoutes({
    create: async (...args: unknown[]) => (seen.push(args), "card"),
  } as unknown as FixTickets);
  assert.deepEqual(await post(routes, { workflowId: 77, title: "Fix it", description: "Why" }), { status: 201, body: "card" });
  // A real Actions run id is larger than a database id.
  assert.deepEqual(await post(routes, { workflowId: 12_345_678_901, title: "Fix it" }), { status: 201, body: "card" });
  assert.deepEqual(seen, [
    [7, caller, { id: 1, name: "Mario", kind: "human" }, 412, { workflowId: 77, title: "Fix it", description: "Why" }],
    [7, caller, { id: 1, name: "Mario", kind: "human" }, 412, { workflowId: 12_345_678_901, title: "Fix it" }],
  ]);
  assert.equal((await post(routes, { workflowId: 77 })).status, 400);
  assert.equal((await post(routes, { workflowId: "x", title: "T" })).status, 400);
  assert.equal((await post(routes, { title: "T" })).status, 400);
  assert.equal((await post(routes, { workflowId: 1, title: "T" }, "x")).status, 400);
});

test("a refusal keeps the same 403 and 404 mapping as the card routes", async () => {
  const refusing = (error: unknown) => fixTicketRoutes({
    create: async () => Promise.reject(error),
  } as unknown as FixTickets);
  assert.deepEqual(
    await post(refusing(new NotFound("Card 412 not found.")), { workflowId: 1, title: "T" }),
    { status: 404, body: { error: "Card 412 not found." } },
  );
  assert.deepEqual(
    await post(refusing(new Forbidden("No.")), { workflowId: 1, title: "T" }),
    { status: 403, body: { error: "No." } },
  );
});
