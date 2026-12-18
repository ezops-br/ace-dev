import assert from "node:assert/strict";
import { test } from "node:test";
import { cryptoSecrets } from "../../identity/adapters/crypto-secrets.js";
import { postgresIdentityStore } from "../../identity/adapters/postgres-identity-store.js";
import { identity } from "../../identity/application/identity.js";
import type { IdentityStore } from "../../identity/application/ports.js";
import type { Caller } from "../../identity/domain/caller.js";
import { InvalidUser } from "../../identity/domain/user.js";
import { memoryLog } from "../../log/domain/memory-log.js";
import { cards } from "../application/cards.js";
import { planningServer, postgresTest } from "../entrypoints/testing/planning-server.js";
import { postgresCardStore } from "./postgres-card-store.js";
import { postgresProjectStore } from "./postgres-project-store.js";

// The default agent of a new card on a real database, without HTTP, on both settings of the
// edition: `managedAgent` true (the internal edition) and false (the public one). planningServer
// gives a fresh migrated database; its server is not used here.

/** The stores and use cases on one setting, and a project in workspace `w` for new cards. */
async function onSetting(db: Awaited<ReturnType<typeof planningServer>>["db"], w: number, managedAgent: boolean) {
  const store = postgresIdentityStore(db, undefined, managedAgent);
  const app = identity(store, cryptoSecrets, () => new Date(), null, memoryLog());
  const projects = postgresProjectStore(db);
  const { id: projectId } = await projects.insert({ workspaceId: w, name: `Cards ${managedAgent}`, description: "" });
  const cardCases = cards(postgresCardStore(db), projects, { list: (workspaceId) => store.listMembers(workspaceId) }, managedAgent);
  const newCard = async (humanId: number, input: { assigneeId?: number | null } = {}) =>
    (await cardCases.create(w, { userId: humanId, kind: "human", role: "owner" }, { projectId, title: "New", ...input })).assignee?.id ?? null;
  const managedRows = async (workspaceId = w) =>
    (await db.query("SELECT id FROM users WHERE managed_workspace_id = $1", [workspaceId])).rowCount;
  return { store, app, newCard, managedRows };
}

const human = (userId: number, workspaceId: number): Caller =>
  ({ userId, name: "Human", kind: "human", workspaceId, role: "owner", runId: null, computerName: null, computerId: null });

test("with a managed agent, coalesce(chosen_card_agent, workspace_ace) gives what default_card_agent gives: none chosen, chosen, chosen removed", postgresTest, async t => {
  const { db, w, mario } = await planningServer(t);
  const rules = async () => (await db.query<{ coalesced: number; frozen: number; chosen: number | null }>(
    `SELECT coalesce(chosen_card_agent($1,$2), workspace_ace($1)) AS coalesced, default_card_agent($1,$2) AS frozen,
            chosen_card_agent($1,$2) AS chosen`, [w, mario.user])).rows[0]!;

  const none = await rules();
  const ace = (await db.query<{ id: number }>("SELECT id FROM users WHERE managed_workspace_id = $1", [w])).rows[0]!.id;
  assert.deepEqual(none, { coalesced: ace, frozen: ace, chosen: null });

  const agent = (await db.query<{ id: number }>(
    "INSERT INTO users(name,kind,owner_id,start) VALUES ('Mine','agent',$1,'computer') RETURNING id", [mario.user])).rows[0]!.id;
  await db.query("INSERT INTO workspace_members VALUES ($1,$2,'member')", [w, agent]);
  await db.query("INSERT INTO default_agents VALUES ($1,$2,$3)", [w, mario.user, agent]);
  assert.deepEqual(await rules(), { coalesced: agent, frozen: agent, chosen: agent });

  await db.query("DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2", [w, agent]);
  assert.equal((await db.query("SELECT 1 FROM default_agents WHERE workspace_id = $1", [w])).rowCount, 0);
  assert.deepEqual(await rules(), { coalesced: ace, frozen: ace, chosen: null });
});

test("with a managed agent the stores keep today's rule: ACE is made on first use, is the default, may be chosen, and comes back when the chosen agent goes", postgresTest, async t => {
  const { db, w, other, mario } = await planningServer(t);
  const { app, newCard, managedRows } = await onSetting(db, w, true);
  const caller = human(mario.user, w);
  assert.equal(await managedRows(), 0);

  const first = await app.defaultAgent(caller);
  const ace = first.managedAgentId!;
  assert.deepEqual(first, { managedAgentId: ace, defaultAgentId: ace });
  assert.equal(await newCard(mario.user), ace);
  await app.workspaceRoster(other);
  assert.equal(await managedRows(other), 1);

  const personal = await app.createAgent(caller, { name: "Mine" });
  assert.deepEqual(await app.saveDefaultAgent(caller, personal.id), { managedAgentId: ace, defaultAgentId: personal.id });
  assert.equal(await newCard(mario.user), personal.id);
  assert.equal(await newCard(mario.user, { assigneeId: null }), null);
  assert.deepEqual(await app.saveDefaultAgent(caller, ace), { managedAgentId: ace, defaultAgentId: ace });
  await app.saveDefaultAgent(caller, personal.id);
  await app.removeAgent(caller, personal.id);
  assert.deepEqual(await app.defaultAgent(caller), { managedAgentId: ace, defaultAgentId: ace });
  assert.equal(await newCard(mario.user), ace);
  assert.equal(await managedRows(), 1);
});

test("without a managed agent no way makes ACE: the read, the roster, the save and the card; a card starts with the chosen agent or nobody", postgresTest, async t => {
  const { db, w, other, mario } = await planningServer(t);
  const { app, store, newCard, managedRows } = await onSetting(db, w, false);
  const caller = human(mario.user, w);

  assert.deepEqual(await app.defaultAgent(caller), { managedAgentId: null, defaultAgentId: null });
  assert.equal(await newCard(mario.user), null);
  await app.workspaceRoster(w);
  await app.workspaceRoster(other);
  assert.equal(await store.managedAgent(w), null);

  const personal = await app.createAgent(caller, { name: "Mine" });
  assert.deepEqual(await app.saveDefaultAgent(caller, personal.id), { managedAgentId: null, defaultAgentId: personal.id });
  assert.equal(await newCard(mario.user), personal.id);
  assert.equal(await newCard(mario.user, { assigneeId: null }), null);
  const second = await app.createAgent(caller, { name: "Second" });
  await app.saveDefaultAgent(caller, second.id);
  assert.equal(await newCard(mario.user), second.id);
  assert.equal(await managedRows(), 0);
  assert.equal(await managedRows(other), 0);

  // An ACE of an older volume can not be chosen; the choice stays as it was.
  const ace = (await db.query<{ id: number }>("SELECT workspace_ace($1) AS id", [w])).rows[0]!.id;
  await assert.rejects(app.saveDefaultAgent(caller, ace), InvalidUser);
  assert.equal(await store.saveDefaultAgent(w, mario.user, ace), null);
  assert.deepEqual(await app.defaultAgent(caller), { managedAgentId: null, defaultAgentId: second.id });

  // The chosen agent removed: its row goes and the next card has no assignee.
  await app.removeAgent(caller, second.id);
  assert.deepEqual(await app.defaultAgent(caller), { managedAgentId: null, defaultAgentId: null });
  assert.equal(await newCard(mario.user), null);
});

test("the seed saves its agent as the owner's default in its own transaction and makes no ACE, on both settings", postgresTest, async t => {
  const { db } = await planningServer(t);
  for (const managedAgent of [false, true]) {
    const store = postgresIdentityStore(db, undefined, managedAgent);
    const email = `owner-${managedAgent}@ace.local`;
    const input = { workspace: `Seeded ${managedAgent}`, human: { name: "Owner", email }, agent: "Agent" };
    const preferences = async () => (await db.query("SELECT 1 FROM default_agents")).rowCount;
    const before = await preferences();

    // A failure after the preference is written undoes the whole seed: no workspace, no owner, no preference.
    const failing: IdentityStore = {
      ...store,
      atomic: (work) => store.atomic((writes) => work({
        ...writes,
        async saveDefaultAgent(workspaceId, humanId, agentId) {
          assert.equal(await writes.saveDefaultAgent(workspaceId, humanId, agentId), agentId);
          throw new Error("A failure after the preference.");
        },
      })),
    };
    await assert.rejects(identity(failing, cryptoSecrets, () => new Date(), null, memoryLog()).seed(input), /after the preference/);
    assert.equal((await db.query("SELECT 1 FROM users WHERE email = $1", [email])).rowCount, 0);
    assert.equal((await db.query("SELECT 1 FROM workspaces WHERE name = $1", [input.workspace])).rowCount, 0);
    assert.equal(await preferences(), before);

    const made = await identity(store, cryptoSecrets, () => new Date(), null, memoryLog()).seed(input);
    assert.deepEqual(Object.keys(made!), ["password"]);
    const { rows: [owner] } = await db.query<{ id: number; w: number }>(
      "SELECT u.id, m.workspace_id AS w FROM users u JOIN workspace_members m ON m.user_id = u.id WHERE u.email = $1", [email]);
    const { rows: [agent] } = await db.query<{ id: number }>("SELECT id FROM users WHERE owner_id = $1", [owner!.id]);
    assert.deepEqual((await db.query("SELECT agent_id FROM default_agents WHERE workspace_id = $1 AND human_id = $2", [owner!.w, owner!.id])).rows,
      [{ agent_id: agent!.id }]);
    assert.equal((await db.query("SELECT 1 FROM tokens WHERE user_id = $1", [agent!.id])).rowCount, 0);
    const { newCard, managedRows } = await onSetting(db, owner!.w, managedAgent);
    assert.equal(await managedRows(), 0);
    assert.equal(await newCard(owner!.id), agent!.id);
    assert.equal(await managedRows(), 0);
  }
});
