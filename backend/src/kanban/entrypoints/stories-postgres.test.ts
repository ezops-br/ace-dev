import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { TaskSummary } from "../domain/story.js";
import { planningServer, postgresTest } from "./testing/planning-server.js";
import { storyExecutor } from "./testing/story-executor.js";

test("two local executors dispatch only approved Tasks, release the coordinator, and return evidence for human acceptance", postgresTest, async t => {
  const server = await planningServer(t);
  const { request, expect, peer, outsider, db } = server;
  const post = async (path: string, body: unknown, cookie?: string) =>
    (await expect<{ id: number }>(201, request("POST", path, body, cookie))).id;
  const p = await post("/projects", { name: "Sample project" });
  const cards = `/projects/${p}/cards`;
  const storyId = await post(cards, { title: "Explain an empty ticket list" });
  const story = "/cards/" + storyId;
  await expect(200, request("POST", story + "/story", {}));
  const submission = { parentId: storyId, title: "Implement the empty state", clientRequestId: randomUUID() };
  const [task, replay] = await Promise.all([post(cards, submission), post(cards, submission)]);
  assert.equal(task, replay);
  await expect(400, request("POST", cards, { ...submission, title: "Different input" }));
  const check = await post(cards, { parentId: storyId, title: "Check acceptance" });
  const q = await post("/projects", { name: "Other project" });
  await expect(400, request("POST", `/projects/${q}/cards`, { parentId: storyId, title: "Wrong project" }));
  await expect(400, request("POST", cards, { parentId: task, title: "Nested" }));
  await expect(400, request("POST", `/cards/${task}/story`, {}));
  await expect(400, request("DELETE", story));
  await expect(404, request("GET", story + "/tasks", undefined, outsider.cookie, server.other));
  const move = (id: number, status: string) => request("PATCH", "/cards/" + id, { status });
  assert.equal((await expect<{ error: string }>(400, move(storyId, "done"))).error, `Finish Task #${task} before closing this Story.`);
  const coordinatorId = await post("/agents", { name: "Coordinator", start: "computer" });
  const developer = await post("/agents", { name: "Implementer", start: "computer" });
  const tester = await post("/agents", { name: "Tester", start: "computer", engine: "codex" }, peer.cookie);
  for (const [id, assigneeId] of [[storyId, coordinatorId], [task, developer], [check, tester]]) {
    await expect(200, request("PATCH", "/cards/" + id, { assigneeId }));
  }
  const first = { taskId: task, agentId: developer }, second = { taskId: check, agentId: tester };
  const approvals = (pairs: typeof first[], cookie?: string) => request("POST", story + "/approvals", { coordinatorId, pairs }, cookie);
  const list = () => expect<TaskSummary[]>(200, request("GET", story + "/tasks"));
  await expect(403, approvals([first, second]));
  assert.ok((await list()).every(row => row.approval === null));
  await expect(200, approvals([first]));
  assert.equal((await server.counts()).runs, 0);

  async function connect(token: string) {
    const sdk = new Client({ name: "story-test", version: "1" });
    await sdk.connect(new StreamableHTTPClientTransport(new URL("/mcp", server.url), {
      requestInit: { headers: { authorization: "Bearer " + token } },
    }));
    t.after(() => sdk.close());
    return {
      async call<T>(name: string, args: Record<string, unknown>, refusal?: RegExp): Promise<T> {
        const reply = CallToolResultSchema.parse(await sdk.callTool({ name, arguments: args }));
        const item = reply.content[0];
        assert.ok(item?.type === "text");
        if (refusal) {
          assert.equal(reply.isError, true);
          assert.match(item.text, refusal);
          return undefined as T;
        }
        assert.ok(!reply.isError, item.text);
        return JSON.parse(item.text) as T;
      },
    };
  }
  const token = async (path: string, input: unknown, cookie?: string) =>
    (await expect<{ token: string }>(201, request("POST", path, input, cookie))).token;
  const a = storyExecutor(server.url, await token("/computers", { name: "Device A" }));
  const b = storyExecutor(server.url, await token("/computers", { name: "Device B" }, peer.cookie));
  const dispatch = "kanban_dispatch_task", comment = "kanban_add_comment", moveCard = "kanban_move_card";
  const pair1 = { storyId, ...first }, pair2 = { storyId, ...second };
  try {
    const personal = await connect(await token(`/agents/${coordinatorId}/tokens`, {}));
    await personal.call(dispatch, pair1, /running coordinator/);
    const created = await personal.call<{ id: number }>("kanban_create_card", { projectId: p, ...submission });
    assert.equal(created.id, task);
    const intentional = await personal.call<{ id: number }>("kanban_create_card", { projectId: p, ...submission, clientRequestId: randomUUID() });
    assert.notEqual(intentional.id, task);
    await expect(204, request("DELETE", "/cards/" + intentional.id));
    await personal.call("kanban_create_card", { projectId: p, ...submission, description: "Changed" }, /different input/);
    await expect(200, move(storyId, "in_progress"));
    const root = await connect(await a.turn(storyId));
    await root.call(moveCard, { id: storyId, status: "done" }, new RegExp(`Finish Task #${task} before closing this Story`));
    await root.call(dispatch, pair2, /approval/);
    // The same agent on a different Story still needs a running token issued for that Story.
    const neighbor = await post(cards, { title: "A separate Story" });
    await expect(200, request("POST", `/cards/${neighbor}/story`, {}));
    await expect(200, request("PATCH", `/cards/${neighbor}`, { assigneeId: coordinatorId, status: "in_progress" }, peer.cookie));
    const neighborTask = await post(cards, { parentId: neighbor, title: "Separate Task" });
    const neighborPair = { agentId: developer, taskId: neighborTask };
    await expect(200, request("PATCH", `/cards/${neighborTask}`, { assigneeId: developer }));
    await expect(200, request("POST", `/cards/${neighbor}/approvals`, { coordinatorId, pairs: [neighborPair] }));
    await root.call(dispatch, { storyId: neighbor, ...neighborPair }, /running coordinator/);
    await expect(200, request("PATCH", `/cards/${neighborTask}`, { description: "Revised scope" }));
    const changed = await expect<TaskSummary[]>(200, request("GET", `/cards/${neighbor}/tasks`));
    assert.equal(changed[0]!.approval, null);
    await expect(200, approvals([second], peer.cookie));
    const [r1, copy, r2] = await Promise.all([
      root.call<{ runId: number }>(dispatch, pair1), root.call(dispatch, pair1), root.call<{ runId: number }>(dispatch, pair2),
    ]);
    assert.deepEqual(r1, copy);
    assert.notEqual(r1.runId, r2.runId);
    await root.call(comment, { cardId: storyId, body: "Both Tasks dispatched. Resume after their evidence arrives." });
    await root.call(moveCard, { id: storyId, status: "todo" });

    const workerA = await connect(await a.turn(task)), workerB = await connect(await b.turn(check));
    // A dispatched Task runs with the engine of its agent.
    const overlap = await db.query("SELECT card_id, computer_name, engine FROM runs WHERE state = 'running' ORDER BY card_id");
    assert.deepEqual(overlap.rows, [
      { card_id: task, computer_name: "Device A", engine: "claude" }, { card_id: check, computer_name: "Device B", engine: "codex" },
    ]);
    await workerA.call(dispatch, pair2, /running coordinator/);
    await workerB.call("kanban_create_card", { projectId: p, parentId: check, title: "Nested" }, /root Story/);
    await workerA.call(comment, { cardId: task, body: "Implemented the filtered-empty message in revision A." });
    await workerA.call(moveCard, { id: task, status: "review" });
    await workerB.call(comment, { cardId: check, body: "Checked revision A. The filtered-empty state passed." });
    await workerB.call(moveCard, { id: check, status: "review" });

    await expect(200, move(storyId, "in_progress"));
    const resumed = await connect(await a.turn(storyId));
    const rows = await resumed.call<TaskSummary[]>("kanban_story_tasks", { storyId });
    assert.match(rows[0]!.evidence!.body, /revision A/);
    assert.match(rows[1]!.evidence!.body, /passed/);
    assert.deepEqual(await resumed.call(dispatch, pair1), r1);
    await resumed.call(comment, { cardId: storyId, body: "Reviewed both Tasks at revision A. Ready for acceptance." });
    await resumed.call(moveCard, { id: storyId, status: "review" });
    await expect(200, move(task, "done"));
    assert.match((await expect<{ error: string }>(400, move(storyId, "done"))).error, new RegExp("#" + check));
    await expect(200, move(check, "done"));
    await expect(200, move(storyId, "done"));
    await expect(400, move(task, "todo"));
    const retry = await expect<{ id: number; status: string; assignee: { id: number } }>(201, request("POST", cards, submission));
    assert.deepEqual([retry.id, retry.status, retry.assignee.id], [task, "done", developer]);
    assert.equal((await server.counts()).runs, 4);
  } finally {
    await Promise.all([a.stop(), b.stop()]);
  }
  const before = await list();
  await server.restart();
  assert.deepEqual(await list(), before);
  assert.equal((await expect<{ status: string }>(200, request("GET", story))).status, "done");
  const comments = await expect<{ body: string }[]>(200, request("GET", story + "/comments"));
  assert.match(comments.at(-1)!.body, /Ready for acceptance/);
});

test("a concurrent close cannot miss a new Task, and an accepted Story cannot gain one", postgresTest, async t => {
  const { request, expect, db } = await planningServer(t);
  const { id: project } = await expect<{ id: number }>(201, request("POST", "/projects", { name: "Work" }));
  const { id } = await expect<{ id: number }>(201, request("POST", `/projects/${project}/cards`, { title: "Story" }));
  await expect(200, request("POST", `/cards/${id}/story`, {}));
  const writer = await db.connect();
  try {
    await writer.query("BEGIN");
    await writer.query("INSERT INTO cards (project_id,parent_id,status,title) VALUES ($1,$2,'todo','Concurrent work')", [project,id]);
    const close = db.query("UPDATE cards SET status='done' WHERE id=$1", [id]);
    await writer.query("COMMIT");
    await assert.rejects(close, /^error: Finish Task #\d+ before closing this Story\.$/);
    await db.query("UPDATE cards SET status='done' WHERE parent_id=$1", [id]);

    await writer.query("BEGIN");
    await writer.query("UPDATE cards SET status='done' WHERE id=$1", [id]);
    const add = request("POST", `/projects/${project}/cards`, { title: "Late work", parentId: id });
    await writer.query("COMMIT");
    await expect(400, add);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM cards WHERE parent_id=$1", [id])).rows[0].n, 1);
  } finally {
    await writer.query("ROLLBACK");
    writer.release();
  }
});

test("Task creation after the original assignee leaves the workspace", postgresTest, async t => {
  const { request, expect, db } = await planningServer(t);
  const { id: projectId } = await expect<{ id: number }>(201, request("POST", "/projects", { name: "Replay" }));
  const path = `/projects/${projectId}/cards`;
  const { id: parentId } = await expect<{ id: number }>(201, request("POST", path, { title: "Story" }));
  await expect(200, request("POST", `/cards/${parentId}/story`, {}));
  const { id: assigneeId } = await expect<{ id: number }>(201, request("POST", "/agents", { name: "Former worker", start: "computer" }));
  const original = { parentId, title: "Assigned Task", assigneeId, clientRequestId: randomUUID() };
  const task = await expect<{ id: number }>(201, request("POST", path, original));
  await expect(204, request("DELETE", `/agents/${assigneeId}`));

  await t.test("the original key returns the current unassigned Task", async () => {
    const saved = await expect<{ id: number; assignee: unknown }>(201, request("POST", path, original));
    assert.deepEqual([saved.id, saved.assignee], [task.id, null]);
  });

  await t.test("a fresh key cannot assign a new Task to the departed worker", async () => {
    await expect(404, request("POST", path, { ...original, clientRequestId: randomUUID() }));
    assert.equal((await db.query("SELECT id FROM cards WHERE parent_id = $1", [parentId])).rowCount, 1);
    assert.equal((await db.query("SELECT task_id FROM story_task_requests WHERE story_id = $1", [parentId])).rowCount, 1);
    assert.equal((await db.query("SELECT id FROM runs")).rowCount, 0);
  });
});
