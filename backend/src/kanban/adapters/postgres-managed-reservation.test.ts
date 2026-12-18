import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { postgresIdentityStore } from "../../identity/adapters/postgres-identity-store.js";
import { memoryLog } from "../../log/domain/memory-log.js";
import { cards } from "../application/cards.js";
import { runs } from "../application/runs.js";
import { postgresCardStore } from "./postgres-card-store.js";
import { postgresProjectStore } from "./postgres-project-store.js";
import { Forbidden } from "../domain/errors.js";
import { MANAGED_START_DENIED, type Run } from "../domain/run.js";
import { planningServer, postgresTest } from "../entrypoints/testing/planning-server.js";
import { postgresRunStore, type ReserveManaged } from "./postgres-run-store.js";

// Contract double for the retired hosted adapter. PostgreSQL still owns the grant, FK and locks.
const reserve: ReserveManaged = async (client, runId, cardId, humanId) => {
  try {
    const receipt = await client.query(`INSERT INTO minimax_run_access(run_id,workspace_id,human_id)
      SELECT $1,g.workspace_id,g.human_id FROM cards c JOIN projects p ON p.id=c.project_id
      JOIN managed_agent_grants g ON g.agent_id=c.assignee_id AND g.workspace_id=p.workspace_id
      WHERE c.id=$2 AND g.human_id=$3`, [runId, cardId, humanId]);
    if (!receipt.rowCount) throw new Forbidden(MANAGED_START_DENIED);
  } catch (error) {
    const pg = error as { code?: string; constraint?: string };
    if (pg.code === "23503" && pg.constraint === "minimax_run_access_workspace_id_human_id_fkey") {
      throw new Forbidden(MANAGED_START_DENIED);
    }
    throw error;
  }
};

test("managed reservation and review image share the caller's transaction", postgresTest, async t => {
  let releaseObserver: (() => void) | undefined;
  t.after(() => releaseObserver?.());
  const { db, w, mario, peer, request, expect } = await planningServer(t);
  const observer = await db.connect();
  releaseObserver = () => observer.release();
  const { id: project } = await expect<{ id: number }>(201, request("POST", "/projects", { name: "Contract" }));
  const { id: agent } = (await db.query("SELECT workspace_ace($1) AS id", [w])).rows[0];
  const { id } = await expect<{ id: number }>(201, request("POST", `/projects/${project}/cards`, { title: "Review", assigneeId: agent }));
  await db.query("UPDATE cards SET status='in_progress' WHERE id=$1", [id]);
  await db.query(`INSERT INTO card_reviews(card_id,occurrence,decision,reason,actor_id,actor_name,image,pending_image_agent)
    SELECT id,review_occurrence,'request_changes','Update', $2,'Owner',decode('00','hex'),assignee_id FROM cards WHERE id=$1`, [id, mario.user]);
  const card = { id, status: "in_progress" as const, assigneeId: agent, managedBy: mario.user };
  const decide = (active: Run | null) => ({ end: null, queueFor: active ? null : agent });
  const settle = (operation?: ReserveManaged) => postgresRunStore(db, operation).settle(card, "cloud", decide);
  const grant = () => db.query("INSERT INTO minimax_grants VALUES ($1,$2)", [w, mario.user]);
  const revoke = () => observer.query("DELETE FROM minimax_grants WHERE workspace_id=$1 AND human_id=$2", [w, mario.user]);
  async function snapshot() {
    return (await observer.query(`SELECT pending_image_agent,image_run_id,
      (SELECT count(*)::int FROM runs WHERE card_id=$1) AS runs,
      (SELECT count(*)::int FROM minimax_run_access a JOIN runs r ON r.id=a.run_id WHERE r.card_id=$1) AS receipts
      FROM card_reviews WHERE card_id=$1`, [id])).rows[0];
  }
  const initial = { pending_image_agent: agent, image_run_id: null, runs: 0, receipts: 0 };
  const denied = new Forbidden(MANAGED_START_DENIED);
  await assert.rejects(settle(), denied);
  await assert.rejects(settle(reserve), denied);
  assert.deepEqual(await snapshot(), initial);

  await grant();
  // DELETE is visible to its own session only. The reservation SELECT still sees the grant.
  // Wait for PostgreSQL to report the FK lock wait before committing the concurrent revocation.
  await observer.query("BEGIN");
  await revoke();
  const outcome = assert.rejects(settle(reserve), denied);
  try {
    let blocked = false;
    for (let i = 0; !blocked && i < 200; i++) {
      blocked = (await observer.query(`SELECT EXISTS(SELECT FROM pg_stat_activity
        WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS blocked`)).rows[0].blocked;
      if (!blocked) await delay(10);
    }
    assert.equal(blocked, true);
  } finally {
    await observer.query("COMMIT");
    await outcome;
  }
  assert.deepEqual(await snapshot(), initial);
  await grant();
  await assert.rejects(settle(async (...args) => {
    await reserve(...args);
    await args[0].query("SELECT 1/0");
  }), { code: "22012" });
  assert.deepEqual(await snapshot(), initial);
  await assert.rejects(postgresRunStore(db, reserve).settle({ ...card, status: "todo" }, "cloud", decide), /card changed/i);
  assert.deepEqual(await snapshot(), initial);

  await db.query(`CREATE FUNCTION fail_review_commit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture commit failure'; END $$;
    CREATE CONSTRAINT TRIGGER fail_review_commit AFTER UPDATE ON card_reviews
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fail_review_commit()`);
  const plan = {};
  const launches: Promise<void>[] = [];
  let checks = 0;
  const store = postgresRunStore(db, async (...args) => {
    await reserve(...args);
    assert.deepEqual(await snapshot(), initial);
  });
  const useCases = runs(store, cards(postgresCardStore(db), postgresProjectStore(db), { list: async () => [{ id: agent, name: "ACE", kind: "agent", start: "cloud", managed: true, ownerId: null }] }),
    { create: async () => assert.fail(), revoke: async () => {} }, {
      async check() { checks++; return { problem: null, plan }; },
      async launch(run, _agent, _workspace, _project, chosen) {
        assert.equal(chosen, plan);
        launches.push(snapshot().then(rows => {
          assert.deepEqual(rows, { pending_image_agent: null, image_run_id: run.id, runs: 1, receipts: 1 });
        }));
      },
    }, memoryLog());
  const start = () => useCases.startManaged(w, { userId: mario.user, kind: "human", role: "owner" }, id);
  await assert.rejects(start(), /fixture commit failure/);
  assert.deepEqual(await snapshot(), initial);
  assert.equal(launches.length, 0);
  await db.query("DROP TRIGGER fail_review_commit ON card_reviews");
  await start();
  await Promise.all(launches);
  assert.equal(launches.length, 1);
  assert.equal(checks, 2);
  const [queued] = await store.active([id]);
  assert.ok(queued);
  assert.deepEqual(await snapshot(), { pending_image_agent: null, image_run_id: queued.id, runs: 1, receipts: 1 });
  assert.equal((await settle(reserve)).queued, null);
  const bind = (runId = queued.id) => observer.query(`UPDATE minimax_run_access k SET token_hash='fixture'
    FROM managed_run_authority a WHERE a.run_id=k.run_id AND k.run_id=$1 AND k.token_hash IS NULL`, [runId]);
  assert.equal(await store.take([agent], w, { start: "cloud", id: queued.id }, null, "historical", true), null);
  assert.equal((await bind()).rowCount, 1);
  assert.equal(await store.take([agent], w, { start: "computer", id: null }, ["claude"], "local"), null);
  assert.equal((await store.take([agent], w, { start: "cloud", id: queued.id }, null, "Cloud sandbox", true))?.id, queued.id);
  const identityStore = postgresIdentityStore(db);
  await identityStore.insertRunToken(agent, w, "managed-run-fixture", queued.id, null);
  await identityStore.insertRunToken(mario.user, w, "managed-sandbox-fixture", queued.id, "Cloud sandbox");
  assert.equal((await identityStore.findToken("managed-run-fixture"))?.caller.userId, agent);
  assert.equal((await identityStore.findToken("managed-sandbox-fixture"))?.caller.userId, mario.user);
  await assert.rejects(identityStore.insertRunToken(peer.user, w, "wrong-owner-fixture", queued.id, "Cloud sandbox"), { code: "42501" });
  await store.setWait(queued.id, { text: "Continue?", choices: ["Yes"], answer: null });
  await db.query("INSERT INTO minimax_grants VALUES ($1,$2)", [w, peer.user]);
  await expect(403, request("POST", "/cards/" + id + "/answer", { to: "Continue?", choice: 0 }, peer.cookie));
  await expect(200, request("POST", "/cards/" + id + "/answer", { to: "Continue?", choice: 0 }));
  await revoke();
  assert.equal((await bind()).rowCount, 0);
  await grant();
  assert.equal((await bind()).rowCount, 0);
  assert.deepEqual((await observer.query("SELECT state FROM runs WHERE id=$1", [queued.id])).rows, [{ state: "stopped" }]);

  assert.equal(await identityStore.findToken("managed-run-fixture"), null);
  assert.equal(await identityStore.findToken("managed-sandbox-fixture"), null);
  const again = (await settle(reserve)).queued;
  assert.ok(again);
  await revoke(); // Grant lost between reservation commit and launch.
  assert.equal((await bind(again.id)).rowCount, 0);
  await grant();
  assert.equal((await bind(again.id)).rowCount, 0);
});
