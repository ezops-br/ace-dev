import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { Conversation, Plan, PlanDraft, PlanSummary } from "../domain/planning.js";
import { planningClaim } from "../../daemon/domain/planning.js";
import type { AgentChoice } from "../domain/planning-agent.js";
import { planningServer, postgresTest, turn } from "./testing/planning-server.js";

test("signed-in planning API on a dedicated PostgreSQL database", postgresTest, async (t) => {
  const fixture = await planningServer(t);
  const { db, w, other, mario, peer, outsider, request, expect, counts } = fixture;
  const p = (await expect<{ id: number }>(201, request("POST", "/projects", { name: "Board" }))).id;
  const second = (await expect<{ id: number }>(201, request("POST", "/projects", { name: "Second" }))).id;
  const foreign =
    (await expect<{ id: number }>(201, request("POST", "/projects", { name: "Outside" }, outsider.cookie, other))).id;
  const root = "/projects/" + p + "/plans";
  const initial = turn("Original brief 💬\nKeep the legacy decisions.  ");
  const publicBrief = "Project-safe deliverable";
  const first = await expect<Conversation>(201, request("POST", "/conversations", initial));
  const chat = "/conversations/" + first.id;
  let room = "";
  let receipt: Plan;
  const draft: PlanDraft = {
    title: "Release",
    overview: "Only the agreed work.",
    assumptions: ["Access exists."],
    tasks: [
      { key: randomUUID(), title: "First task", description: "Details one" },
      { key: randomUUID(), title: "Second task", description: "Details two" },
    ],
  };

  await t.test("starting a chat is atomic and personal, validates context, and retries without creating a card, run or extra turn", async () => {
    await expect(200, fetch(fixture.url + "/api/me", { headers: { cookie: mario.cookie } }));
    await expect(401, fetch(fixture.url + "/api/me"));
    assert.deepEqual(first.turns.map((entry) => [entry.role, entry.text]), [["user", initial.text]]);
    assert.equal(first.projectId, null);
    assert.equal(first.plan, null);
    assert.equal(first.turns[0]!.work, null);
    const attempts = await Promise.all(
      Array.from({ length: 3 }, () => expect<Conversation>(201, request("POST", "/conversations", initial))),
    );
    for (const attempt of attempts) assert.deepEqual(attempt, first);
    const scoped = { ...turn("Start together"), projectId: p };
    const [one, two] = await Promise.all([1, 2].map(() => expect<Conversation>(201, request("POST", "/conversations", scoped))));
    assert.deepEqual(one, two);
    assert.equal(one.turns.length, 1);
    assert.equal(one.projectId, p);
    await expect(409, request("POST", "/conversations", { ...initial, projectId: p }));
    await expect(409, request("POST", "/conversations", { ...initial, text: "Different request" }));
    await expect(409, request("POST", "/conversations/" + one.id + "/plan", { projectId: second, brief: publicBrief }));
    await expect(404, request("POST", "/conversations", { ...turn("Outside"), projectId: foreign }));
    await expect(400, request("POST", "/conversations", turn("  ")));
    await expect(400, request("POST", "/conversations", { ...turn("Forged"), role: "assistant" }));
    await expect(400, request("POST", "/conversations", { ...turn("Bad key"), clientRequestId: "bad" }));
    await expect(400, request("POST", "/conversations", turn("A\u0000B")));
    assert.deepEqual(await expect(200, request("GET", "/conversations", undefined, peer.cookie)), []);
    await expect(401, request("GET", chat, undefined, ""));
    await expect(404, request("GET", chat, undefined, outsider.cookie));
    await expect(404, request("GET", chat, undefined, mario.cookie, other));
    await expect(404, request("POST", chat + "/turns", turn("Private"), peer.cookie));
    await expect(404, request("POST", chat + "/plan", { projectId: p, brief: publicBrief }, peer.cookie));
    assert.deepEqual(await counts(), { cards: 0, runs: 0 });
  });

  await t.test("an append racing handoff is wholly before or after its immutable source snapshot", async () => {
    const decision = turn("We decided to keep existing cards.");
    const [a, b] = await Promise.all([1, 2].map(() => expect<Conversation>(200, request("POST", chat + "/turns", decision))));
    assert.deepEqual(a, b);
    assert.equal(a.turns.length, 2);
    await expect(409, request("POST", chat + "/turns", { ...decision, text: "Reused key" }));
    await expect(404, request("POST", chat + "/plan", { projectId: foreign, brief: publicBrief }));
    const [c, one, two] = await Promise.all([
      expect<Conversation>(200, request("POST", chat + "/turns", turn("At handoff"))),
      expect<Plan>(200, request("POST", chat + "/plan", { projectId: p, brief: publicBrief })),
      expect<Plan>(200, request("POST", chat + "/plan", { projectId: p, brief: publicBrief })),
    ]);
    assert.deepEqual(one, two);
    assert.ok([2, 3].includes(one.sourceTurns.length));
    assert.deepEqual(one.sourceTurns, c.turns.slice(0, one.sourceTurns.length));
    assert.deepEqual(one.turns, []);
    assert.deepEqual(one.tasks, []);
    assert.equal(one.brief, publicBrief);
    assert.equal(one.overview, publicBrief);
    assert.equal(one.sourceConversationId, first.id);
    assert.equal(one.revision, 1);
    room = root + "/" + one.id;
    await expect(200, request("POST", chat + "/turns", turn("After the handoff")));
    assert.deepEqual((await expect<Conversation>(200, request("GET", chat))).plan, { id: one.id, projectId: p });
    assert.deepEqual((await expect<Plan>(200, request("GET", room))).sourceTurns, one.sourceTurns);
    assert.deepEqual(await expect(200, request("POST", chat + "/plan", { projectId: p, brief: publicBrief })), one);
    await expect(409, request("POST", chat + "/plan", { projectId: second, brief: publicBrief }));
    assert.deepEqual(await counts(), { cards: 0, runs: 0 });
  });

  await t.test("lists, details, notes, draft edits and publication enforce the caller, project and workspace", async () => {
    for (const list of [root, "/plans"]) {
      const summaries = await expect<PlanSummary[]>(200, request("GET", list, undefined, peer.cookie));
      assert.deepEqual(summaries.map((s) => [s.title, s.access, s.visibility]), [[publicBrief, "reader", "project"]]);
    }
    const shared = await expect<Record<string, unknown>>(200, request("GET", room, undefined, peer.cookie));
    for (const field of ["sourceConversationId", "sourceTurns", "turns", "work", "proposal"]) {
      assert.equal(field in shared, false);
    }
    assert.equal(shared.brief, publicBrief);
    assert.ok(!JSON.stringify(shared).includes("legacy decisions"));
    assert.deepEqual(await expect(200, request("GET", "/projects/" + second + "/plans")), []);
    await expect(404, request("GET", "/projects/" + foreign + "/plans"));
    await expect(404, request("POST", "/projects/" + foreign + "/plans", { ...turn("Wrong project"), shareScope: true }));
    assert.equal((await expect<PlanSummary[]>(200, request("GET", "/plans"))).length, 1);
    for (
      const [method, suffix, body] of [
        ["GET", "", undefined],
        ["PATCH", "", { revision: 1, ...draft }],
        ["POST", "/turns", { ...turn("Private"), kind: "chat" }],
        ["POST", "/publish", { revision: 1 }],
      ] as const
    ) {
      await expect(method === "GET" ? 200 : 403, request(method, room + suffix, body, peer.cookie));
      await expect(404, request(method, room + suffix, body, mario.cookie, other));
      await expect(404, request(method, room.replace("/projects/" + p + "/", "/projects/" + second + "/") + suffix, body));
    }
    const memberChat = await expect<Conversation>(201, request("POST", "/conversations", initial, peer.cookie));
    assert.notEqual(memberChat.id, first.id);
    await expect(404, request("GET", "/conversations/" + memberChat.id));
    await expect(400, request("POST", room + "/publish", { revision: 1 }));
    await expect(400, request("PATCH", room, { revision: 1, ...draft, tasks: [draft.tasks[0], draft.tasks[0]] }));
    await expect(400, request("PATCH", room, { revision: 1, ...draft, cardIds: [42] }));
    await expect(400, request("PATCH", room, { revision: 1, ...draft, tasks: [{ ...draft.tasks[0], title: " " }] }));
    assert.equal((await expect<Plan>(200, request("GET", room))).revision, 1);
  });

  await t.test("room notes are independent of scope, and simultaneous edits accept exactly one complete revision", async () => {
    const note = { ...turn("Refine the scope manually."), kind: "chat" };
    const [one, two] = await Promise.all([1, 2].map(() => expect<Plan>(200, request("POST", room + "/turns", note))));
    assert.deepEqual(one, two);
    assert.deepEqual(one.turns.map(({ role, text }) => [role, text]), [["user", note.text]]);
    assert.equal(one.revision, 1);
    await expect(409, request("POST", room + "/turns", { ...note, text: "Reused key" }));
    assert.ok(!(await expect<Conversation>(200, request("GET", chat))).turns.some(({ text }) => text === note.text));
    const choices = [draft, { ...draft, overview: "An alternative scope" }];
    const results = await Promise.all(choices.map((scope) => request("PATCH", room, { revision: 1, ...scope })));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const accepted = choices[results.findIndex((r) => r.status === 200)]!;
    const current = await expect<Plan>(200, request("GET", room));
    assert.equal(current.revision, 2);
    assert.equal(current.overview, accepted.overview);
    assert.deepEqual(current.tasks, draft.tasks);
    assert.equal(current.brief, publicBrief);
    assert.deepEqual(await expect(200, request("PATCH", room, { revision: 2, ...accepted })), current);
    await expect(409, request("POST", room + "/publish", { revision: 1 }));
    assert.deepEqual(await counts(), { cards: 0, runs: 0 });
  });

  await t.test("a failure on the second card rolls back the first; concurrent publications replay one ordered receipt and queue zero runs", async () => {
    await db.query("ALTER TABLE cards ADD CONSTRAINT fail_second_test_card CHECK (title <> 'Second task')");
    try {
      await expect(500, request("POST", room + "/publish", { revision: 2 }));
      assert.deepEqual(await counts(), { cards: 0, runs: 0 });
      const original = await expect<Plan>(200, request("GET", room));
      assert.equal(original.status, "draft");
      assert.deepEqual(original.cardIds, []);
    } finally {
      await db.query("ALTER TABLE cards DROP CONSTRAINT fail_second_test_card");
    }
    const copies = await Promise.all(
      Array.from({ length: 6 }, () => expect<Plan>(200, request("POST", room + "/publish", { revision: 2 }))),
    );
    receipt = copies[0]!;
    for (const copy of copies) assert.deepEqual(copy, receipt);
    assert.equal(receipt.status, "published");
    assert.equal(receipt.revision, 2);
    assert.equal(new Set(receipt.cardIds).size, 2);
    assert.deepEqual(await counts(), { cards: 2, runs: 0 });
    const cards = (await db.query("SELECT id,project_id,title,description,status,assignee_id FROM cards ORDER BY id")).rows;
    assert.deepEqual(
      cards,
      draft.tasks.map((task, i) => ({
        id: receipt.cardIds[i],
        project_id: p,
        title: task.title,
        description: task.description,
        status: "todo",
        assignee_id: null,
      })),
    );
    const visible = await expect<{ id: number }[]>(200, request("GET", "/projects/" + p + "/cards", undefined, peer.cookie));
    assert.deepEqual(visible.map((c) => c.id), receipt.cardIds);
    await expect(200, request("GET", room, undefined, peer.cookie));
    await expect(409, request("PATCH", room, { revision: 2, ...draft }));
    await expect(409, request("POST", room + "/publish", { revision: 1 }));
  });

  await t.test("a fresh server reloads the source, the exact published revision and its receipt", async () => {
    await fixture.restart();
    assert.deepEqual(await expect(200, request("GET", room)), receipt);
    assert.deepEqual(await expect(200, request("POST", room + "/publish", { revision: 2 })), receipt);
    const note = await expect<Plan>(200, request("POST", room + "/turns", { ...turn("After publication"), kind: "chat" }));
    assert.equal(note.revision, receipt.revision);
    assert.deepEqual(note.cardIds, receipt.cardIds);
    assert.deepEqual(await counts(), { cards: 2, runs: 0 });
  });

  await t.test("pre-card transport binds agent, computer and owner, keeps offline input and accepts a real protocol result exactly once", async () => {
    const agent = await expect<{ id: number }>(201, request("POST", "/agents", { name: "Local planner", start: "computer" }));
    const ownHand = await expect<{ id: number }>(201, request("POST", "/agents", { name: "Manual", start: "hand" }));
    const peerAgent = await expect<{ id: number }>(
      201,
      request("POST", "/agents", { name: "Peer worker", start: "computer" }, peer.cookie),
    );
    type Device = { computer: { id: number; name: string }; token: string };
    const device = (name: string, cookie = mario.cookie) => expect<Device>(201, request("POST", "/computers", { name }, cookie));
    const a = await device("First laptop"),
      b = await device("Second laptop"),
      foreignMachine = await device("Peer laptop", peer.cookie);
    const call = (token: string, path: string, body: unknown = {}) =>
      fetch(fixture.url + "/api/daemon/planning" + path, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + token },
        body: JSON.stringify(body),
      });
    const poll = (token: string, available = true) => expect<{ request: unknown }>(200, call(token, "/take?subscriptionPlanning=1", { available }));
    const claim = async (token: string) => planningClaim.parse((await poll(token)).request);
    const target = { agentId: agent.id, computerId: a.computer.id };
    const otherTarget = { agentId: agent.id, computerId: b.computer.id };
    const ready = async () => expect<AgentChoice[]>(200, request("GET", "/planning/agents"));
    assert.equal((await ready())[0]!.connected, false);
    for (const machine of [a, b, foreignMachine]) assert.equal((await poll(machine.token)).request, null);
    assert.deepEqual((await ready()).map((x) => x.id), [agent.id]);
    assert.deepEqual((await ready())[0]!.computers.map((c) => [c.id, c.connected]), [[a.computer.id, true], [
      b.computer.id,
      true,
    ]]);
    await db.query("UPDATE planning_computers SET seen_at=now()-interval '31 seconds' WHERE computer_id=$1", [a.computer.id]);
    assert.equal((await ready())[0]!.computers[0]!.connected, false);
    await poll(a.token);
    await expect(400, request("POST", "/conversations", { ...turn("Missing computer"), agentId: agent.id }));
    await expect(
      404,
      request("POST", "/conversations", { ...turn("Wrong account"), agentId: peerAgent.id, computerId: a.computer.id }),
    );
    await expect(
      404,
      request("POST", "/conversations", { ...turn("Wrong device"), agentId: agent.id, computerId: foreignMachine.computer.id }),
    );
    await expect(
      404,
      request("POST", "/conversations", { ...turn("Wrong start"), agentId: ownHand.id, computerId: a.computer.id }),
    );
    const peerInput = { ...turn("Peer private text"), agentId: peerAgent.id, computerId: a.computer.id,
      image: await readFile(new URL("../../../test/fixtures/checkpoint/a.png", import.meta.url), "base64") };
    await expect(404, request("POST", "/conversations", peerInput, peer.cookie));
    await expect(201, request("POST", "/conversations", { ...peerInput, computerId: foreignMachine.computer.id }, peer.cookie));
    assert.deepEqual(await expect(200, call(a.token, "/take?images=1&subscriptionPlanning=1")), { request: null });
    const sandbox = randomUUID();
    await db.query(
      "INSERT INTO tokens(user_id,workspace_id,run_id,computer_name,token_hash) VALUES ($1,$2,91,'Cloud sandbox',$3)",
      [mario.user, w, createHash("sha256").update(sandbox).digest("hex")],
    );
    await expect(403, call(sandbox, "/take?subscriptionPlanning=1"));

    const opening = { ...turn("Private transport fixture"), ...target };
    const created = await expect<Conversation>(201, request("POST", "/conversations", opening));
    const url = "/conversations/" + created.id;
    assert.deepEqual(created.turns[0]!.work, {
      ...target,
      agentName: "Local planner",
      computerName: "First laptop",
      state: "queued",
      reason: null,
    });
    await expect(409, request("POST", "/conversations", { ...opening, ...otherTarget }));
    assert.equal((await poll(b.token)).request, null);
    assert.equal((await poll(foreignMachine.token)).request, null);
    await expect(200, request("POST", url + "/turns", turn("Later private note")));
    const secondRoom = await expect<Conversation>(201, request("POST", "/conversations", {
      ...turn("Work already claimed on the second laptop"), ...otherTarget,
    }));
    const inFlight = await claim(b.token);
    const queueRow = async () => (await db.query("SELECT * FROM planning_requests WHERE turn_id=$1", [created.turns[0]!.id])).rows;
    const beforeSwitch = await queueRow();
    assert.equal(beforeSwitch[0].state, "queued");
    await db.query("UPDATE planning_computers SET seen_at=now()-interval '1 minute' WHERE computer_id=$1", [a.computer.id]);
    await fixture.restart({ ACE_DISABLE_SUBSCRIPTION_PLANNING: "1" });
    assert.deepEqual(await poll(a.token), { request: null });
    assert.equal((await ready())[0]!.computers[0]!.connected, false);
    assert.deepEqual(await queueRow(), beforeSwitch);
    assert.deepEqual((await db.query("SELECT available,seen_at > now()-interval '30 seconds' AS fresh FROM planning_computers WHERE computer_id=$1", [a.computer.id])).rows, [{ available: false, fresh: true }]);
    await expect(204, call(b.token, "/" + inFlight.id + "/renew", { claimToken: inFlight.claimToken }));
    await expect(204, call(b.token, "/" + inFlight.id + "/complete", { claimToken: inFlight.claimToken, text: "Settled while off" }));
    assert.equal((await expect<Conversation>(200, request("GET", "/conversations/" + secondRoom.id))).turns.at(-1)?.text, "Settled while off");
    const saved = await expect<Conversation>(200, request("GET", url));
    assert.deepEqual(saved.turns.map(turn => turn.text), [opening.text, "Later private note"]);
    await fixture.restart();
    assert.deepEqual(await poll(b.token), { request: null });
    const active = await claim(a.token);
    assert.equal(active.kind, "chat");
    assert.equal(active.draft, null);
    assert.deepEqual(active.turns, [{ role: "user", text: opening.text }]);
    assert.equal((await ready())[0]!.computers[0]!.connected, false);
    const confirmation = { claimToken: active.claimToken, text: "Transport fixture reply" };
    await expect(404, call(b.token, "/" + active.id + "/renew", { claimToken: active.claimToken }));
    await expect(404, call(foreignMachine.token, "/" + active.id + "/complete", confirmation));
    await expect(204, call(a.token, "/" + active.id + "/renew", { claimToken: active.claimToken }));
    await expect(400, call(a.token, "/" + active.id + "/complete", { ...confirmation, draft }));
    for (const result of await Promise.all([1, 2].map(() => call(a.token, "/" + active.id + "/complete", confirmation)))) {
      assert.equal(result.status, 204);
    }
    await expect(409, call(a.token, "/" + active.id + "/complete", { ...confirmation, text: "Different reply" }));
    const replied = await expect<Conversation>(200, request("GET", url));
    assert.deepEqual(replied.turns.map((x) => x.role), ["user", "user", "assistant"]);
    assert.equal(replied.turns[0]!.work!.state, "completed");
    assert.equal(replied.turns[2]!.agentName, "Local planner");
    assert.equal(replied.turns[2]!.text, confirmation.text);
    assert.deepEqual((await expect<Conversation>(201, request("POST", "/conversations", opening))).turns, replied.turns);

    await poll(a.token, false);
    const unsent = { ...turn("Explicit offline retry"), ...target };
    const offline = await expect<Conversation>(200, request("POST", url + "/turns", unsent));
    const waiting = offline.turns.at(-1)!;
    assert.equal(waiting.work?.state, "offline");
    assert.equal((await poll(a.token)).request, null);
    const retryUrl = url + "/turns/" + waiting.id + "/retry";
    const retry = { clientRequestId: randomUUID(), ...otherTarget };
    const retried = await expect<Conversation>(200, request("POST", retryUrl, retry));
    assert.equal(retried.turns.at(-1)!.work?.computerId, b.computer.id);
    assert.equal(retried.turns.length, offline.turns.length);
    await expect(200, request("POST", retryUrl, retry));
    await expect(409, request("POST", retryUrl, { ...retry, ...target }));
    await expect(409, request("POST", retryUrl, { ...target, clientRequestId: randomUUID() }));
    assert.equal((await poll(a.token)).request, null);
    const claimedB = await claim(b.token);
    await db.query("UPDATE planning_requests SET expires_at=clock_timestamp()-interval '2 minutes' WHERE id=$1", [claimedB.id]);
    await expect(409, call(b.token, "/" + claimedB.id + "/complete", { claimToken: claimedB.claimToken, text: "Late fixture" }));
    assert.equal((await poll(b.token)).request, null);
    assert.equal((await expect<Conversation>(200, request("GET", url))).turns.at(-1)!.work?.state, "failed");
    await expect(200, request("POST", retryUrl, { clientRequestId: randomUUID(), ...otherTarget }));
    await expect(204, request("DELETE", "/computers/" + b.computer.id));
    assert.equal((await expect<Conversation>(200, request("GET", url))).turns.at(-1)!.work?.state, "offline");
    await expect(401, call(b.token, "/take?subscriptionPlanning=1"));
    assert.equal((await poll(a.token)).request, null);
    const switched = await expect<Conversation>(200, request("POST", retryUrl, { clientRequestId: randomUUID(), ...target }));
    assert.equal(switched.turns.at(-1)!.work?.computerName, "First laptop");
    const last = await claim(a.token);
    await expect(204, request("PATCH", "/agents/" + agent.id, { start: "hand" }));
    await expect(409, call(a.token, "/" + last.id + "/renew", { claimToken: last.claimToken }));
    await expect(409, call(a.token, "/" + last.id + "/complete", { claimToken: last.claimToken, text: "Discarded fixture" }));
    assert.equal((await expect<Conversation>(200, request("GET", url))).turns.length, switched.turns.length);
    assert.deepEqual(await counts(), { cards: 2, runs: 0 });
  });

  await t.test("creator-only plan proposals use authorized context and apply through strict PATCH without leaking or rewriting public scope", async () => {
    const agent = await expect<{ id: number }>(201, request("POST", "/agents", { name: "Planning fixture", start: "computer" }));
    const { computer, token } = await expect<{ computer: { id: number }; token: string }>(
      201,
      request("POST", "/computers", { name: "Plan laptop" }),
    );
    const target = { agentId: agent.id, computerId: computer.id };
    const machine = (path: string, body: unknown = {}) =>
      fetch(fixture.url + "/api/daemon/planning" + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + token,
        },
        body: JSON.stringify(body),
      });
    const poll = async () => (await expect<{ request: unknown }>(200, machine("/take?subscriptionPlanning=1"))).request;
    assert.equal(await poll(), null);
    const raw = "Private source sentinel";
    const chat = await expect<Conversation>(201, request("POST", "/conversations", turn(raw)));
    const reviewed = "Approved team brief";
    const created = await expect<Plan>(
      200,
      request("POST", "/conversations/" + chat.id + "/plan", { projectId: p, brief: reviewed }),
    );
    await expect(
      409,
      request("POST", "/conversations/" + chat.id + "/plan", { projectId: p, brief: "Different reviewed brief" }),
    );
    const url = root + "/" + created.id;
    const view = () => expect<Record<string, unknown>>(200, request("GET", url, undefined, peer.cookie));
    const before = await view();
    assert.deepEqual([before.brief, before.title, before.overview], [reviewed, reviewed, reviewed]);
    assert.equal(JSON.stringify(before).includes(raw), false);
    const add = (kind: string, text: string, extra: Record<string, unknown> = {}) =>
      expect<Plan>(200, request("POST", url + "/turns", { ...turn(text), ...target, kind, ...extra }));
    await add("chat", "Private room fixture");
    const roomChat = planningClaim.parse(await poll());
    assert.equal(roomChat.kind, "chat");
    assert.equal(roomChat.draft?.title, reviewed);
    assert.deepEqual(roomChat.turns.map((t) => t.text), ["Private room fixture"]);
    await expect(204, machine("/" + roomChat.id + "/complete", { claimToken: roomChat.claimToken, text: "Room fixture answer" }));
    assert.deepEqual(await view(), before);
    assert.equal(await poll(), null);
    await add("plan", "Generate a private draft", { revision: 1 });
    const full = planningClaim.parse(await poll());
    assert.equal(full.kind, "plan");
    assert.deepEqual(full.turns.map((t) => t.text), [
      raw,
      "Private room fixture",
      "Room fixture answer",
      "Generate a private draft",
    ]);
    await expect(
      204,
      machine("/" + full.id + "/complete", { claimToken: full.claimToken, text: "Draft transport fixture", draft }),
    );
    assert.deepEqual(await view(), before);
    const proposed = await expect<Plan>(200, request("GET", url));
    assert.equal(proposed.revision, 1);
    const proposal = proposed.turns.at(-1)!.proposal!;
    assert.deepEqual(proposal, { revision: 1, taskKey: null, draft });
    const saved = await expect<Plan>(200, request("PATCH", url, { revision: proposal.revision, ...proposal.draft }));
    assert.equal(saved.revision, 2);
    const key = draft.tasks[0]!.key;
    for (const index of [0, 1]) {
      const rev = 2 + index;
      assert.equal(await poll(), null);
      const preRefine = await view();
      const note = await add("refine", "Private refinement " + index, { revision: rev, taskKey: key });
      assert.deepEqual(note.turns.at(-1)!.intent, { kind: "refine", revision: rev, taskKey: key });
      const cmd = planningClaim.parse(await poll());
      assert.equal(cmd.kind, "refine");
      assert.equal(cmd.taskKey, key);
      assert.equal(cmd.turns[0]!.text, raw);
      assert.equal(cmd.turns.at(-1)!.text, "Private refinement " + index);
      const edit = { ...draft.tasks[0]!, description: "Revised " + index };
      await expect(
        204,
        machine("/" + cmd.id + "/complete", { claimToken: cmd.claimToken, text: "Targeted fixture", task: edit }),
      );
      assert.deepEqual(await view(), preRefine);
      const detail = await expect<Plan>(200, request("GET", url));
      const proposed = detail.turns.at(-1)!.proposal!;
      assert.deepEqual(proposed, { revision: rev, taskKey: key, draft: { ...draft, tasks: [edit, draft.tasks[1]] } });
      const stored =
        (await db.query("SELECT proposal FROM planning_turns WHERE id=$1", [detail.turns.at(-1)!.id])).rows[0]!.proposal;
      assert.deepEqual(stored, proposed);
      // A historical wider proposal must also be safe on reads before a strict save.
      await db.query(
        `UPDATE planning_turns SET proposal=jsonb_set(jsonb_set(proposal,'{draft,sourceTurns}','["private"]'),
        '{draft,tasks,0,private}','true') WHERE id=$1`,
        [detail.turns.at(-1)!.id],
      );
      const cleaned = (await expect<Plan>(200, request("GET", url))).turns.at(-1)!.proposal!;
      assert.deepEqual(cleaned, proposed);
      const applied = await expect<Plan>(200, request("PATCH", url, { revision: cleaned.revision, ...cleaned.draft }));
      assert.equal(applied.revision, rev + 1);
      assert.deepEqual(applied.tasks, [edit, draft.tasks[1]]);
    }
    assert.equal(await poll(), null);
    const asked = await add("refine", "Keep a stale result private", { revision: 4, taskKey: key });
    const stale = planningClaim.parse(await poll());
    await expect(200, request("PATCH", url, { revision: 4, ...draft, title: "New manual revision" }));
    await expect(
      409,
      machine("/" + stale.id + "/complete", { claimToken: stale.claimToken, text: "Late fixture", task: draft.tasks[0] }),
    );
    await expect(
      409,
      request("POST", url + "/turns/" + asked.turns.at(-1)!.id + "/retry", { clientRequestId: randomUUID(), ...target }),
    );
    const final = await expect<Plan>(200, request("GET", url));
    assert.equal(final.title, "New manual revision");
    assert.equal(final.turns.at(-1)!.work?.reason, "revision_changed");
    assert.equal(await poll(), null);
    await add("chat", "Question about this version");
    await expect(200, request("PATCH", url, { revision: 5, ...draft, title: "Changed before claim" }));
    const snapshot = planningClaim.parse(await poll());
    assert.equal(snapshot.kind, "chat");
    assert.equal(snapshot.draft?.title, "New manual revision");
    assert.equal(snapshot.turns.some((t) => t.text === raw), false);
    await expect(204, machine("/" + snapshot.id + "/fail", { claimToken: snapshot.claimToken, reason: "interrupted" }));
    assert.equal(await poll(), null);
    const directInput = { ...turn("Explicit shared drafting intake"), ...target, shareScope: true };
    const intake = await expect<Plan>(201, request("POST", root, directInput));
    assert.deepEqual(intake.turns[0]!.intent, { kind: "plan", revision: 1, taskKey: null });
    assert.deepEqual(intake.turns[0]!.work?.computerId, computer.id);
    const direct = planningClaim.parse(await poll());
    assert.equal(direct.kind, "plan");
    assert.equal(direct.brief, directInput.text);
    assert.deepEqual(direct.turns, [{ role: "user", text: directInput.text }]);
    await expect(
      204,
      machine("/" + direct.id + "/complete", { claimToken: direct.claimToken, text: "Initial proposal fixture", draft }),
    );
    const intakeResult = await expect<Plan>(201, request("POST", root, directInput));
    assert.equal(intakeResult.revision, 1);
    assert.equal(intakeResult.tasks.length, 0);
    assert.equal(intakeResult.turns.at(-1)!.proposal?.revision, 1);
    assert.deepEqual(await counts(), { cards: 2, runs: 0 });
  });

  await t.test("direct project starts keep the original brief once, and a save racing publication cannot overwrite the accepted scope", async () => {
    const opening = { ...turn("Direct planning brief"), shareScope: true };
    const [plan, replay] = await Promise.all([1, 2].map(() => expect<Plan>(201, request("POST", root, opening))));
    assert.deepEqual(plan, replay);
    assert.equal(plan.sourceConversationId, null);
    assert.deepEqual(plan.sourceTurns, []);
    assert.deepEqual(plan.turns.map((x) => x.text), [opening.text]);
    assert.equal(plan.brief, opening.text);
    await expect(409, request("POST", root, { ...opening, text: "Changed brief" }));
    await expect(409, request("POST", "/projects/" + second + "/plans", opening));
    const url = root + "/" + plan.id;
    const task = { key: randomUUID(), title: "Before", description: "Before edit" };
    const scope: PlanDraft = { title: "Work", overview: "", assumptions: [], tasks: [task] };
    await expect(200, request("PATCH", url, { revision: 1, ...scope }));
    const [save, publish] = await Promise.all([
      request("PATCH", url, { revision: 2, ...scope, tasks: [{ ...task, title: "After" }] }),
      request("POST", url + "/publish", { revision: 2 }),
    ]);
    assert.deepEqual([save.status, publish.status].sort(), [200, 409]);
    const edited = save.status === 200;
    const result = await expect<Plan>(200, request("POST", url + "/publish", { revision: edited ? 3 : 2 }));
    assert.equal(result.tasks[0]!.title, edited ? "After" : "Before");
    assert.equal(
      (await db.query("SELECT title FROM cards WHERE id = $1", [result.cardIds[0]])).rows[0]?.title,
      result.tasks[0]!.title,
    );
    assert.deepEqual(await counts(), { cards: 3, runs: 0 });
    await expect(400, request("POST", root, turn("Audience not confirmed")));
    // Rows inserted by 0009 have no shared flag. Only an explicit creator review can expose them.
    const old = (await db.query<{ id: number }>(
      `INSERT INTO plans(workspace_id,created_by,project_id,request_id,title,brief,overview)
      VALUES ($1,$2,$3,gen_random_uuid(),'Private title','Private original','Private overview') RETURNING id`,
      [w, mario.user, p],
    )).rows[0]!.id;
    const legacy = root + "/" + old;
    assert.equal((await expect<Plan>(200, request("GET", legacy))).visibility, "private");
    await expect(404, request("GET", legacy, undefined, peer.cookie));
    const peerList = await expect<PlanSummary[]>(200, request("GET", "/plans", undefined, peer.cookie));
    assert.ok(!peerList.some((entry) => entry.id === old));
    const review = { revision: 1, brief: "Approved public brief", ...draft };
    await expect(404, request("POST", legacy + "/share", review, peer.cookie));
    const shared = await expect<Plan>(200, request("POST", legacy + "/share", review));
    assert.equal(shared.id, old);
    assert.equal(shared.revision, 2);
    assert.equal(shared.visibility, "project");
    assert.deepEqual(await expect(200, request("POST", legacy + "/share", review)), shared);
    const reader = await expect<Record<string, unknown>>(200, request("GET", legacy, undefined, peer.cookie));
    assert.equal(reader.access, "reader");
    assert.ok(!JSON.stringify(reader).includes("Private"));
    // A formerly private, already published scope must still match its immutable card receipt.
    await db.query("UPDATE plans SET shared=false WHERE id=$1", [result.id]);
    const publishedReview = {
      revision: result.revision,
      brief: "Reviewed historical brief",
      title: result.title,
      overview: result.overview,
      assumptions: result.assumptions,
      tasks: result.tasks,
    };
    await expect(
      409,
      request("POST", url + "/share", { ...publishedReview, tasks: [{ ...result.tasks[0], description: "Different" }] }),
    );
    const historical = await expect<Plan>(200, request("POST", url + "/share", publishedReview));
    assert.equal(historical.revision, result.revision);
    assert.deepEqual(historical.cardIds, result.cardIds);
    assert.deepEqual(historical.tasks, result.tasks);
    assert.deepEqual(
      (await expect<Plan>(200, request("POST", url + "/publish", { revision: result.revision }))).cardIds,
      result.cardIds,
    );
    assert.deepEqual(await counts(), { cards: 3, runs: 0 });
    await db.query("DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2", [w, mario.user]);
    await expect(404, request("GET", url));
    await expect(404, request("POST", url + "/publish", { revision: result.revision }));
    await db.query("DELETE FROM workspaces WHERE id = $1", [w]);
    assert.equal((await db.query("SELECT count(*)::int AS total FROM planning_turns")).rows[0]?.total, 0);
  });
});
