import assert from "node:assert/strict";
import { test } from "node:test";
import type { DefaultAgent } from "../../identity/domain/agent.js";
import type { Label, Review } from "../domain/board.js";
import type { CardWithRun } from "../domain/run.js";
import { planningServer, postgresTest } from "./testing/planning-server.js";

test("two members file, label, order and review tickets on the existing board", postgresTest, async t => {
  const { request, expect, db, w, other, mario, peer, outsider, counts } = await planningServer(t);
  const project = async (name: string) => (await expect<{ id: number }>(201, request("POST", "/projects", { name }))).id;
  const p = await project("Delivery");
  const q = await project("Separate project");
  const board = "/projects/" + p;
  const file = (body: object) => expect<CardWithRun>(201, request("POST", board + "/cards", body));
  const agent = (await db.query("INSERT INTO users(name,kind,owner_id,start) VALUES ('Tester','agent',$1,'computer') RETURNING id", [peer.user])).rows[0].id;
  await db.query("INSERT INTO workspace_members VALUES ($1,$2,'member')", [w, agent]);

  const first = await file({ title: "First" });
  const second = await file({ title: "Second", assigneeId: agent });
  const third = await file({ title: "Third", assigneeId: peer.user });
  const here = "/cards/" + second.id;
  const read = () => expect<CardWithRun>(200, request("GET", here, undefined, peer.cookie));
  const list = (cookie: string) => expect<CardWithRun[]>(200, request("GET", board + "/cards", undefined, cookie));
  // The first card starts with Mario's default agent: the workspace's ACE in an edition that has
  // one, else nobody (no agent is chosen here).
  const { managedAgentId, defaultAgentId: ace } = await expect<DefaultAgent>(200, request("GET", "/default-agent"));
  assert.deepEqual([first.status, first.assignee?.id ?? null, first.assignee?.managed ?? false, first.run], ["todo", ace, managedAgentId !== null, null]);
  assert.deepEqual([second.status, (await read()).assignee?.id, second.run], ["todo", agent, null]);
  await expect(404, request("POST", board + "/cards", { title: "Wrong member", assigneeId: outsider.user }));
  for (const status of ["backlog", "in_progress", "review", "done"]) {
    assert.equal((await file({ title: status, status })).status, status);
  }
  assert.equal((await counts()).runs, 0);

  const filedInProgress = await expect<CardWithRun>(201, request("POST", board + "/cards",
    { title: "File for my agent", status: "in_progress", assigneeId: agent }, peer.cookie));
  assert.deepEqual([filedInProgress.status, filedInProgress.startBy, filedInProgress.run], ["in_progress", peer.user, null]);
  assert.equal((await counts()).runs, 0);

  const label = (project: number, name: string) =>
    expect<Label>(201, request("POST", "/projects/" + project + "/labels", { name }));
  const billing = await label(p, "Billing");
  const escalation = await label(p, "Escalation");
  const foreign = await label(q, "Billing");
  assert.deepEqual(await label(p, " billing "), billing);
  await expect(400, request("POST", board + "/labels", { name: "  " }));
  await expect(404, request("GET", board + "/labels", undefined, mario.cookie, other));
  const apply = (id: number, labelIds: number[]) => request("PUT", "/cards/" + id + "/labels", { labelIds });
  await expect(204, apply(first.id, [billing.id]));
  await expect(204, apply(second.id, [escalation.id]));
  await expect(404, apply(second.id, [billing.id, foreign.id]));
  assert.deepEqual((await read()).labels, [escalation]);
  for (const cookie of [peer.cookie, mario.cookie]) {
    const rows = await list(cookie);
    assert.deepEqual(rows.filter(c => c.labels?.some(l => l.id === billing.id || l.id === escalation.id)).map(c => c.id), [first.id, second.id]);
  }

  const orderPath = board + "/columns/todo/order";
  const position = { cardId: third.id, anchorId: first.id, side: "before" };
  await expect(204, request("PUT", orderPath, position));
  await expect(204, request("PUT", orderPath, position));
  await expect(400, request("PUT", "/projects/" + q + "/columns/todo/order", position));
  await expect(400, request("PUT", board + "/columns/review/order", position));
  for (const cookie of [peer.cookie, mario.cookie]) {
    const rows = (await list(cookie)).filter(c => c.status === "todo").sort((a,b) => a.manualRank! - b.manualRank!);
    assert.deepEqual(rows.map(c => [c.id, c.assignee?.id ?? null, c.run]), [[third.id, peer.user, null], [first.id, ace, null], [second.id, agent, null]]);
    assert.equal(rows[0]!.updatedAt, third.updatedAt);
  }
  assert.equal((await counts()).runs, 0);

  const backlog = [await file({ title: "Backlog A", status: "backlog" }), await file({ title: "Backlog B", status: "backlog" })];
  await expect(204, request("PUT", board + "/columns/backlog/order", { cardId: backlog[1]!.id, anchorId: backlog[0]!.id, side: "before" }));
  const backlogRead = (await list(peer.cookie)).filter(c => backlog.some(b => b.id === c.id)).sort((a,b) => a.manualRank! - b.manualRank!);
  assert.deepEqual(backlogRead.map(c => c.id), [backlog[1]!.id, backlog[0]!.id]);
  await expect(400, request("PUT", orderPath, { ...position, anchorId: backlog[0]!.id }));
  assert.equal((await counts()).runs, 0);

  const moveToReview = () => expect<CardWithRun>(200, request("PATCH", here, { status: "review" }));
  const one = (await moveToReview()).reviewOccurrence;
  assert.equal(one, 1);
  const reviews = here + "/reviews";
  const change = { decision: "request_changes", reason: "Cover the empty list.", occurrence: one };
  await expect(400, request("POST", reviews, { ...change, reason: "  " }));
  const [a,b] = await Promise.all([1,2].map(() => expect<Review>(200, request("POST", reviews, change, peer.cookie))));
  assert.deepEqual(a,b);
  assert.deepEqual([a.actorId, a.actorName, a.reason], [peer.user, "Teammate", change.reason]);
  assert.ok(Date.parse(a.createdAt));
  assert.equal((await read()).status, "in_progress");
  assert.equal((await counts()).runs, 1); // The agent owner requested changes once.
  await expect(204, apply(second.id, [billing.id]));
  assert.equal((await counts()).runs, 1); // Label changes leave the queued run alone.
  await expect(400, request("POST", reviews, change)); // Another actor cannot claim the receipt.
  assert.equal((await expect<unknown[]>(200, request("GET", here + "/comments"))).length, 1);
  const two = (await moveToReview()).reviewOccurrence;
  assert.equal(two, 2);
  assert.deepEqual(await expect(200, request("POST", reviews, change, peer.cookie)), a); // Late retry.
  assert.equal((await read()).status, "review");
  const approve = { occurrence: two, decision: "approve", reason: "The empty result is covered." };
  await expect(400, request("POST", reviews, { ...approve, reason: " " }));
  const accepted = await expect<Review>(200, request("POST", reviews, approve));
  assert.deepEqual(await expect(200, request("POST", reviews, approve)), accepted);
  await expect(400, request("POST", reviews, { ...approve, decision: "request_changes" }));
  assert.equal((await read()).status, "done");
  assert.deepEqual(await expect(200, request("GET", reviews, undefined, peer.cookie)), [accepted, a]);
  await expect(404, request("GET", reviews, undefined, mario.cookie, other));
  assert.equal((await counts()).runs, 0); // The queued run ended when the card left In progress.

  const three = (await moveToReview()).reviewOccurrence;
  await db.query(`CREATE FUNCTION reject_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'Test failure during receipt'; END $$;
    CREATE TRIGGER reject_receipt BEFORE INSERT ON card_reviews FOR EACH ROW EXECUTE FUNCTION reject_receipt()`);
  assert.equal((await request("POST", reviews, { ...change, occurrence: three }, peer.cookie)).status, 500);
  assert.equal((await read()).status, "review");
  assert.deepEqual(await expect(200, request("GET", reviews)), [accepted, a]);
  assert.equal((await expect<unknown[]>(200, request("GET", here + "/comments"))).length, 1);
  assert.equal((await counts()).runs, 0);
});
