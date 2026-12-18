import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Caller } from "../../identity/domain/caller.js";
import { mcpOverHttp } from "../../mcp/wiring.js";
import type { PlanningMcp } from "../application/planning-mcp.js";
import { Forbidden } from "../domain/errors.js";
import { PlanningConflict, type PublicPlan } from "../domain/planning.js";
import { planningTools } from "./planning-tools.js";

const agent: Caller = { userId: 5, name: "Owner's agent", workspaceId: 8, role: "member", kind: "agent",
  runId: null, computerId: null, computerName: null };
const phase = "10000000-0000-4000-8000-000000000001";
const build = "20000000-0000-4000-8000-000000000002";
const verify = "30000000-0000-4000-8000-000000000003";
const clientRequestId = "40000000-0000-4000-8000-000000000004";
const draft = { title: "Export", overview: "Reviewed overview", assumptions: [],
  phases: [{ id: phase, label: "Delivery" }], tasks: [
    { key: build, title: "Build", description: "Build the export.", phaseId: phase },
    { key: verify, title: "Verify", description: "Inspect the result.", dependsOn: [build] },
  ] };
const plan: PublicPlan = { ...draft, id: 16, projectId: 7, revision: 3, status: "draft",
  access: "reader", visibility: "project", updatedAt: "2026-11-23T00:00:00Z", brief: "Public brief", cardIds: [] };
const widerRecord = { ...plan, sourceConversationId: 96, sourceTurns: ["private source"], turns: ["private proposal"] };
const web = "https://board.example.test";
const link = web + "/w/8/p/7/planning/16";

function app(overrides: Partial<PlanningMcp> = {}): PlanningMcp {
  return {
    list: async () => [widerRecord], read: async () => widerRecord,
    createIntake: async () => ({ planId: 17, projectId: 7, revision: 1, visibility: "private" }),
    propose: async () => ({ planId: 16, projectId: 7, revision: 3, proposalId: 21 }),
    ...overrides,
  };
}

async function sdk(t: TestContext, cases: PlanningMcp) {
  const handle = mcpOverHttp(planningTools(cases, web), "ACE fixture", async (token) => {
    if (token === "personal") return agent;
    if (token === "card") return { ...agent, runId: 42 };
    return null;
  });
  const server = createServer(handle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
  const clients: Client[] = [];
  t.after(async () => {
    await Promise.all(clients.map((client) => client.close()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return async (token: string) => {
    const client = new Client({ name: "fixture", version: "1" });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: "Bearer " + token } } }));
    return client;
  };
}

function toolText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const item = result.content as { type: string; text: string }[];
  assert.equal(item.length, 1);
  assert.equal(item[0]!.type, "text");
  return item[0]!.text;
}

test("SDK discovery and read return the signed-in canonical room and reviewed graph, omitting creator records", async (t) => {
  const seen: unknown[] = [];
  const connect = await sdk(t, app({
    list: async (caller, project) => {
      seen.push([caller, project]);
      return [widerRecord, { ...widerRecord, id: 17, visibility: "private", access: "creator" }];
    },
    read: async (caller, project, id) => {
      seen.push([caller, project, id]);
      return id === 17 ? { ...widerRecord, id, visibility: "private", access: "creator" } : widerRecord;
    },
  }));
  const client = await connect("personal");
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name), [
    "planning_list_plans", "planning_read_plan", "planning_create_intake", "planning_propose_scope",
  ]);
  const listed = await client.callTool({ name: "planning_list_plans", arguments: { projectId: 7 } });
  const rows = JSON.parse(toolText(listed));
  assert.deepEqual(rows, [{ id: 16, projectId: 7, title: plan.title, revision: 3, status: "draft",
    updatedAt: plan.updatedAt, visibility: "project", access: "reader", roomUrl: link }]);
  const read = await client.callTool({ name: "planning_read_plan", arguments: { projectId: 7, planId: 16 } });
  assert.deepEqual(JSON.parse(toolText(read)), { ...plan, roomUrl: link });
  assert.deepEqual(seen, [[agent, 7], [agent, 7, 16]]);
  const privateRead = await client.callTool({ name: "planning_read_plan", arguments: { projectId: 7, planId: 17 } });
  assert.equal(privateRead.isError, true);
  assert.doesNotMatch(toolText(privateRead), /private source|private proposal|Public brief/);
});

test("SDK writes use strict reviewed inputs and return only revision-bound receipts on the browser origin", async (t) => {
  const forwarded: unknown[] = [];
  const client = await (await sdk(t, app({
    createIntake: async (caller, input) => {
      forwarded.push([caller, input]);
      return { planId: 17, projectId: 7, revision: 1, visibility: "private", turns: ["private source"] };
    },
    propose: async (caller, input) => {
      forwarded.push([caller, input]);
      return { planId: 16, projectId: 7, revision: 3, proposalId: 21, draft, sourceTurns: ["private source"] };
    },
  })))("personal");
  const intake = { projectId: 7, clientRequestId, brief: "Keep\nthis brief.", audience: "creator_private" };
  const proposal = { projectId: 7, planId: 16, revision: 3, clientRequestId, summary: "Review the phases.", draft };
  const invoke = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
  assert.deepEqual(JSON.parse(toolText(await invoke("planning_create_intake", intake))), {
    planId: 17, projectId: 7, revision: 1, visibility: "private", roomUrl: web + "/w/8/p/7/planning/17",
  });
  assert.deepEqual(JSON.parse(toolText(await invoke("planning_propose_scope", proposal))), {
    planId: 16, projectId: 7, revision: 3, proposalId: 21, roomUrl: link,
  });
  for (const invalid of [{ ...intake, audience: "public" }, { ...intake, brief: " " }, { ...intake, clientRequestId: "wrong" }]) {
    assert.equal((await invoke("planning_create_intake", invalid)).isError, true);
  }
  for (const invalid of [{ ...proposal, revision: 0 }, { ...proposal, draft: { ...draft, sourceTurns: [] } },
    { ...proposal, draft: { ...draft, tasks: [{ key: "new:alias", title: "Invalid", description: "" }] } }]) {
    assert.equal((await invoke("planning_propose_scope", invalid)).isError, true);
  }
  assert.deepEqual(forwarded, [[agent, intake], [agent, proposal]]);
});

test("SDK intake carries a strict optional draft and summary and returns the private proposal receipt", async (t) => {
  const forwarded: unknown[] = [];
  const client = await (await sdk(t, app({
    createIntake: async (caller, input) => {
      forwarded.push([caller, input]);
      return { planId: 17, projectId: 7, revision: 1, visibility: "private", proposalId: 30, turns: ["private source"] };
    },
  })))("personal");
  const intake = { projectId: 7, clientRequestId, brief: "Reset passwords.", audience: "creator_private",
    summary: "Open question: which DEV?", draft };
  const result = await client.callTool({ name: "planning_create_intake", arguments: intake });
  assert.deepEqual(JSON.parse(toolText(result)), {
    planId: 17, projectId: 7, revision: 1, visibility: "private", proposalId: 30, roomUrl: web + "/w/8/p/7/planning/17",
  });
  for (const invalid of [
    { ...intake, summary: " " },
    { ...intake, draft: { ...draft, sourceTurns: [] } },
    { ...intake, draft: { ...draft, tasks: [{ key: "new:alias", title: "Invalid", description: "" }] } },
  ]) assert.equal((await client.callTool({ name: "planning_create_intake", arguments: invalid })).isError, true);
  assert.deepEqual(forwarded, [[agent, intake]]);
});

test("MCP passes the true token principal on every call and keeps unexpected storage errors out of the result", async (t) => {
  let runId: number | null = null;
  const connect = await sdk(t, app({
    list: async (who) => { runId = who.runId; throw new Forbidden("A personal agent is required."); },
    read: async () => { throw new Error("private storage row"); },
    propose: async () => { throw new PlanningConflict("The saved revision changed."); },
  }));
  await assert.rejects(connect("revoked"));
  const card = await connect("card");
  const refused = await card.callTool({ name: "planning_list_plans", arguments: { projectId: 7 } });
  assert.equal(refused.isError, true);
  assert.match(toolText(refused), /personal agent/);
  assert.equal(runId, 42);
  const personal = await connect("personal");
  const failed = await personal.callTool({ name: "planning_read_plan", arguments: { projectId: 7, planId: 16 } });
  assert.equal(failed.isError, true);
  assert.doesNotMatch(toolText(failed), /private storage row/);
  const stale = await personal.callTool({ name: "planning_propose_scope", arguments: {
    projectId: 7, planId: 16, revision: 3, clientRequestId, summary: "Review", draft,
  } });
  assert.equal(stale.isError, true);
  assert.match(toolText(stale), /revision changed/);
});
