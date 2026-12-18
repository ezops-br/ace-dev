import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { resultDraft, type TakenRequest } from "../../kanban/domain/planning-agent.js";
import { checkDraft, type PlanDraft } from "../../kanban/domain/planning.js";
import { planningDaemonRoutes } from "../../kanban/entrypoints/planning-routes.js";
import { planningResult } from "../domain/planning.js";
import { AceUnreachable, ComputerRemoved } from "../domain/run.js";
import { httpAce } from "./http-ace.js";

async function fixture(t: TestContext, routes: ReturnType<typeof planningDaemonRoutes>) {
  const calls: { path: string; authorization?: string; body: unknown }[] = [];
  let status = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ path: req.url!, authorization: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString()) });
    if (status) { res.writeHead(status).end(); return; }
    const url = new URL(req.url!, "http://127.0.0.1");
    const path = url.pathname.slice(4);
    const route = routes.find((r) => r.path === path.replace(/\/\d+\//, "/:id/"))!;
    const reply = await route.handler({ body: calls.at(-1)!.body, query: Object.fromEntries(url.searchParams), params: { id: path.split("/")[3]! } },
      { kind: "human", userId: 7, name: "Owner", role: "owner", workspaceId: 6, computerId: 2, computerName: "Local", runId: null });
    res.writeHead(reply.status, { "content-type": "application/json" }).end(JSON.stringify(reply.body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { calls, origin, api: httpAce(origin, "computer"), respond: (code: number) => { status = code; } };
}

const claimToken = "32000000-0000-4000-8000-000000000007";
const chat: TakenRequest = {
  id: 3, claimToken, agent: { id: 9, name: "Owner agent" }, kind: "chat",
  turns: [{ role: "user", text: "Discuss export" }], brief: null, draft: null, revision: null, taskKey: null,
};

test("the real HTTP adapter accepts both server chat shapes, replies with text only and uses the same computer token", async (t) => {
  const scope = { title: "Export", overview: "Reviewed scope", assumptions: [], tasks: [] };
  const roomChat: TakenRequest = { ...chat, id: 4, brief: "Approved brief", draft: scope };
  const requests = [chat, roomChat];
  const { api, calls, respond } = await fixture(t, planningDaemonRoutes({
    agents: async () => [], take: async (_computer, available) => available ? requests.shift() ?? null : null,
    renew: async () => {}, complete: async () => {}, fail: async () => {},
  }));
  for (const original of [chat, roomChat]) {
    const claim = await api.takePlanning(true);
    assert.deepEqual(claim, original);
    assert.equal(await api.renewPlanning(claim!), "accepted");
    const result = planningResult(claim!, "A real final text", () => { throw new Error(); });
    assert.equal(await api.finishPlanning(claim!, result), "accepted");
    assert.deepEqual(calls.slice(-3).map((c) => [c.path, c.body]), [
      ["/api/daemon/planning/take?graph=1&images=1&subscriptionPlanning=1", {}], [`/api/daemon/planning/${original.id}/renew`, { claimToken }],
      [`/api/daemon/planning/${original.id}/complete`, { claimToken, text: "A real final text" }],
    ]);
  }
  await api.takePlanning(false);
  assert.deepEqual(calls.at(-1)?.body, { available: false });
  assert.ok(calls.every((c) => c.authorization === "Bearer computer"));
  const claim = { ...chat, kind: "chat", revision: null, taskKey: null } as const;
  for (const status of [403, 404, 409]) { respond(status); assert.equal(await api.renewPlanning(claim), "lost"); }
  respond(400);
  assert.equal(await api.finishPlanning(claim, { text: "invalid" }), "invalid");
  respond(409);
  assert.equal(await api.finishPlanning(claim, { reason: "interrupted" }), "lost");
  assert.deepEqual(calls.at(-1)?.body, { claimToken, reason: "interrupted" });
  for (const status of [403, 404]) { respond(status); assert.equal(await api.takePlanning(true), null); }
  respond(401);
  await assert.rejects(api.takePlanning(true), ComputerRemoved);
  respond(503);
  await assert.rejects(api.takePlanning(true), AceUnreachable);
});

test("negotiated claims preserve the graph for targeted refinement and accept full proposals with resolved UUIDs", async (t) => {
  const a = "10000000-0000-4000-8000-000000000001";
  const b = "20000000-0000-4000-8000-000000000002";
  const phase = "30000000-0000-4000-8000-000000000003";
  const saved: PlanDraft = {
    title: "Export", overview: "Before\n```mermaid\nflowchart LR\n A --> B\n```\nAfter", assumptions: [],
    phases: [{ id: phase, label: "Delivery" }], tasks: [
      { key: a, title: "Build", description: "Code", phaseId: phase },
      { key: b, title: "Check", description: "Check export", phaseId: phase, dependsOn: [a] },
    ],
  };
  const request: TakenRequest = { ...chat, draft: saved, brief: "Export", revision: 4, kind: "refine", taskKey: b };
  const snapshot = { id: 1, projectId: 2, revision: 4, title: "Export", status: "draft",
    updatedAt: "now", visibility: "project", access: "creator" } as const;
  const proposals: PlanDraft[] = [];
  const { api, origin, calls } = await fixture(t, planningDaemonRoutes({
    agents: async () => [], take: async () => structuredClone(request), renew: async () => {}, fail: async () => {},
    complete: async (_computer, _id, _token, result) => {
      const proposed = resultDraft(request.kind, result, saved, request.taskKey)!;
      checkDraft(snapshot, request.revision!, proposed);
      proposals.push(proposed);
    },
  }));
  const older = await fetch(origin + "/api/daemon/planning/take?subscriptionPlanning=1", { method: "POST",
    headers: { authorization: "Bearer computer", "content-type": "application/json" }, body: "{}" });
  const flat = (await older.json()).request.draft;
  assert.equal(flat.phases, undefined);
  assert.deepEqual(flat.tasks[1], { key: b, title: "Check", description: "Check export" });
  const claim = (await api.takePlanning(true))!;
  assert.deepEqual(claim.draft, saved);
  const result = planningResult(claim, JSON.stringify({
    text: "Please review.", task: { key: b, title: "Check headers", description: "Read the CSV headers." },
  }), () => { throw new Error("A text refinement does not allocate a key"); });
  assert.equal(await api.finishPlanning(claim, result), "accepted");
  assert.deepEqual(calls.at(-1)?.body, { claimToken, ...result });
  assert.deepEqual(proposals, [{ ...saved, tasks: [saved.tasks[0], { ...saved.tasks[1], ...result.task }] }]);
  assert.equal(saved.tasks[1]!.title, "Check");

  request.kind = "plan";
  request.taskKey = null;
  const full = (await api.takePlanning(true))!;
  for (const dependencies of [[a], [b, b], [b]]) {
    // Self, duplicate and cycle each reach the same authoritative graph check as a creator save.
    const bad = { ...saved, tasks: [{ ...saved.tasks[0], dependsOn: dependencies }, saved.tasks[1]] };
    const output = planningResult(full, JSON.stringify({ text: "Fixture", draft: bad }), () => a);
    assert.equal(await api.finishPlanning(full, output), "invalid");
  }
  assert.equal(proposals.length, 1);

  const newPhase = "40000000-0000-4000-8000-000000000004";
  const newTask = "50000000-0000-4000-8000-000000000005";
  const ids = [newPhase, newTask];
  const added = { title: "Preview", description: "Inspect a sample CSV." };
  const proposal = {
    ...saved, phases: [...saved.phases!, { id: "new:validation", label: "Validation" }],
    tasks: [saved.tasks[0], { ...saved.tasks[1], dependsOn: [a, "new:preview"] },
      { key: "new:preview", ...added, phaseId: "new:validation" }],
  };
  const output = planningResult(full, JSON.stringify({ text: "Review the preview step.", draft: proposal }), () => ids.shift()!);
  assert.equal(await api.finishPlanning(full, output), "accepted");
  assert.doesNotMatch(JSON.stringify(calls.at(-1)?.body), /new:/);
  assert.deepEqual(proposals[1], {
    ...saved, phases: [...saved.phases!, { id: newPhase, label: "Validation" }],
    tasks: [saved.tasks[0], { ...saved.tasks[1], dependsOn: [a, newTask] }, { key: newTask, ...added, phaseId: newPhase }],
  });
});
