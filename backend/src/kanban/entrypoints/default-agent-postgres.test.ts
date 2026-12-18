import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { DefaultAgent } from "../../identity/domain/agent.js";
import type { CardWithRun } from "../domain/run.js";
import { planningServer, postgresTest } from "./testing/planning-server.js";

// The server runs src/main.ts, so it is the edition of that file. The first read says which one:
// with no managed agent (the public edition) the rules of the chosen agent alone apply; with one
// (the internal edition) the workspace's ACE is the default when nothing is chosen. The rule of
// each edition is also checked without HTTP, on both settings (adapters/postgres-default-agent.test.ts).
test("a workspace preference applies once per new card and a retry retains the original choice", postgresTest, async t => {
  const server = await planningServer(t);
  const { db, w, other, mario, peer, expect, request } = server;
  const read = (cookie = mario.cookie, workspace = w) =>
    expect<DefaultAgent>(200, request("GET", "/default-agent", undefined, cookie, workspace));
  const choose = (agentId: number | null, cookie = mario.cookie) => request("PUT", "/default-agent", { agentId }, cookie);
  const simultaneous = await Promise.all([read(), read(peer.cookie), read()]);
  const { managedAgentId: ace } = simultaneous[0]!;
  // The test job of each edition names the edition it tests (ACE_TEST_EDITION in ci.yml). Then a
  // changed managedAgent in main.ts fails here, instead of moving this test to the other path.
  const edition = process.env.ACE_TEST_EDITION;
  if (edition) assert.equal(ace === null ? "public" : "internal", edition, "GET /default-agent answered the wrong edition");
  if (ace === null) return withoutManagedAgent(server, simultaneous);
  assert.deepEqual(simultaneous, Array(3).fill({ managedAgentId: ace, defaultAgentId: ace }));
  assert.equal((await db.query("SELECT id FROM users WHERE managed_workspace_id=$1", [w])).rowCount, 1);
  const elsewhere = await read(mario.cookie, other);
  assert.notEqual(ace, elsewhere.managedAgentId);

  const project = await expect<{ id: number }>(201, request("POST", "/projects", { name: "Default agents" }));
  const create = (body: object) => expect<CardWithRun>(201, request("POST", `/projects/${project.id}/cards`, body));
  const personal = await expect<{ id: number }>(201, request("POST", "/agents", { name: "ACE", start: "computer" }));
  const first = await create({ title: "Initial" });
  assert.deepEqual([first.assignee?.id, first.assignee?.managed, first.run], [ace, true, null]);
  await expect(400, choose(elsewhere.managedAgentId));
  await expect(400, choose(mario.user));
  await expect(400, choose(personal.id, peer.cookie));
  const selected = await expect<DefaultAgent>(200, choose(personal.id));
  assert.deepEqual(selected, { managedAgentId: ace, defaultAgentId: personal.id });
  assert.deepEqual(await read(), selected);
  assert.equal((await read(peer.cookie)).defaultAgentId, ace);
  assert.deepEqual(await read(mario.cookie, other), elsewhere);
  assert.equal((await create({ title: "Personal preference" })).assignee?.id, personal.id);
  assert.equal((await create({ title: "Override", assigneeId: ace })).assignee?.id, ace);
  assert.equal((await create({ title: "Unassigned", assigneeId: null })).assignee, null);
  assert.equal((await expect<CardWithRun>(200, request("GET", "/cards/" + first.id))).assignee?.id, ace);

  await expect(200, request("POST", "/cards/" + first.id + "/story", {}));
  const input = { parentId: first.id, title: "Task", clientRequestId: randomUUID() };
  const task = await create(input);
  await expect(200, choose(ace));
  const replayed = await create(input);
  assert.equal(replayed.id, task.id);
  assert.equal(replayed.assignee?.id, personal.id);
  await expect(200, choose(personal.id));
  await expect(204, request("DELETE", "/agents/" + personal.id));
  assert.equal((await read()).defaultAgentId, ace);
  assert.equal((await create({ title: "After removal" })).assignee?.id, ace);
});

/**
 * The public edition: no ACE agent is made or offered. A card starts with the chosen agent, or with
 * nobody, and a card that an older volume gave to ACE keeps it until someone changes it.
 */
async function withoutManagedAgent(server: Awaited<ReturnType<typeof planningServer>>, simultaneous: DefaultAgent[]) {
  const { db, w, other, mario, peer, expect, request } = server;
  const read = (cookie = mario.cookie, workspace = w) =>
    expect<DefaultAgent>(200, request("GET", "/default-agent", undefined, cookie, workspace));
  const choose = (agentId: number, cookie = mario.cookie) => request("PUT", "/default-agent", { agentId }, cookie);
  const managedRows = async () => (await db.query("SELECT id FROM users WHERE managed_workspace_id IS NOT NULL")).rowCount;
  assert.deepEqual(simultaneous, Array(3).fill({ managedAgentId: null, defaultAgentId: null }));

  const project = await expect<{ id: number }>(201, request("POST", "/projects", { name: "Default agents" }));
  const create = (body: object) => expect<CardWithRun>(201, request("POST", `/projects/${project.id}/cards`, body));
  const first = await create({ title: "No preference" });
  assert.deepEqual([first.assignee, first.run], [null, null]);
  const personal = await expect<{ id: number }>(201, request("POST", "/agents", { name: "Mine", start: "computer" }));
  await expect(400, choose(mario.user));
  await expect(400, choose(personal.id, peer.cookie));
  const selected = await expect<DefaultAgent>(200, choose(personal.id));
  assert.deepEqual(selected, { managedAgentId: null, defaultAgentId: personal.id });
  assert.deepEqual(await read(), selected);
  assert.deepEqual(await read(peer.cookie), { managedAgentId: null, defaultAgentId: null });
  assert.deepEqual(await read(mario.cookie, other), { managedAgentId: null, defaultAgentId: null });
  assert.equal((await create({ title: "Personal preference" })).assignee?.id, personal.id);
  assert.equal((await create({ title: "No assignee", assigneeId: null })).assignee, null);
  const members = await expect<{ id: number }[]>(200, request("GET", "/members"));
  assert.ok(members.some((member) => member.id === personal.id));
  // None of the four ways that made ACE before makes it: the roster, the read, the save and the card.
  assert.equal(await managedRows(), 0);

  // A change of the default applies to the next card; a Task request replayed keeps its first choice.
  const second = await expect<{ id: number }>(201, request("POST", "/agents", { name: "Second", start: "computer" }));
  await expect(200, request("POST", "/cards/" + first.id + "/story", {}));
  const input = { parentId: first.id, title: "Task", clientRequestId: randomUUID() };
  const task = await create(input);
  assert.equal(task.assignee?.id, personal.id);
  await expect(200, choose(second.id));
  assert.equal((await create(input)).assignee?.id, personal.id);
  assert.equal((await create({ title: "After the change" })).assignee?.id, second.id);

  // A removed default agent: its row goes, and the next card has no assignee.
  await expect(204, request("DELETE", "/agents/" + second.id));
  assert.deepEqual(await read(), { managedAgentId: null, defaultAgentId: null });
  assert.equal((await db.query("SELECT 1 FROM default_agents WHERE workspace_id=$1 AND human_id=$2", [w, mario.user])).rowCount, 0);
  assert.equal((await create({ title: "After removal" })).assignee, null);

  // An older volume: ACE was made there and a card is given to it. The card keeps it, ACE can not
  // be chosen as the default, and the card moves on to another agent.
  const ace = (await db.query<{ id: number }>("SELECT workspace_ace($1) AS id", [w])).rows[0]!.id;
  const old = (await db.query<{ id: number }>(
    "INSERT INTO cards(project_id,title,status,assignee_id) VALUES ($1,'Old card','todo',$2) RETURNING id", [project.id, ace])).rows[0]!.id;
  const kept = await expect<CardWithRun>(200, request("GET", "/cards/" + old));
  assert.deepEqual([kept.assignee?.id, kept.assignee?.managed], [ace, true]);
  await expect(400, choose(ace));
  const moved = await expect<CardWithRun>(200, request("PATCH", "/cards/" + old, { assigneeId: personal.id }));
  assert.equal(moved.assignee?.id, personal.id);
  assert.deepEqual(await read(), { managedAgentId: null, defaultAgentId: null });
}
