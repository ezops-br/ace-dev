import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { planningClaim } from "../../daemon/domain/planning.js";
import { draftScope, type Plan, type PlanDraft, type PublicPlan } from "../domain/planning.js";
import { planningServer, postgresTest, turn } from "./testing/planning-server.js";

test(
  "a phase graph survives old clients, private full and targeted proposals, and ordered publication after restart",
  postgresTest,
  async (t) => {
    const fixture = await planningServer(t);
    const { db, peer, request, expect, counts } = fixture;
    const p = (await expect<{ id: number }>(201, request("POST", "/projects", { name: "Graph project" }))).id;
    const root = "/projects/" + p + "/plans";
    const created = await expect<Plan>(201, request("POST", root, { ...turn("Reviewed brief"), shareScope: true }));
    const room = root + "/" + created.id;
    const reader = () => expect<PublicPlan>(200, request("GET", room, undefined, peer.cookie));
    const patch = (revision: number, draft: PlanDraft) => request("PATCH", room, { revision, ...draft });
    const design = { id: randomUUID(), label: "Design" }, build = { id: randomUUID(), label: "Build" };
    const first = { key: randomUUID(), title: "Agree the scope", description: "First line." };
    const last = { key: randomUUID(), title: "Implement", description: "Before\n```mermaid\nflowchart LR\n A-->B\n```\nAfter" };
    const flat: PlanDraft = { title: "A release", overview: last.description, assumptions: [], tasks: [last, first] };
    const graph: PlanDraft = {
      ...flat,
      phases: [design, build],
      tasks: [{ ...last, phaseId: build.id, dependsOn: [first.key] }, { ...first, phaseId: design.id, dependsOn: [] }],
    };
    const old = await expect<Plan>(200, patch(1, flat));
    assert.equal(old.revision, 2);
    assert.deepEqual(draftScope(old), flat);
    const saved = await expect<Plan>(200, patch(2, graph));
    assert.equal(saved.revision, 3);
    const publicGraph = await reader();
    assert.deepEqual(draftScope(publicGraph), graph);
    assert.ok(!("turns" in publicGraph));
    const inherited = await expect<Plan>(200, patch(3, flat));
    assert.equal(inherited.revision, 3);
    assert.deepEqual(draftScope(inherited), graph);
    await expect(409, patch(2, { ...graph, phases: [build, design] }));
    const invalid: PlanDraft[] = [
      { ...graph, phases: [design, design] },
      { ...graph, tasks: [{ ...last, phaseId: randomUUID() }] },
      { ...graph, tasks: [{ ...last, dependsOn: [randomUUID()] }] },
      { ...graph, tasks: [{ ...last, dependsOn: [last.key] }] },
      { ...graph, tasks: [{ ...last, dependsOn: [first.key, first.key] }, first] },
      { ...graph, tasks: [{ ...last, dependsOn: [first.key] }, { ...first, dependsOn: [last.key] }] },
      { ...flat, tasks: [last] },
    ];
    for (const attempt of invalid) await expect(400, patch(3, attempt));
    assert.deepEqual(await reader(), publicGraph);
    const clear = { ...flat, phases: [], tasks: flat.tasks.map((task) => ({ ...task, phaseId: null, dependsOn: [] })) };
    assert.deepEqual(draftScope(await expect<Plan>(200, patch(3, clear))), clear);
    const structured = await expect<Plan>(200, patch(4, graph));
    assert.equal(structured.revision, 5);
    const agent = await expect<{ id: number }>(201, request("POST", "/agents", { name: "Planner", start: "computer" }));
    const machine = await expect<{ computer: { id: number }; token: string }>(
      201,
      request("POST", "/computers", { name: "Graph workstation" }),
    );
    const target = { agentId: agent.id, computerId: machine.computer.id };
    const command = (path: string, body: unknown = {}) =>
      fetch(fixture.url + "/api/daemon/planning" + path, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + machine.token },
        body: JSON.stringify(body),
      });
    const take = async (graphAware: boolean) =>
      (await expect<{ request: unknown }>(200, command(graphAware ? "/take?graph=1&subscriptionPlanning=1" : "/take?subscriptionPlanning=1"))).request;
    const submit = (kind: "plan" | "refine", revision: number, taskKey?: string) =>
      expect<Plan>(
        200,
        request("POST", room + "/turns", {
          ...turn("Private request"),
          ...target,
          kind,
          revision,
          taskKey,
        }),
      );
    assert.equal(await take(false), null);
    const beforeProposal = await reader();
    await submit("plan", 5);
    const legacy = planningClaim.parse(await take(false));
    assert.deepEqual(legacy.draft, flat);
    await expect(
      204,
      command("/" + legacy.id + "/complete", {
        claimToken: legacy.claimToken,
        text: "Transport fixture",
        draft: { ...flat, title: "Reviewed revision" },
      }),
    );
    assert.deepEqual(await reader(), beforeProposal);
    const proposed = (await expect<Plan>(200, request("GET", room))).turns.at(-1)!.proposal!;
    assert.deepEqual(proposed.draft, { ...graph, title: "Reviewed revision" });
    assert.equal((await expect<Plan>(200, patch(proposed.revision, proposed.draft))).revision, 6);
    assert.equal(await take(true), null);
    await submit("refine", 6, last.key);
    const aware = planningClaim.parse(await take(true));
    assert.deepEqual(aware.draft, proposed.draft);
    const edited = { ...last, description: "Updated diagram\n" + last.description };
    const finish = "/" + aware.id + "/complete";
    await expect(
      400,
      command(finish, { claimToken: aware.claimToken, text: "Forbidden graph mutation", task: { ...edited, dependsOn: [] } }),
    );
    await expect(204, command(finish, { claimToken: aware.claimToken, text: "Refined text fixture", task: edited }));
    const refined = (await expect<Plan>(200, request("GET", room))).turns.at(-1)!.proposal!;
    const approved = { ...proposed.draft, tasks: [{ ...graph.tasks[0]!, description: edited.description }, graph.tasks[1]!] };
    assert.deepEqual(refined.draft, approved);
    assert.equal(refined.taskKey, last.key);
    assert.equal((await reader()).revision, 6);
    assert.equal((await expect<Plan>(200, patch(refined.revision, refined.draft))).revision, 7);
    assert.deepEqual(await counts(), { cards: 0, runs: 0 });
    const publish = () => expect<Plan>(200, request("POST", room + "/publish", { revision: 7 }));
    const [one, two] = await Promise.all([publish(), publish()]);
    assert.deepEqual(one.cardIds, two.cardIds);
    assert.equal(one.cardIds.length, 2);
    assert.deepEqual((await db.query("SELECT phases,tasks FROM plans WHERE id=$1", [created.id])).rows, [{
      phases: approved.phases,
      tasks: approved.tasks,
    }]);
    assert.deepEqual(
      (await db.query("SELECT id,title,description,status,assignee_id FROM cards ORDER BY id")).rows,
      approved.tasks.map((task, i) => ({
        id: one.cardIds[i],
        title: task.title,
        description: task.description,
        status: "todo",
        assignee_id: null,
      })),
    );
    await fixture.restart();
    assert.deepEqual(draftScope(await reader()), approved);
    assert.deepEqual((await publish()).cardIds, one.cardIds);
    assert.deepEqual(await counts(), { cards: 2, runs: 0 });
  },
);
