import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { NO_CLOUD, type CardWithRun } from "../domain/run.js";
import { planningServer, postgresTest } from "./testing/planning-server.js";

test("a historical cloud assignment is readable and settles through each public caller", postgresTest, async t => {
  const server = await planningServer(t);
  const { db, w, request, expect } = server;
  const agent = async (name: string, start: string) => expect<{ id: number }>(201, request("POST", "/agents", { name, start }));
  const old = await agent("Historical", "computer");
  const local = await agent("Local", "computer");
  const { id: project } = await expect<{ id: number }>(201, request("POST", "/projects", { name: "Local work" }));
  const { id } = await expect<CardWithRun>(201, request("POST", `/projects/${project}/cards`, { title: "Upgrade", assigneeId: local.id }));
  const path = "/cards/" + id;
  const patch = (edit: object) => request("PATCH", path, edit);
  const read = () => expect<CardWithRun>(200, request("GET", path));
  await expect(200, patch({ status: "in_progress" }));
  const { token } = await expect<{ token: string }>(201, request("POST", "/computers", { name: "Local" }));
  const take = async () => {
    const response = await fetch(server.url + "/api/daemon/runs/take", { method: "POST", headers: { authorization: "Bearer " + token } });
    assert.equal(response.status, 200);
    return (await response.json()).run as { id: number; cardId: number } | null;
  };
  const claims = (await Promise.all([take(), take()])).filter(run => run !== null);
  assert.equal(claims.length, 1);
  assert.equal(claims[0]!.cardId, id);

  await db.query("UPDATE users SET start='cloud',model_token='fixture' WHERE id=$1", [old.id]);
  await db.query("UPDATE workspace_members SET minimax_selected=true WHERE user_id=$1", [old.id]);
  await expect(400, request("POST", "/agents", { name: "Refused", start: "cloud" }));
  await expect(400, request("PATCH", "/agents/" + old.id, { start: "cloud" }));
  assert.equal((await expect<{ error: string }>(400, patch({ assigneeId: old.id }))).error, NO_CLOUD);
  assert.equal((await read()).assignee?.id, old.id);
  assert.equal((await read()).run, null);
  assert.equal((await db.query("SELECT FROM tokens WHERE run_id=$1", [claims[0]!.id])).rowCount, 0);

  const personal = await agent("MCP", "hand");
  const bearer = await expect<{ token: string }>(201, request("POST", "/agents/" + personal.id + "/tokens", {}));
  const sdk = new Client({ name: "public-contract", version: "1" });
  await sdk.connect(new StreamableHTTPClientTransport(new URL("/mcp", server.url), { requestInit: { headers: { authorization: "Bearer " + bearer.token } } }));
  try {
    assert.ok(!(await sdk.listTools()).tools.some(tool => /managed|model.token|minimax/.test(tool.name)));
    const result = await sdk.callTool({ name: "kanban_move_card", arguments: { id, status: "in_progress" } });
    assert.ok(!result.isError);
    assert.equal((await read()).run, null);
  } finally {
    await sdk.close();
  }

  for (const state of ["queued", "running"]) {
    const run = (await db.query("INSERT INTO runs(card_id,agent_id,state,start) VALUES($1,$2,$3,'cloud') RETURNING id", [id, old.id, state])).rows[0];
    await db.query("INSERT INTO tokens(user_id,workspace_id,run_id,token_hash) VALUES($1,$2,$3,$4)", [old.id, w, run.id, "fixture-" + state]);
    await expect(200, patch({ status: "review" }));
    assert.equal((await read()).run, null);
    assert.deepEqual((await db.query("SELECT state FROM runs WHERE id=$1", [run.id])).rows, state === "queued" ? [] : [{ state: "stopped" }]);
    assert.equal((await db.query("SELECT FROM tokens WHERE run_id=$1", [run.id])).rowCount, 0);
    const occurrence = (await read()).reviewOccurrence;
    await expect(400, request("POST", path + "/reviews", { occurrence, decision: "request_changes", reason: "Update" }));
    assert.equal((await read()).status, "review");
    assert.equal((await db.query("SELECT FROM card_reviews WHERE card_id=$1", [id])).rowCount, 0);
    await expect(400, patch({ status: "in_progress" }));
  }

  const schedule = async (agentId: number) => expect<{ id: number }>(201, request("POST", `/projects/${project}/schedules`,
    { agentId, title: "Due", brief: "Scheduled task", days: [1], at: "10:00", timeZone: "UTC" }));
  const historical = await schedule(old.id);
  const normal = await schedule(local.id);
  await db.query("UPDATE schedules SET next_at=date_trunc('second',now())-interval '1 minute' WHERE id=ANY($1::int[])", [[historical.id, normal.id]]);
  await server.restart(); // Real scheduler's initial tick.
  let fired: { id: number; card_id: number; problem: string | null }[] = [];
  for (let attempt = 0; attempt < 100 && fired.length < 2; attempt++) {
    fired = (await db.query("SELECT id,last_card_id AS card_id,problem FROM schedules WHERE last_card_id IS NOT NULL ORDER BY id")).rows;
    if (fired.length < 2) await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(fired.length, 2);
  assert.equal(fired[0]!.problem, `#${fired[0]!.card_id} did not start. ${NO_CLOUD}`);
  assert.equal(fired[1]!.problem, null);
  assert.equal((await take())?.cardId, fired[1]!.card_id);
  assert.equal(await take(), null);

  for (const [method, retired] of [["POST", path + "/start"], ["PUT", "/agents/" + old.id + "/model-token"],
    ["DELETE", "/agents/" + old.id + "/model-token"], ["PUT", "/agents/" + old.id + "/cloud-model"], ["GET", "/aws"]]) {
    assert.equal((await request(method!, retired!)).status, 404, retired);
  }
  for (const path of ["/.well-known/openid-configuration", "/.well-known/jwks.json", "/api/internal-model/v1/messages"]) {
    const response = await fetch(server.url + path, { headers: { cookie: server.mario.cookie } });
    assert.equal(response.status, 404, path);
  }
  await expect(204, request("PATCH", "/agents/" + old.id, { start: "computer" }));
  await expect(204, request("PATCH", "/agents/" + old.id, { start: "hand" }));
  await expect(204, request("PATCH", "/agents/" + old.id, { start: "hand" }));
  assert.deepEqual((await db.query(`SELECT u.model_token='fixture' AS preserved,m.minimax_selected
    FROM users u JOIN workspace_members m ON m.user_id=u.id WHERE u.id=$1`, [old.id])).rows, [{ preserved: true, minimax_selected: true }]);
});
