import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { draftScope, type Plan, type PlanDraft, type PublicPlan } from "../domain/planning.js";
import { planningServer, postgresTest } from "./testing/planning-server.js";

type Fixture = Awaited<ReturnType<typeof planningServer>>;

/** MCP clients over the real HTTP endpoint, and personal agents with owner-issued tokens. */
function mcpAgents(t: TestContext, fixture: Fixture) {
  const { request, expect } = fixture;
  const endpoint = () => new URL("/mcp", fixture.url);
  async function client(token: string) {
    const sdk = new Client({ name: "planning-integration-test", version: "1.0" });
    await sdk.connect(
      new StreamableHTTPClientTransport(endpoint(), { requestInit: { headers: { authorization: "Bearer " + token } } }),
    );
    t.after(() => sdk.close());
    const result = (name: string, args: Record<string, unknown>) => sdk.callTool({ name, arguments: args });
    return {
      sdk,
      async call<T>(name: string, args: Record<string, unknown>): Promise<T> {
        const reply = CallToolResultSchema.parse(await result(name, args));
        const item = reply.content[0];
        assert.ok(item?.type === "text");
        assert.ok(!reply.isError, item.text);
        return JSON.parse(item.text) as T;
      },
      async denied(name: string, args: Record<string, unknown>) {
        const reply = await result(name, args);
        assert.equal(reply.isError, true);
      },
    };
  }
  async function personal(name: string, cookie: string, workspace: number) {
    const agent = await expect<{ id: number }>(201, request("POST", "/agents", { name, start: "hand" }, cookie, workspace));
    const { token, id } = await expect<{ token: string; id: number }>(
      201,
      request("POST", "/agents/" + agent.id + "/tokens", {}, cookie, workspace),
    );
    return { ...await client(token), token, tokenId: id, agentId: agent.id };
  }
  return { endpoint, client, personal };
}

test(
  "owner-issued MCP tokens submit private intake and exact-revision proposals with durable receipts and project-only reads",
  postgresTest,
  async (t) => {
    const fixture = await planningServer(t);
    const { db, w, other, mario, peer, outsider, request, expect, counts } = fixture;
    const project = async (cookie: string, ws: number) =>
      (await expect<{ id: number }>(201, request("POST", "/projects", { name: "Planning" }, cookie, ws))).id;
    const p = await project(mario.cookie, w), abroad = await project(outsider.cookie, other);
    const { endpoint, client, personal } = mcpAgents(t, fixture);
    const a = await personal("Scope writer", mario.cookie, w);
    const b = await personal("Teammate agent", peer.cookie, w);
    const foreign = await personal("Outside agent", outsider.cookie, other);
    const list = "planning_list_plans",
      read = "planning_read_plan",
      create = "planning_create_intake",
      propose = "planning_propose_scope";
    assert.deepEqual(
      (await a.sdk.listTools()).tools.map((tool) => tool.name).filter((n) => n.startsWith("planning_")).sort(),
      [list, read, create, propose].sort(),
    );
    await a.denied(list, { projectId: abroad });
    await foreign.denied(list, { projectId: p });
    const pOnly = { projectId: p };
    const intake = { ...pOnly, brief: "Private MCP intake marker", audience: "creator_private", clientRequestId: randomUUID() };
    const [receipt, copy] = await Promise.all([a.call<IntakeReceipt>(create, intake), a.call<IntakeReceipt>(create, intake)]);
    assert.deepEqual(receipt, copy);
    assert.deepEqual(Object.keys(receipt).sort(), ["planId", "projectId", "revision", "roomUrl", "visibility"]);
    assert.equal(receipt.revision, 1);
    assert.equal(receipt.visibility, "private");
    const ref = { ...pOnly, planId: receipt.planId };
    const room = "/projects/" + p + "/plans/" + ref.planId;
    assert.equal(receipt.roomUrl, new URL("/w/" + w + "/p/" + p + "/planning/" + ref.planId, fixture.url).href);
    await a.denied(create, { ...intake, brief: "Different submission" });
    await a.denied(read, ref);
    await b.denied(read, ref);
    assert.deepEqual(await a.call(list, pOnly), []);
    assert.deepEqual(await b.call(list, pOnly), []);
    await expect(404, request("GET", room, undefined, peer.cookie));
    const privatePlan = await expect<Plan>(200, request("GET", room));
    assert.equal(privatePlan.visibility, "private");
    assert.equal(privatePlan.turns.length, 1);
    assert.deepEqual([
      privatePlan.turns[0]!.role,
      privatePlan.turns[0]!.origin,
      privatePlan.turns[0]!.agentId,
      privatePlan.turns[0]!.agentName,
      privatePlan.turns[0]!.text,
    ], ["assistant", "mcp", a.agentId, "Scope writer", intake.brief]);
    assert.equal(privatePlan.turns[0]!.mcpAction, "intake");
    assert.equal(privatePlan.turns[0]!.proposal, null);
    // A receipt saved before drafts existed hashed these four fields. The same input must still match it.
    const legacyHash = await db.query(
      `SELECT input_hash=sha256(convert_to($1::jsonb::text,'UTF8')) AS same FROM planning_mcp_receipts WHERE turn_id=$2`,
      [JSON.stringify({ projectId: p, clientRequestId: intake.clientRequestId, brief: intake.brief, audience: intake.audience }),
        privatePlan.turns[0]!.id],
    );
    assert.deepEqual(legacyHash.rows, [{ same: true }]);
    const phase = { id: randomUUID(), label: "Discovery" };
    const base = { key: randomUUID(), title: "Agree scope", description: "", phaseId: phase.id };
    const dependent = { key: randomUUID(), title: "Deliver", description: "", dependsOn: [base.key] };
    const graph: PlanDraft = {
      title: "Reviewed title",
      overview: "Reviewed overview",
      assumptions: [],
      phases: [phase],
      tasks: [dependent, base],
    };
    await expect(200, request("POST", room + "/share", { revision: 1, brief: "Public brief", ...graph }));
    const visible = await a.call<PublicPlan>(read, ref);
    assert.equal(visible.revision, 2);
    assert.deepEqual(draftScope(visible), graph);
    assert.deepEqual(await b.call(read, ref), visible);
    assert.equal(visible.access, "reader");
    assert.ok(!("turns" in visible) && !("sourceConversationId" in visible) && !JSON.stringify(visible).includes(intake.brief));
    assert.deepEqual(await a.call(list, pOnly), await b.call(list, pOnly));
    const textDraft: PlanDraft = {
      title: "Proposed revision",
      overview: graph.overview,
      assumptions: [],
      tasks: graph.tasks.map(({ key, title, description }) => ({ key, title, description })),
    };
    const proposal = { ...ref, revision: 2, clientRequestId: randomUUID(), summary: "Private proposal marker", draft: textDraft };
    await b.denied(propose, proposal);
    await foreign.denied(read, ref);
    await a.denied(propose, { ...proposal, draft: { ...graph, tasks: [{ ...base, dependsOn: [base.key] }] } });
    const [one, two] = await Promise.all([
      a.call<ProposalReceipt>(propose, proposal),
      a.call<ProposalReceipt>(propose, proposal),
    ]);
    assert.deepEqual(one, two);
    assert.deepEqual(Object.keys(one).sort(), ["planId", "projectId", "proposalId", "revision", "roomUrl"]);
    assert.deepEqual(await b.call(read, ref), visible);
    assert.deepEqual(await a.call(read, ref), visible);
    const creator = await expect<Plan>(200, request("GET", room));
    assert.equal(creator.revision, 2);
    assert.equal(creator.turns.length, 2);
    const item = creator.turns.at(-1)!;
    assert.deepEqual([item.id, item.origin, item.agentId, item.agentName, item.text], [
      one.proposalId,
      "mcp",
      a.agentId,
      "Scope writer",
      proposal.summary,
    ]);
    assert.equal(item.mcpAction, "proposal");
    assert.deepEqual(item.proposal, { revision: 2, taskKey: null, draft: { ...graph, title: textDraft.title } });
    const apply = { revision: 2, ...item.proposal!.draft };
    await expect(403, request("PATCH", room, apply, peer.cookie));
    const applied = await expect<Plan>(200, request("PATCH", room, apply));
    assert.equal(applied.revision, 3);
    assert.deepEqual(draftScope(await b.call<PublicPlan>(read, ref)), item.proposal!.draft);
    assert.deepEqual(await a.call(propose, proposal), one);
    assert.deepEqual(await a.call(create, intake), receipt);
    await a.denied(propose, { ...proposal, summary: "Different summary" });
    await a.denied(propose, { ...proposal, clientRequestId: randomUUID() });
    assert.deepEqual((await db.query("SELECT action,revision,agent_id FROM planning_mcp_receipts ORDER BY turn_id")).rows, [
      { action: "intake", revision: 1, agent_id: a.agentId },
      { action: "proposal", revision: 2, agent_id: a.agentId },
    ]);
    assert.deepEqual(await counts(), { cards: 0, runs: 0 });
    assert.equal((await db.query("SELECT count(*)::int AS n FROM planning_requests")).rows[0]!.n, 0);
    const runToken = randomUUID();
    await db.query("INSERT INTO tokens(user_id,workspace_id,token_hash,run_id) VALUES ($1,$2,$3,12345)", [
      a.agentId,
      w,
      createHash("sha256").update(runToken).digest("hex"),
    ]);
    const run = await client(runToken);
    await run.denied(list, pOnly);
    await run.denied(read, ref);
    await run.denied(create, intake);
    await run.denied(propose, proposal);
    const { token: computer } = await expect<{ token: string }>(
      201,
      request("POST", "/computers", { name: "Personal computer" }),
    );
    await assert.rejects(client(computer), { code: 401 });
    assert.equal((await fetch(endpoint(), { method: "POST", headers: { cookie: mario.cookie } })).status, 401);
    await db.query("DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2", [w, peer.user]);
    await b.denied(list, pOnly);
    await b.denied(create, { ...intake, clientRequestId: randomUUID() });
    const published = await expect<Plan>(200, request("POST", room + "/publish", { revision: 3 }));
    assert.equal(published.cardIds.length, 2);
    await a.denied(propose, { ...proposal, revision: 3, clientRequestId: randomUUID() });
    assert.deepEqual(await a.call(propose, proposal), one);
    await expect(204, request("DELETE", "/agents/" + a.agentId + "/tokens/" + a.tokenId));
    await assert.rejects(a.sdk.callTool({ name: propose, arguments: proposal }), { code: 401 });
    await fixture.restart();
    const bearer = await expect<{ token: string }>(201, request("POST", "/agents/" + a.agentId + "/tokens", {}));
    const renewed = await client(bearer.token);
    assert.deepEqual(await renewed.call(create, intake), receipt);
    assert.deepEqual(await renewed.call(propose, proposal), one);
    assert.deepEqual((await renewed.call<PublicPlan>(read, ref)).cardIds, published.cardIds);
    assert.deepEqual(await counts(), { cards: 2, runs: 0 });
  },
);


test(
  "a personal agent's structured intake is one private, attributed proposal at revision 1 with atomic, exact replay",
  postgresTest,
  async (t) => {
    const fixture = await planningServer(t);
    const { db, w, mario, peer, request, expect, counts } = fixture;
    const p = (await expect<{ id: number }>(201, request("POST", "/projects", { name: "GH Test" }))).id;
    const { personal } = mcpAgents(t, fixture);
    const a = await personal("Planner", mario.cookie, w);
    const b = await personal("Teammate agent", peer.cookie, w);
    const create = "planning_create_intake";
    const plans = async () => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM plans")).rows[0]!.n;
    const phase = { id: randomUUID(), label: "Build" };
    const token = { key: randomUUID(), title: "Issue a 30-minute token", description: "Store only a hash.", phaseId: phase.id };
    const mail = { key: randomUUID(), title: "Email the reset link", description: "", dependsOn: [token.key] };
    const limit = { key: randomUUID(), title: "Rate limit requests", description: "", dependsOn: [token.key] };
    const draft: PlanDraft = {
      title: "Password reset",
      overview: "Email link, 30-minute token, rate limit.",
      assumptions: ["Email delivery exists."],
      phases: [phase],
      tasks: [token, mail, limit],
    };
    const intake = {
      projectId: p,
      clientRequestId: randomUUID(),
      brief: "Private password reset brief",
      audience: "creator_private",
      summary: "Open question: does DEV mean new developers or the environment?",
      draft,
    };

    // Invalid drafts and summaries are refused before anything is saved, and leave the request key unused.
    const bad = { ...intake, clientRequestId: randomUUID() };
    await a.denied(create, { ...bad, draft: { ...draft, tasks: [{ ...token, dependsOn: [limit.key] }, mail, limit] } });
    await a.denied(create, { ...bad, draft: { ...draft, tasks: [token, { ...mail, dependsOn: [randomUUID()] }] } });
    await a.denied(create, { ...bad, draft: { ...draft, tasks: [token, { ...mail, key: token.key }] } });
    await a.denied(create, { ...bad, draft: undefined });
    assert.equal(await plans(), 0);

    // A failure after the plan row is written rolls back the plan, its turn and its receipt together.
    await db.query(`CREATE FUNCTION refuse_receipt() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'refused for the rollback test'; END $$`);
    await db.query(`CREATE TRIGGER refuse_receipt BEFORE INSERT ON planning_mcp_receipts FOR EACH ROW
      WHEN (NEW.request_id = '${bad.clientRequestId}') EXECUTE FUNCTION refuse_receipt()`);
    await a.denied(create, bad);
    assert.equal(await plans(), 0);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM planning_turns")).rows[0]!.n, 0);
    await db.query("DROP TRIGGER refuse_receipt ON planning_mcp_receipts");
    await db.query("DROP FUNCTION refuse_receipt");
    const recovered = await a.call<IntakeReceipt>(create, bad);
    assert.equal(recovered.revision, 1);
    assert.equal(await plans(), 1);

    // Concurrent identical submissions make one plan, one turn and one receipt.
    const copies = await Promise.all([1, 2, 3].map(() => a.call<IntakeReceipt>(create, intake)));
    for (const copy of copies) assert.deepEqual(copy, copies[0]);
    const receipt = copies[0]!;
    assert.deepEqual(Object.keys(receipt).sort(), ["planId", "projectId", "proposalId", "revision", "roomUrl", "visibility"]);
    assert.equal(receipt.revision, 1);
    assert.equal(receipt.visibility, "private");
    assert.equal(await plans(), 2);

    // Concurrent different inputs under one new key: exactly one is accepted.
    const raced = { ...intake, clientRequestId: randomUUID() };
    const outcomes = await Promise.all([
      a.sdk.callTool({ name: create, arguments: raced }),
      a.sdk.callTool({ name: create, arguments: { ...raced, summary: "A different note" } }),
    ]);
    assert.deepEqual(outcomes.map((reply) => reply.isError === true).sort(), [false, true]);
    assert.equal(await plans(), 3);

    // Exact replay ignores key order. Any changed field is a conflict.
    const reordered = { draft: { tasks: draft.tasks, phases: draft.phases, assumptions: draft.assumptions,
      overview: draft.overview, title: draft.title }, summary: intake.summary, audience: intake.audience,
      brief: intake.brief, clientRequestId: intake.clientRequestId, projectId: p };
    assert.deepEqual(await a.call(create, reordered), receipt);
    for (const changed of [
      { ...intake, summary: "Another question" },
      { ...intake, summary: undefined },
      { ...intake, draft: { ...draft, title: "Changed" } },
      { ...intake, draft: undefined, summary: undefined },
      { ...intake, brief: "Another brief" },
    ]) await a.denied(create, changed);
    // Request keys belong to one agent. Another member's agent gets its own private plan.
    assert.notEqual((await b.call<IntakeReceipt>(create, intake)).planId, receipt.planId);
    assert.equal(await plans(), 4);

    // Only the creator sees the plan, the note and the proposal. The saved scope is unchanged.
    const room = "/projects/" + p + "/plans/" + receipt.planId;
    const ref = { projectId: p, planId: receipt.planId };
    await a.denied("planning_read_plan", ref);
    await b.denied("planning_read_plan", ref);
    assert.deepEqual(await a.call("planning_list_plans", { projectId: p }), []);
    await a.denied("planning_propose_scope", { ...ref, revision: 1, clientRequestId: randomUUID(), summary: "x", draft });
    await expect(404, request("GET", room, undefined, peer.cookie));
    const peerPlans = await expect<{ id: number }[]>(200, request("GET", "/plans", undefined, peer.cookie));
    assert.ok(!peerPlans.some((plan) => plan.id === receipt.planId));
    const creator = await expect<Plan>(200, request("GET", room));
    assert.deepEqual([creator.visibility, creator.revision, creator.title, creator.overview, creator.tasks],
      ["private", 1, intake.brief, intake.brief, []]);
    assert.equal(creator.turns.length, 1);
    const turn = creator.turns[0]!;
    assert.deepEqual(
      [turn.id, turn.role, turn.origin, turn.mcpAction, turn.agentId, turn.agentName, turn.text, turn.intent, turn.work],
      [receipt.proposalId, "assistant", "mcp", "intake", a.agentId, "Planner", intake.summary, null, null],
    );
    assert.deepEqual(turn.proposal, { revision: 1, taskKey: null, draft });

    // The creator applies the proposal privately, then shares it. Replay still returns the original receipt.
    const applied = await expect<Plan>(200, request("PATCH", room, { revision: 1, ...turn.proposal!.draft }));
    assert.deepEqual([applied.visibility, applied.revision], ["private", 2]);
    assert.deepEqual(draftScope(applied), draft);
    await a.denied("planning_read_plan", ref);
    await expect(200, request("POST", room + "/share", { revision: 2, brief: "Shared password reset brief", ...draft }));
    const visible = await b.call<PublicPlan>("planning_read_plan", ref);
    assert.equal(visible.revision, 3);
    assert.deepEqual(draftScope(visible), draft);
    assert.ok(!JSON.stringify(visible).includes(intake.summary) && !JSON.stringify(visible).includes(intake.brief));
    assert.deepEqual(await a.call(create, intake), receipt);

    assert.equal((await db.query("SELECT count(*)::int AS n FROM planning_mcp_receipts")).rows[0]!.n, 4);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM planning_requests")).rows[0]!.n, 0);
    assert.deepEqual(await counts(), { cards: 0, runs: 0 });
  },
);

type IntakeReceipt = {
  planId: number;
  projectId: number;
  revision: number;
  visibility: "private";
  proposalId?: number;
  roomUrl: string;
};
type ProposalReceipt = { planId: number; projectId: number; revision: number; proposalId: number; roomUrl: string };
