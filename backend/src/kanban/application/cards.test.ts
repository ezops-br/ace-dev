import assert from "node:assert/strict";
import { test } from "node:test";
import { CardTextConflict, STATUSES } from "../domain/card.js";
import { Forbidden, Invalid, NotFound } from "../domain/errors.js";
import type { Actor } from "../domain/permission.js";
import type { Member } from "../domain/card.js";
import { cards } from "./cards.js";
import type { Members } from "./ports.js";
import { memoryCardStore, memoryProjectStore } from "./memory-stores.js";

const WS = 1;
const OTHER_WS = 2;

const owner: Actor = { userId: 1, kind: "human", role: "owner" };
const member: Actor = { userId: 2, kind: "human", role: "member" };
const agent: Actor = { userId: 3, kind: "agent", role: "member" };
const ana: Member = { id: owner.userId, name: "Ana", kind: "human", ownerId: null, start: null };
const ben: Member = { id: member.userId, name: "Ben", kind: "human", ownerId: null, start: null };
const bot: Member = { id: agent.userId, name: "Bot", kind: "agent", ownerId: owner.userId, start: "computer" };
/** User 4 belongs to the other workspace only. */
const zoe: Member = { id: 4, name: "Zoe", kind: "human", ownerId: null, start: null };
const members: Members = {
  list: async (workspaceId) => (workspaceId === WS ? [ana, ben, bot] : [zoe]),
};
const assignRefusal = new Forbidden(
  "An agent can assign a card only to itself, not to another user and not to nobody.",
);
const everyone = { owner, member, agent };
const toDone = new Forbidden("Only a human can move a card to done.");

/** Use cases over empty stores, plus project 1 in workspace 1 and project 2 in workspace 2. */
async function setup() {
  const projectStore = memoryProjectStore();
  const { id: projectId } = await projectStore.insert({ workspaceId: WS, name: "P", description: "" });
  const { id: otherProjectId } = await projectStore.insert({ workspaceId: OTHER_WS, name: "Q", description: "" });
  return { uc: cards(memoryCardStore(projectStore), projectStore, members), projectId, otherProjectId };
}

test("a human's new card with no assignee starts with their default agent; an agent's card and an explicit choice do not", async () => {
  for (const managedAgent of [false, true]) {
    const projectStore = memoryProjectStore();
    const { id: projectId } = await projectStore.insert({ workspaceId: WS, name: "P", description: "" });
    // Ana chose her agent Bot; Ben chose none. ACE (id 9) is the default only with a managed agent.
    const asked: unknown[] = [];
    const store = memoryCardStore(projectStore, undefined, async (workspaceId, defaultFor) => {
      asked.push([workspaceId, defaultFor]);
      return defaultFor.humanId === owner.userId ? bot.id : defaultFor.managedAgent ? 9 : null;
    });
    const uc = cards(store, projectStore, { list: async () => [ana, ben, bot, { ...bot, id: 9, name: "ACE", ownerId: null, managed: true }] }, managedAgent);

    assert.equal((await uc.create(WS, owner, { projectId, title: "A" })).assignee?.id, bot.id);
    assert.equal((await uc.create(WS, member, { projectId, title: "B" })).assignee?.id ?? null, managedAgent ? 9 : null);
    assert.equal((await uc.create(WS, owner, { projectId, title: "C", assigneeId: null })).assignee, null);
    assert.equal((await uc.create(WS, owner, { projectId, title: "D", assigneeId: ben.id })).assignee?.id, ben.id);
    assert.equal((await uc.create(WS, agent, { projectId, title: "E", assigneeId: bot.id })).assignee?.id, bot.id);
    assert.deepEqual(asked, [
      [WS, { humanId: owner.userId, managedAgent }],
      [WS, { humanId: member.userId, managedAgent }],
    ]);
  }
});

test("create uses defaults: empty description, status todo", async () => {
  const { uc, projectId } = await setup();
  const card = await uc.create(WS, owner, { projectId, title: "A" });
  assert.deepEqual(
    {
      id: card.id,
      projectId: card.projectId,
      title: card.title,
      description: card.description,
      status: card.status,
    },
    { id: 1, projectId, title: "A", description: "", status: "todo" },
  );
});

test("create accepts a description and a status", async () => {
  const { uc, projectId } = await setup();
  const card = await uc.create(WS, owner, { projectId, title: "A", description: "d", status: "backlog" });
  assert.equal(card.description, "d");
  assert.equal(card.status, "backlog");
});

test("create and update reject an empty or blank title", async () => {
  const { uc, projectId } = await setup();
  await assert.rejects(uc.create(WS, owner, { projectId, title: "" }), /Title must not be empty/);
  await assert.rejects(uc.create(WS, owner, { projectId, title: "  \n" }), /Title must not be empty/);
  const { id } = await uc.create(WS, owner, { projectId, title: "A" });
  await assert.rejects(uc.update(WS, owner, id, { title: " " }), /Title must not be empty/);
  assert.equal((await uc.read(WS, id)).title, "A");
});

test("create and list fail when the project is missing", async () => {
  const { uc } = await setup();
  await assert.rejects(uc.create(WS, owner, { projectId: 99, title: "A" }), /Project 99 not found/);
  await assert.rejects(uc.list(WS, 99), /Project 99 not found/);
});

test("update with no fields is an error", async () => {
  const { uc, projectId } = await setup();
  const { id } = await uc.create(WS, owner, { projectId, title: "A" });
  await assert.rejects(uc.update(WS, owner, id, {}), /Nothing to update/);
});

test("read returns the card, or fails when it is missing", async () => {
  const { uc, projectId } = await setup();
  const { id } = await uc.create(WS, owner, { projectId, title: "A" });
  assert.equal((await uc.read(WS, id)).title, "A");
  await assert.rejects(uc.read(WS, 99), /Card 99 not found/);
});

test("list returns the cards of one project by id, or only one status", async () => {
  const { uc, projectId, otherProjectId } = await setup();
  await uc.create(WS, owner, { projectId, title: "A" });
  await uc.create(OTHER_WS, owner, { projectId: otherProjectId, title: "Z" });
  await uc.create(WS, owner, { projectId, title: "B", status: "done" });
  assert.deepEqual((await uc.list(WS, projectId)).map((c) => c.title), ["A", "B"]);
  assert.deepEqual((await uc.list(WS, projectId, "done")).map((c) => c.title), ["B"]);
});

test("update changes only the given fields", async () => {
  const { uc, projectId } = await setup();
  const { id } = await uc.create(WS, owner, { projectId, title: "A", description: "d" });
  const card = await uc.update(WS, owner, id, { title: "B" });
  assert.deepEqual([card.title, card.description, card.status], ["B", "d", "todo"]);
  await assert.rejects(uc.update(WS, owner, 99, { title: "X" }), /Card 99 not found/);
});

test("guarded text saves preserve independent edits and reject stale same-field changes", async () => {
  const { uc, projectId } = await setup();
  const { id } = await uc.create(WS, owner, { projectId, title: "A", description: "old" });
  await uc.update(WS, owner, id, { assigneeId: bot.id });
  await Promise.all([
    uc.update(WS, owner, id, { title: "B", expected: { title: "A" } }),
    uc.update(WS, member, id, { description: "new", expected: { description: "old" } }),
  ]);
  await assert.rejects(
    uc.update(WS, member, id, { title: "C", assigneeId: null, expected: { title: "A" } }),
    (error) => error instanceof CardTextConflict && error.current.title === "B" && error.current.description === "new",
  );
  await assert.rejects(uc.update(WS, owner, id, { title: "D", expected: { description: "new" } }), Invalid);
  const current = await uc.read(WS, id);
  assert.deepEqual([current.title, current.description, current.assignee?.id], ["B", "new", bot.id]);
});

test("update moves a card from any status to any status", async () => {
  const { uc, projectId } = await setup();
  const { id } = await uc.create(WS, owner, { projectId, title: "A" });
  for (const from of STATUSES) {
    for (const to of STATUSES) {
      await uc.update(WS, owner, id, { status: from });
      assert.equal((await uc.update(WS, owner, id, { status: to })).status, to);
    }
  }
});

test("update changes the title and the status in one step", async () => {
  const { uc, projectId } = await setup();
  const { id } = await uc.create(WS, owner, { projectId, title: "A", description: "d" });
  const card = await uc.update(WS, owner, id, { title: "B", status: "in_progress" });
  assert.deepEqual([card.title, card.description, card.status], ["B", "d", "in_progress"]);
});

const API_PR = "https://github.com/acme/api/pull/1";
const WEB_PR = "https://github.com/acme/web/pull/2";

test("a card has many PRs, oldest first; the same address is kept once; nothing else changes", async () => {
  const { uc, projectId } = await setup();
  const created = await uc.create(WS, owner, { projectId, title: "A", description: "d" });
  assert.deepEqual(created.prs, []);
  const one = await uc.addPr(WS, created.id, API_PR);
  assert.deepEqual(one, { ...created, prs: [{ id: 1, url: API_PR, state: null }] });
  await uc.addPr(WS, created.id, WEB_PR);
  const again = await uc.addPr(WS, created.id, API_PR);
  assert.deepEqual(again.prs, [{ id: 1, url: API_PR, state: null }, { id: 2, url: WEB_PR, state: null }]);
  // Another field leaves them as they are.
  assert.deepEqual((await uc.update(WS, owner, created.id, { title: "B" })).prs, again.prs);
  assert.deepEqual((await uc.list(WS, projectId))[0]!.prs, again.prs);
});

test("a PR is removed by its id; an id the card does not have is not found", async () => {
  const { uc, projectId } = await setup();
  const { id } = await uc.create(WS, owner, { projectId, title: "A" });
  const { id: other } = await uc.create(WS, owner, { projectId, title: "B" });
  await uc.addPr(WS, id, API_PR);
  await uc.addPr(WS, other, WEB_PR);
  await assert.rejects(uc.removePr(WS, id, 2), new NotFound("PR 2 not found."));
  assert.deepEqual((await uc.removePr(WS, id, 1)).prs, []);
  await assert.rejects(uc.removePr(WS, id, 1), new NotFound("PR 1 not found."));
  assert.deepEqual((await uc.read(WS, other)).prs, [{ id: 2, url: WEB_PR, state: null }]);
});

test("a PR address must be an http or https URL", async () => {
  const { uc, projectId } = await setup();
  const { id } = await uc.create(WS, owner, { projectId, title: "A" });
  await assert.rejects(uc.addPr(WS, id, "ftp://host/pull/1"), Invalid);
  await assert.rejects(uc.addPr(WS, id, "nope"), /PR address must be an http or https URL/);
  assert.deepEqual((await uc.read(WS, id)).prs, []);
});

test("the wall: the PRs of a card of another workspace look missing and stay untouched", async () => {
  const { uc, projectId } = await setup();
  const { id } = await uc.create(WS, owner, { projectId, title: "A" });
  await uc.addPr(WS, id, API_PR);
  const missing = new NotFound(`Card ${id} not found.`);
  await assert.rejects(uc.addPr(OTHER_WS, id, WEB_PR), missing);
  await assert.rejects(uc.removePr(OTHER_WS, id, 1), missing);
  assert.deepEqual((await uc.read(WS, id)).prs, [{ id: 1, url: API_PR, state: null }]);
});

test("a broken rule is Invalid and a missing id is NotFound", async () => {
  const { uc, projectId } = await setup();
  await assert.rejects(uc.create(WS, owner, { projectId, title: "" }), Invalid);
  await assert.rejects(uc.update(WS, owner, 1, {}), NotFound);
  await assert.rejects(uc.read(WS, 99), NotFound);
  await assert.rejects(uc.list(WS, 99), NotFound);
});

test("remove deletes the card, or fails when it is missing", async () => {
  const { uc, projectId } = await setup();
  const { id } = await uc.create(WS, owner, { projectId, title: "A" });
  await uc.remove(WS, owner, id);
  await assert.rejects(uc.read(WS, id), /not found/);
  await assert.rejects(uc.remove(WS, owner, id), /not found/);
});

test("the wall: a project of another workspace looks missing on create and list", async () => {
  const { uc, projectId } = await setup();
  await uc.create(WS, owner, { projectId, title: "A" });
  await assert.rejects(
    uc.create(OTHER_WS, owner, { projectId, title: "X" }),
    new NotFound(`Project ${projectId} not found.`),
  );
  await assert.rejects(uc.list(OTHER_WS, projectId), new NotFound(`Project ${projectId} not found.`));
  assert.deepEqual((await uc.list(WS, projectId)).map((c) => c.title), ["A"]);
});

test("the wall: a card of another workspace looks missing and stays untouched", async () => {
  const { uc, projectId } = await setup();
  const card = await uc.create(WS, owner, { projectId, title: "A" });
  // The same error as for an id that does not exist.
  const missing = new NotFound(`Card ${card.id} not found.`);
  await assert.rejects(uc.read(OTHER_WS, card.id), missing);
  await assert.rejects(uc.update(OTHER_WS, owner, card.id, { title: "X" }), missing);
  await assert.rejects(uc.update(OTHER_WS, owner, card.id, { status: "done" }), missing);
  await assert.rejects(uc.remove(OTHER_WS, owner, card.id), missing);
  assert.deepEqual(await uc.read(WS, card.id), card);
});

test("every kind of caller may create, read, list, edit and move to any status but done", async () => {
  for (const [name, actor] of Object.entries(everyone)) {
    const { uc, projectId } = await setup();
    const { id } = await uc.create(WS, actor, { projectId, title: "A" });
    assert.equal((await uc.read(WS, id)).title, "A", name);
    assert.equal((await uc.list(WS, projectId)).length, 1, name);
    assert.equal((await uc.update(WS, actor, id, { title: "B", description: "d" })).title, "B", name);
    for (const status of STATUSES.filter((s) => s !== "done")) {
      assert.equal((await uc.update(WS, actor, id, { status })).status, status, name);
    }
  }
});

test("a human, owner or member, may move a card to done and delete it", async () => {
  for (const actor of [owner, member]) {
    const { uc, projectId } = await setup();
    const { id } = await uc.create(WS, actor, { projectId, title: "A" });
    assert.equal((await uc.update(WS, actor, id, { status: "done" })).status, "done");
    assert.equal((await uc.create(WS, actor, { projectId, title: "B", status: "done" })).status, "done");
    await uc.remove(WS, actor, id);
    await assert.rejects(uc.read(WS, id), NotFound);
  }
});

test("an agent may not put a card in done or delete it, and the card stays as it was", async () => {
  const { uc, projectId } = await setup();
  const card = await uc.update(WS, owner, (await uc.create(WS, owner, { projectId, title: "A" })).id, {
    status: "review",
  });
  await assert.rejects(uc.update(WS, agent, card.id, { status: "done" }), toDone);
  // Nothing of a refused edit is saved, not even its other fields.
  await assert.rejects(uc.update(WS, agent, card.id, { title: "X", status: "done" }), toDone);
  await assert.rejects(uc.create(WS, agent, { projectId, title: "B", status: "done" }), toDone);
  await assert.rejects(uc.remove(WS, agent, card.id), new Forbidden("Only a human can delete a card."));
  assert.deepEqual(await uc.read(WS, card.id), card);
  assert.equal((await uc.list(WS, projectId)).length, 1);
  // An agent may still work on a card a human closed, and reopen it.
  await uc.update(WS, owner, card.id, { status: "done" });
  assert.equal((await uc.update(WS, agent, card.id, { status: "in_progress" })).status, "in_progress");
});

test("the wall comes first: a forbidden action on a card of another workspace is not found", async () => {
  const { uc, projectId } = await setup();
  const card = await uc.create(WS, owner, { projectId, title: "A" });
  const missing = new NotFound(`Card ${card.id} not found.`);
  await assert.rejects(uc.update(OTHER_WS, agent, card.id, { status: "done" }), missing);
  await assert.rejects(uc.remove(OTHER_WS, agent, card.id), missing);
  await assert.rejects(
    uc.create(OTHER_WS, agent, { projectId, title: "X", status: "done" }),
    new NotFound(`Project ${projectId} not found.`),
  );
  assert.deepEqual(await uc.read(WS, card.id), card);
});

test("a new card has no assignee", async () => {
  const { uc, projectId } = await setup();
  assert.equal((await uc.create(WS, owner, { projectId, title: "A" })).assignee, null);
});

test("update sets, changes and clears the assignee, and touches nothing else", async () => {
  const { uc, projectId } = await setup();
  const created = await uc.create(WS, owner, { projectId, title: "A", description: "d" });
  // An update with only the assignee is valid. The answer shows id, name and kind.
  const set = await uc.update(WS, owner, created.id, { assigneeId: bot.id });
  assert.deepEqual(set, { ...created, assignee: bot });
  const changed = await uc.update(WS, owner, created.id, { assigneeId: ben.id });
  assert.deepEqual(changed.assignee, ben);
  // Another field leaves it as it is, and read and list show it too.
  assert.deepEqual((await uc.update(WS, owner, created.id, { title: "B" })).assignee, ben);
  assert.deepEqual((await uc.read(WS, created.id)).assignee, ben);
  assert.deepEqual((await uc.list(WS, projectId)).map((c) => c.assignee), [ben]);
  const cleared = await uc.update(WS, owner, created.id, { assigneeId: null });
  assert.equal(cleared.assignee, null);
  assert.equal((await uc.read(WS, created.id)).assignee, null);
});

test("a user who is not a member of the card workspace is refused like an unknown user", async () => {
  const { uc, projectId } = await setup();
  const card = await uc.update(WS, owner, (await uc.create(WS, owner, { projectId, title: "A" })).id, {
    assigneeId: ana.id,
  });
  await assert.rejects(uc.update(WS, owner, card.id, { assigneeId: 99 }), new NotFound("User 99 not found."));
  await assert.rejects(
    uc.update(WS, owner, card.id, { assigneeId: zoe.id }),
    new NotFound(`User ${zoe.id} not found.`),
  );
  // Nothing of a refused edit is saved, not even its other fields.
  await assert.rejects(uc.update(WS, member, card.id, { title: "X", assigneeId: zoe.id }), NotFound);
  assert.deepEqual(await uc.read(WS, card.id), card);
});

test("a human, owner or member, may give a card to any member or to nobody", async () => {
  for (const actor of [owner, member]) {
    const { uc, projectId } = await setup();
    const { id } = await uc.create(WS, actor, { projectId, title: "A" });
    for (const to of [ana, ben, bot]) {
      assert.deepEqual((await uc.update(WS, actor, id, { assigneeId: to.id })).assignee, to);
    }
    assert.equal((await uc.update(WS, actor, id, { assigneeId: null })).assignee, null);
  }
});

test("an agent may give a card only to itself, and a refused card stays as it was", async () => {
  const { uc, projectId } = await setup();
  const { id } = await uc.create(WS, owner, { projectId, title: "A" });
  const card = await uc.update(WS, agent, id, { assigneeId: bot.id });
  assert.deepEqual(card.assignee, bot);
  await assert.rejects(uc.update(WS, agent, id, { assigneeId: ana.id }), assignRefusal);
  await assert.rejects(uc.update(WS, agent, id, { assigneeId: null }), assignRefusal);
  await assert.rejects(uc.update(WS, agent, id, { title: "X", assigneeId: ben.id }), assignRefusal);
  // The limit comes before the member check: an agent learns nothing about other user ids.
  await assert.rejects(uc.update(WS, agent, id, { assigneeId: 99 }), assignRefusal);
  assert.deepEqual(await uc.read(WS, id), card);
  // An agent may still edit a card that a human gave to someone else.
  await uc.update(WS, owner, id, { assigneeId: ana.id });
  assert.deepEqual((await uc.update(WS, agent, id, { title: "B" })).assignee, ana);
});

test("the wall comes first for an assignment too", async () => {
  const { uc, projectId } = await setup();
  const card = await uc.create(WS, owner, { projectId, title: "A" });
  const missing = new NotFound(`Card ${card.id} not found.`);
  await assert.rejects(uc.update(OTHER_WS, owner, card.id, { assigneeId: zoe.id }), missing);
  await assert.rejects(uc.update(OTHER_WS, agent, card.id, { assigneeId: null }), missing);
  assert.deepEqual(await uc.read(WS, card.id), card);
});

test("initial assignment has the same membership and agent permission rules as later assignment", async () => {
  const { uc, projectId } = await setup();
  const input = { projectId, title: "Assigned on creation" };
  await assert.rejects(uc.create(WS, agent, { ...input, assigneeId: ben.id }), assignRefusal);
  await assert.rejects(uc.create(WS, owner, { ...input, assigneeId: zoe.id }), /not found/);
  assert.equal((await uc.create(WS, agent, { ...input, assigneeId: bot.id })).assignee?.id, bot.id);
});
