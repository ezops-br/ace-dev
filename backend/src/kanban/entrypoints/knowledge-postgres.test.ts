import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { STORY_COORDINATOR_SKILL } from "./story-coordinator-skill.js";
import { planningServer, postgresTest } from "./testing/planning-server.js";

async function client(t: TestContext, url: string, token: string) {
  const sdk = new Client({ name: "project-knowledge-test", version: "1.0" });
  await sdk.connect(new StreamableHTTPClientTransport(new URL("/mcp", url), {
    requestInit: { headers: { authorization: "Bearer " + token } },
  }));
  t.after(() => sdk.close());
  const ask = async (name: string, args: Record<string, unknown>) =>
    CallToolResultSchema.parse(await sdk.callTool({ name, arguments: args }));
  return {
    async call<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
      const reply = await ask(name, args);
      const text = reply.content[0];
      assert.ok(text?.type === "text");
      assert.ok(!reply.isError, text.text);
      return JSON.parse(text.text) as T;
    },
    async denied(name: string, args: Record<string, unknown>) {
      assert.equal((await ask(name, args)).isError, true);
    },
  };
}

test("project members save Markdown and personal and run tokens read only their allowed project knowledge", postgresTest, async (t) => {
  const fixture = await planningServer(t);
  const { w, other, mario, peer, outsider, request, expect, counts } = fixture;
  const createProject = async (name: string, cookie = mario.cookie, ws = w) =>
    (await expect<{ id: number }>(201, request("POST", "/projects", { name }, cookie, ws))).id;
  const projectId = await createProject("Project with no cards");
  const sibling = await createProject("Another project in my workspace");
  const foreign = await createProject("Foreign project", outsider.cookie, other);
  const path = (p: number) => `/projects/${p}/knowledge`;
  const detail = (p: number, kind: string, name: string) => `${path(p)}/${kind}/${encodeURIComponent(name)}`;

  const addAgent = (name: string, start: "hand" | "computer", cookie: string, ws: number) =>
    expect<{ id: number }>(201, request("POST", "/agents", { name, start }, cookie, ws));
  async function personal(name: string, cookie: string, ws: number) {
    const agent = await addAgent(name, "hand", cookie, ws);
    const { token } = await expect<{ token: string }>(201, request("POST", `/agents/${agent.id}/tokens`, {}, cookie, ws));
    return client(t, fixture.url, token);
  }

  const listTool = "project_knowledge_list";
  const readTool = "project_knowledge_read";
  const a = await personal("Project reader", peer.cookie, w);
  const b = await personal("Foreign reader", outsider.cookie, other);
  assert.deepEqual(await expect(200, request("GET", path(projectId))), []);
  assert.deepEqual(await a.call(listTool, { projectId }), []);

  const skill = STORY_COORDINATOR_SKILL;
  const doc = { kind: "doc", name: "Café / 100%", markdown: "# Project notes\n\nKeep this line.\n" };
  await expect(401, request("POST", path(projectId), doc, ""));
  await expect(400, request("POST", path(projectId), { ...doc, name: "\n" }, peer.cookie));
  assert.deepEqual(await expect(201, request("POST", path(projectId), skill, peer.cookie)), skill);
  assert.deepEqual(await expect(201, request("POST", path(projectId), doc, peer.cookie)), doc);
  await expect(409, request("POST", path(projectId), { ...doc, markdown: "Must not replace the saved row." }, peer.cookie));
  assert.deepEqual(await expect(200, request("GET", detail(projectId, doc.kind, doc.name))), doc);
  assert.deepEqual(await a.call(listTool, { projectId }), [
    { kind: doc.kind, name: doc.name }, { kind: skill.kind, name: skill.name },
  ]);
  assert.deepEqual(await a.call(listTool, { projectId, kind: "skill" }), [{ kind: skill.kind, name: skill.name }]);
  assert.deepEqual(await a.call(readTool, { projectId, kind: doc.kind, name: doc.name }), doc);
  assert.deepEqual(await a.call(readTool, { projectId, kind: skill.kind, name: skill.name }), skill);
  assert.deepEqual(await counts(), { cards: 0, runs: 0 });

  await a.denied(readTool, { projectId: foreign, kind: skill.kind, name: skill.name });
  await b.denied(listTool, { projectId });
  await b.denied(readTool, { projectId, kind: doc.kind, name: doc.name });
  await expect(404, request("GET", path(projectId), undefined, outsider.cookie, w));
  await expect(404, request("POST", path(projectId), doc, mario.cookie, other));
  await expect(404, request("PATCH", detail(projectId, doc.kind, doc.name), { name: "Foreign edit", markdown: "" }, outsider.cookie, other));
  await expect(201, request("POST", path(sibling), { ...doc, markdown: "Sibling only" }));

  const renamed = { name: "New project notes", markdown: "  # Latest\n\n- Keep the exact text.\n" };
  assert.deepEqual(await expect(200, request("PATCH", detail(projectId, doc.kind, doc.name), renamed, peer.cookie)), {
    kind: doc.kind, ...renamed,
  });
  await expect(404, request("GET", detail(projectId, doc.kind, doc.name)));
  const edit = { name: skill.name, markdown: skill.markdown + "\nUse the fresh revision.\n" };
  await expect(200, request("PATCH", detail(projectId, skill.kind, skill.name), edit, peer.cookie));
  assert.deepEqual(await a.call(readTool, { projectId, kind: doc.kind, name: renamed.name }), { kind: doc.kind, ...renamed });
  assert.deepEqual(await a.call(readTool, { projectId, kind: skill.kind, name: skill.name }), { kind: skill.kind, ...edit });

  await fixture.restart();
  assert.deepEqual(await expect(200, request("GET", detail(projectId, doc.kind, renamed.name))), { kind: doc.kind, ...renamed });
  assert.deepEqual(await expect(200, request("GET", detail(projectId, skill.kind, skill.name))), { kind: skill.kind, ...edit });

  const agent = await addAgent("Coordinator fixture", "computer", peer.cookie, w);
  const computer = await expect<{ token: string }>(201, request("POST", "/computers", { name: "Fixture" }, peer.cookie));
  const card = await expect<{ id: number }>(201, request("POST", `/projects/${projectId}/cards`, { title: "Coordinator card" }, peer.cookie));
  await expect(200, request("PATCH", `/cards/${card.id}`, { assigneeId: agent.id, status: "in_progress" }, peer.cookie));
  const { run } = await expect<{ run: { token: string; cardId: number } }>(200, fetch(fixture.url + "/api/daemon/runs/take", {
    method: "POST", headers: { authorization: "Bearer " + computer.token },
  }));
  assert.equal(run.cardId, card.id);
  const active = await client(t, fixture.url, run.token);
  assert.deepEqual(await active.call(listTool, { projectId }), [
    { kind: doc.kind, name: renamed.name }, { kind: skill.kind, name: skill.name },
  ]);
  assert.deepEqual(await active.call(readTool, { projectId, kind: skill.kind, name: skill.name }), { kind: skill.kind, ...edit });
  await active.denied(listTool, { projectId: sibling });
  await active.denied(readTool, { projectId: sibling, kind: doc.kind, name: doc.name });
  await active.denied(readTool, { projectId: foreign, kind: skill.kind, name: skill.name });
  await expect(200, request("PATCH", `/cards/${card.id}`, { status: "todo" }, peer.cookie));
  const revoked = await fetch(fixture.url + "/mcp", { method: "POST", headers: { authorization: "Bearer " + run.token } });
  assert.equal(revoked.status, 401);
});

test("promoting a normal Story installs its editable coordinator skill in the same transaction", postgresTest, async (t) => {
  const fixture = await planningServer(t);
  const { db, request, expect, peer, counts } = fixture;
  const createProject = async (name: string) =>
    (await expect<{ id: number }>(201, request("POST", "/projects", { name }))).id;
  const createCard = async (projectId: number, title: string) =>
    (await expect<{ id: number }>(201, request("POST", `/projects/${projectId}/cards`, { title }, peer.cookie))).id;
  const projectId = await createProject("Ordinary project");
  const sibling = await createProject("Another project");
  const storyId = await createCard(projectId, "Coordinate the work");
  const parallel = await createCard(projectId, "Another promotion");
  const later = await createCard(projectId, "Later promotion");
  const oldStory = await createCard(sibling, "Previously promoted");
  const path = `/projects/${projectId}/knowledge`;
  const kind = STORY_COORDINATOR_SKILL.kind;
  const name = STORY_COORDINATOR_SKILL.name;
  const read = { projectId, kind, name };
  const promote = (id: number) => request("POST", `/cards/${id}/story`, {}, peer.cookie);

  const coordinator = await expect<{ id: number }>(201, request("POST", "/agents", { name: "Coordinator", start: "computer" }, peer.cookie));
  const { token } = await expect<{ token: string }>(201, request("POST", `/agents/${coordinator.id}/tokens`, {}, peer.cookie));
  const personal = await client(t, fixture.url, token);
  assert.deepEqual(await personal.call("project_knowledge_list", { projectId }), []);

  await db.query(`CREATE FUNCTION refuse_starter() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'Test failure saving starter'; END $$;
    CREATE TRIGGER refuse_starter BEFORE INSERT ON project_knowledge FOR EACH ROW EXECUTE FUNCTION refuse_starter()`);
  await expect(500, promote(storyId));
  assert.equal((await expect<{ isStory: boolean }>(200, request("GET", `/cards/${storyId}`))).isStory, false);
  assert.deepEqual(await expect(200, request("GET", path)), []);
  await db.query("DROP TRIGGER refuse_starter ON project_knowledge");

  await Promise.all([storyId, parallel, storyId].map(id => expect(200, promote(id))));
  assert.deepEqual(await personal.call("project_knowledge_list", { projectId }), [{ kind, name }]);
  assert.deepEqual(await personal.call("project_knowledge_read", read), STORY_COORDINATOR_SKILL);
  assert.equal((await counts()).runs, 0);
  assert.deepEqual(await expect(200, request("GET", `/projects/${sibling}/knowledge`)), []);

  const computer = await expect<{ token: string }>(201, request("POST", "/computers", { name: "Fixture" }, peer.cookie));
  await expect(200, request("PATCH", `/cards/${storyId}`, { assigneeId: coordinator.id, status: "in_progress" }, peer.cookie));
  const { run } = await expect<{ run: { token: string; cardId: number } }>(200, fetch(fixture.url + "/api/daemon/runs/take", {
    method: "POST", headers: { authorization: "Bearer " + computer.token },
  }));
  assert.equal(run.cardId, storyId);
  const active = await client(t, fixture.url, run.token);
  const { next } = await active.call<{ next: string }>("kanban_read_card", { id: storyId });
  assert.ok(next.startsWith(`Call project_knowledge_read(${JSON.stringify(read)})`));
  assert.deepEqual(await active.call("project_knowledge_read", read), STORY_COORDINATOR_SKILL);
  await active.denied("project_knowledge_read", { ...read, projectId: sibling });

  const custom = { name, markdown: "# Our coordinator\n\nKeep today's decisions in the Story." };
  await expect(200, request("PATCH", `${path}/${kind}/${encodeURIComponent(name)}`, custom, peer.cookie));
  await Promise.all([later, storyId].map(id => expect(200, promote(id))));
  assert.deepEqual(await personal.call("project_knowledge_read", read), { kind, ...custom });
  assert.deepEqual(await active.call("project_knowledge_read", read), { kind, ...custom });

  await db.query("UPDATE cards SET is_story = true WHERE id = $1", [oldStory]);
  assert.deepEqual(await personal.call("project_knowledge_list", { projectId: sibling }), []);
  await expect(200, promote(oldStory));
  assert.deepEqual(await personal.call("project_knowledge_read", { ...read, projectId: sibling }), STORY_COORDINATOR_SKILL);
});
