import { z } from "zod";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import type { Reply, Route } from "../../identity/entrypoints/http.js";
import type { Planning } from "../application/planning.js";
import type { PlanningAssistance } from "../application/planning-assistance.js";
import { ownComputer } from "../domain/planning-agent.js";
import { personalWorkspace, PlanningConflict, type PlanningOwner } from "../domain/planning.js";
import { failure } from "./routes.js";

const integer = z.number().int().positive().max(2 ** 31 - 1);
const pathId = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(integer);
const uuid = z.uuid().transform((value) => value.toLowerCase());
// PostgreSQL text and jsonb require Unicode scalar values and cannot store U+0000.
const text = z.string().refine((value) => !/[\u0000\uD800-\uDFFF]/u.test(value));
const turn = z.strictObject({ clientRequestId: uuid, text, agentId: integer.nullable(), computerId: integer.nullable() });
const retry = z.strictObject({ clientRequestId: uuid, agentId: integer, computerId: integer });
const planTurn = turn.extend({
  kind: z.enum(["chat", "plan", "refine"]),
  revision: integer.optional(),
  taskKey: uuid.optional(),
});
const newPlan = turn.extend({ shareScope: z.literal(true) });
const chatTurn = turn.extend({ image: z.string().optional() });
const opening = chatTurn.extend({ projectId: integer.nullable().optional() });
const destination = z.strictObject({ projectId: integer, brief: text });
const version = z.strictObject({ revision: integer });
const taskText = z.strictObject({ key: uuid, title: text, description: text });
const task = taskText.extend({ phaseId: uuid.nullable().optional(), dependsOn: z.array(uuid).optional() });
const phase = z.strictObject({ id: uuid, label: text });
export const planningDraftInput = z.strictObject({
  title: text,
  overview: text,
  assumptions: z.array(text),
  phases: z.array(phase).optional(),
  tasks: z.array(task),
});
const edit = version.extend(planningDraftInput.shape);
const share = edit.extend({ brief: text });

type PersonalRoute = Omit<Route, "handler"> & {
  handler(input: Parameters<Route["handler"]>[0], owner: PlanningOwner): Promise<Reply>;
};

async function showRoom(room: Promise<unknown>, status = 200): Promise<Reply> {
  return { status, body: await room };
}

/** Browser sessions enter these routes through identity's workspace membership check. */
export function planningRoutes(planning: Planning, assistance: PlanningAssistance): Route[] {
  const rooms = "/projects/:p/plans";
  const detail = rooms + "/:id";
  const guest = detail + "/guest-link";
  const routes: PersonalRoute[] = [
    {
      method: "GET", path: guest,
      handler: ({ params }, owner) => showRoom(planning.guestLink(owner, pathId.parse(params.p), pathId.parse(params.id))),
    },
    {
      method: "POST", path: guest,
      handler: ({ params, body }, owner) => showRoom(planning.createGuestLink(
        owner, pathId.parse(params.p), pathId.parse(params.id), version.parse(body).revision,
      )),
    },
    {
      method: "DELETE", path: guest,
      handler: async ({ params, body }, owner) => {
        const { token } = z.strictObject({ token: uuid }).parse(body);
        await planning.revokeGuestLink(owner, pathId.parse(params.p), pathId.parse(params.id), token);
        return { status: 204 };
      },
    },
    { method: "GET", path: "/planning/agents", handler: (_, owner) => showRoom(assistance.agents(owner)) },
    {
      method: "GET",
      path: "/conversations",
      handler: async (_, owner) => ({ status: 200, body: await planning.conversations(owner) }),
    },
    {
      method: "POST", maxBodyBytes: 2 * 1024 * 1024,
      path: "/conversations",
      handler: async ({ body }, owner) => {
        const { projectId, ...first } = opening.parse(body);
        return showRoom(planning.createConversation(owner, projectId ?? null, first), 201);
      },
    },
    {
      method: "GET",
      path: "/conversations/:id",
      handler: async ({ params }, owner) => showRoom(planning.conversation(owner, pathId.parse(params.id))),
    },
    {
      method: "GET", path: "/conversations/:id/turns/:turnId/image",
      handler: async ({ params }, owner) => showRoom(planning.conversationImage(owner, pathId.parse(params.id), pathId.parse(params.turnId))),
    },
    {
      method: "POST", maxBodyBytes: 2 * 1024 * 1024,
      path: "/conversations/:id/turns",
      handler: async ({ params, body }, owner) =>
        showRoom(planning.addConversationTurn(owner, pathId.parse(params.id), chatTurn.parse(body))),
    },
    {
      method: "POST",
      path: "/conversations/:id/plan",
      handler: async ({ params, body }, owner) => {
        const { projectId, brief } = destination.parse(body);
        return showRoom(planning.handoff(owner, pathId.parse(params.id), projectId, brief));
      },
    },
    {
      method: "POST",
      path: "/conversations/:id/turns/:turnId/retry",
      handler: async ({ params, body }, owner) =>
        showRoom(planning.retryConversationTurn(owner, pathId.parse(params.id), pathId.parse(params.turnId), retry.parse(body))),
    },
    {
      method: "GET",
      path: "/plans",
      handler: async (_, owner) => ({ status: 200, body: await planning.plans(owner) }),
    },
    {
      method: "GET",
      path: rooms,
      handler: async ({ params }, owner) => ({ status: 200, body: await planning.plans(owner, pathId.parse(params.p)) }),
    },
    {
      method: "POST",
      path: rooms,
      handler: async ({ params, body }, owner) =>
        showRoom(planning.createPlan(owner, pathId.parse(params.p), newPlan.parse(body)), 201),
    },
    {
      method: "GET",
      path: detail,
      handler: async ({ params }, owner) => showRoom(planning.plan(owner, pathId.parse(params.p), pathId.parse(params.id))),
    },
    {
      method: "PATCH",
      path: detail,
      handler: async ({ params, body }, owner) => {
        const { revision, ...draft } = edit.parse(body);
        return showRoom(planning.save(owner, pathId.parse(params.p), pathId.parse(params.id), revision, draft));
      },
    },
    {
      method: "POST",
      path: detail + "/turns",
      handler: async ({ params, body }, owner) =>
        showRoom(planning.addPlanTurn(owner, pathId.parse(params.p), pathId.parse(params.id), planTurn.parse(body))),
    },
    {
      method: "POST",
      path: detail + "/turns/:turnId/retry",
      handler: async ({ params, body }, owner) =>
        showRoom(
          planning.retryPlanTurn(
            owner,
            pathId.parse(params.p),
            pathId.parse(params.id),
            pathId.parse(params.turnId),
            retry.parse(body),
          ),
        ),
    },
    {
      method: "POST",
      path: detail + "/share",
      handler: async ({ params, body }, owner) => {
        const { brief, revision, ...scope } = share.parse(body);
        return showRoom(planning.share(owner, pathId.parse(params.p), pathId.parse(params.id), revision, brief, scope));
      },
    },
    {
      method: "POST",
      path: detail + "/publish",
      handler: async ({ params, body }, owner) =>
        showRoom(planning.publish(owner, pathId.parse(params.p), pathId.parse(params.id), version.parse(body).revision)),
    },
  ];
  return routes.map((route) => ({
    ...route,
    async handler(input, caller) {
      try {
        return await route.handler(input, personalWorkspace(caller));
      } catch (error) {
        return planningFailure(error);
      }
    },
  }));
}

function planningFailure(error: unknown): Reply {
  // A validation error can include submitted field names. Never put private content into request logs.
  if (error instanceof z.ZodError) return { status: 400, body: { error: "Invalid chat or plan input." } };
  if (error instanceof PlanningConflict) return { status: 409, body: { error: error.message } };
  return failure(error);
}

/** The link fragment travels only in this header. Never include it in the URL or request logs. */
export function readGuestPlan(planning: Planning) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    const bearer = /^Bearer ([a-f0-9-]{36})$/i.exec(req.headers.authorization ?? "");
    const token = uuid.safeParse(bearer?.[1]);
    const scope = req.method === "GET" && token.success ? await planning.guestSnapshot(token.data) : null;
    if (!scope) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(scope));
  };
}

export function planningDaemonRoutes(assistance: PlanningAssistance, enabled = true): Route[] {
  const base = "/daemon/planning";
  const claim = z.strictObject({ claimToken: uuid });
  const take = z.strictObject({ available: z.boolean().optional() });
  const complete = claim.extend({ text, draft: planningDraftInput.optional(), task: taskText.optional() });
  const failed = claim.extend({ reason: z.enum(["agent_failed", "invalid_output", "timeout", "interrupted"]) });
  const routes: Route[] = [
    {
      method: "POST",
      path: base + "/take",
      handler: async ({ body, query }, caller) => {
        const computer = ownComputer(caller);
        const available = take.parse(body ?? {}).available ?? true;
        const acceptsPlanning = enabled && query.subscriptionPlanning === "1";
        const request = await assistance.take(computer, acceptsPlanning ? available : null, query.images === "1");
        // A v3 daemon validates its flat claim strictly. It may still refine text on a structured plan.
        if (request?.draft && query.graph !== "1") {
          const { title, overview, assumptions, tasks } = request.draft;
          request.draft = {
            title,
            overview,
            assumptions,
            tasks: tasks.map(({ key, title, description }) => ({ key, title, description })),
          };
        }
        return { status: 200, body: { request }, quiet: !request };
      },
    },
    {
      method: "POST",
      path: base + "/:id/renew",
      handler: async ({ params, body }, caller) => {
        await assistance.renew(ownComputer(caller), pathId.parse(params.id), claim.parse(body).claimToken);
        return { status: 204, quiet: true };
      },
    },
    {
      method: "POST",
      path: base + "/:id/complete",
      handler: async ({ params, body }, caller) => {
        const { claimToken, ...result } = complete.parse(body);
        const digest = createHash("sha256").update(JSON.stringify(result)).digest("hex");
        await assistance.complete(ownComputer(caller), pathId.parse(params.id), claimToken, result, digest);
        return { status: 204 };
      },
    },
    {
      method: "POST",
      path: base + "/:id/fail",
      handler: async ({ params, body }, caller) => {
        const { claimToken, reason } = failed.parse(body);
        await assistance.fail(ownComputer(caller), pathId.parse(params.id), claimToken, reason);
        return { status: 204 };
      },
    },
  ];
  return routes.map((route) => ({ ...route, handler: (input, caller) => route.handler(input, caller).catch(planningFailure) }));
}
