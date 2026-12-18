import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { nextTime, type Schedule } from "../domain/schedule.js";
import { planningServer, postgresTest } from "./testing/planning-server.js";

test("schedule owner actions serialize across two servers, including the timer's committed claim", postgresTest, async t => {
  const { db, w, other, mario, peer, request, expect, counts, replica } = await planningServer(t);
  const project = (await db.query("INSERT INTO projects(workspace_id,name) VALUES ($1,'Reports') RETURNING id", [w])).rows[0].id;
  async function agent(owner: number) {
    const { rows } = await db.query("INSERT INTO users(name,kind,owner_id,start) VALUES ('Reporter','agent',$1,'computer') RETURNING id", [owner]);
    await db.query("INSERT INTO workspace_members VALUES ($1,$2,'member')", [w, rows[0].id]);
    return rows[0].id as number;
  }
  const agentId = await agent(peer.user);
  const input = { agentId, title: "Report", brief: "Summarize.", at: "01:45", days: [1,2,3,4,5,6,7], timeZone: "UTC" };
  const create = () => expect<Schedule>(201, request("POST", `/projects/${project}/schedules`, input, peer.cookie));
  const row = await create();
  const path = `/schedules/${row.id}`;
  const patch = (body: unknown) => request("PATCH", path, body, peer.cookie);
  const fire = () => request("POST", path + "/fire", {}, peer.cookie);
  for (const [method, suffix, body] of [["PATCH", "", { enabled: false }], ["POST", "/fire", {}], ["DELETE", "", undefined]] as const) {
    await expect(403, request(method, path + suffix, body, mario.cookie));
    await expect(404, request(method, path + suffix, body, mario.cookie, other));
  }
  for (const bad of [{}, { ...input, enabled: true }, { ...input, projectId: project }, { ...input, days: [] }]) await expect(400, patch(bad));
  await expect(403, patch({ ...input, agentId: await agent(mario.user) }));
  assert.equal((await expect<Schedule>(200, patch({ enabled: false }))).nextAt, null);
  const second = await replica();
  const pressOn = (url: string) => fetch(url + "/api/workspaces/" + w + path + "/fire", { method: "POST", headers: { cookie: peer.cookie } });
  type Reply = { outcome: string; schedule: Schedule };
  // Hold the winner inside INSERT, then wait until the other server is waiting on its schedule row.
  const gate = await db.connect();
  await gate.query("SELECT pg_advisory_lock(100)");
  await db.query(`CREATE FUNCTION hold_card() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_xact_lock(100); RETURN NEW; END $$;
    CREATE TRIGGER hold_card BEFORE INSERT ON cards FOR EACH ROW EXECUTE FUNCTION hold_card()`);
  async function waiting(query: string) {
    for (let i = 0; i < 200; i++) {
      if ((await db.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query ILIKE $1", [query])).rowCount) return;
      await delay(20);
    }
    assert.fail("No waiting session for " + query);
  }
  try {
    const first = expect<Reply>(200, fire());
    await waiting("%INSERT INTO cards%");
    const next = expect<Reply>(200, pressOn(second));
    await waiting("%FOR UPDATE OF s%");
    await gate.query("SELECT pg_advisory_unlock(100)");
    const [won, skipped] = await Promise.all([first, next]);
    assert.equal(won.outcome, "created");
    assert.equal(skipped.outcome, "skipped");
    assert.deepEqual(skipped.schedule.lastCard, won.schedule.lastCard);
    assert.match(skipped.schedule.problem!, /Skipped on .* is not done/);
    assert.equal(skipped.schedule.enabled, false);
    assert.equal(skipped.schedule.nextAt, null);
    assert.deepEqual(await counts(), { cards: 1, runs: 1 });
    assert.equal((await expect<Schedule>(200, patch({ enabled: false }))).problem, skipped.schedule.problem);
    const edit = await expect<Schedule>(200, patch({ ...input, title: "Adjusted", timeZone: "America/Sao_Paulo", agentId: await agent(peer.user) }));
    assert.equal(edit.problem, null);
    assert.equal(edit.nextAt, null);
    assert.deepEqual(edit.lastCard, won.schedule.lastCard);
    const active = await expect<Schedule>(200, patch({ enabled: true }));
    assert.ok(new Date(active.nextAt!) > new Date());
    assert.equal((await expect<Schedule>(200, patch({ enabled: true }))).nextAt, active.nextAt);
    await db.query("UPDATE cards SET status='review' WHERE id=$1", [edit.lastCard!.id]);
    assert.equal((await expect<Reply>(200, fire())).outcome, "skipped");
    await db.query("UPDATE cards SET status='done' WHERE id=$1", [edit.lastCard!.id]);

    // A manual fire holds the row when a newly started server tries to claim the due occurrence.
    const due = nextTime(edit, new Date(Date.now() - 2 * 86400_000));
    await db.query("UPDATE schedules SET next_at=$1 WHERE id=$2", [due, row.id]);
    await gate.query("SELECT pg_advisory_lock(100)");
    const manual = expect<Reply>(200, fire());
    await waiting("%INSERT INTO cards%");
    await replica();
    await waiting("UPDATE schedules SET next_at=%");
    await gate.query("SELECT pg_advisory_unlock(100)");
    const created = await manual;
    assert.equal(created.outcome, "created");
    assert.equal(new Date(created.schedule.nextAt!).getTime(), due.getTime());
    for (let i = 0; i < 200; i++) {
      if ((await db.query("SELECT problem FROM schedules WHERE id=$1", [row.id])).rows[0].problem) break;
      await delay(20);
    }
    const saved = (await db.query("SELECT * FROM schedules WHERE id=$1", [row.id])).rows[0];
    assert.match(saved.problem, /Skipped on /);
    assert.ok(saved.next_at > new Date());
    assert.equal(saved.last_card_id, created.schedule.lastCard!.id);
    assert.deepEqual(await counts(), { cards: 2, runs: 2 });
    // At the same next minute, a title-only edit must wait until the claimed card commits.
    await db.query("DELETE FROM cards WHERE id=$1", [saved.last_card_id]);
    await db.query("UPDATE schedules SET next_at=$1 WHERE id=$2", [due, row.id]);
    await gate.query("SELECT pg_advisory_lock(100)");
    await replica();
    await waiting("%INSERT INTO cards%");
    const reassign = expect<Schedule>(200, patch({ ...input, timeZone: edit.timeZone, title: "Edited after claim" }));
    await waiting("%pg_advisory_xact_lock($1, $2)%");
    await gate.query("SELECT pg_advisory_unlock(100)");
    const edited = await reassign;
    const last = (await db.query("SELECT title,assignee_id FROM cards WHERE id=$1", [edited.lastCard!.id])).rows[0];
    assert.match(last.title, /^Adjusted · /);
    assert.equal(last.assignee_id, edit.agentId);
    const runs = await db.query("SELECT agent_id, state FROM runs WHERE card_id=$1", [edited.lastCard!.id]);
    assert.deepEqual(runs.rows, [{ agent_id: edit.agentId, state: "queued" }]);
    assert.equal(edited.nextAt, saved.next_at.toISOString());

    await db.query("DELETE FROM cards WHERE id=$1", [edited.lastCard!.id]);
    const before = await counts();
    await db.query(`CREATE FUNCTION refuse_pointer() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'test rollback'; END $$;
      CREATE TRIGGER refuse_pointer BEFORE UPDATE OF last_card_id ON schedules FOR EACH ROW EXECUTE FUNCTION refuse_pointer()`);
    await expect(500, fire());
    assert.deepEqual(await counts(), before);
    await db.query("DROP TRIGGER refuse_pointer ON schedules");
    await db.query("UPDATE users SET start='cloud' WHERE id=$1", [agentId]);
    const refused = await expect<Reply>(200, fire());
    assert.equal(refused.outcome, "created");
    assert.match(refused.schedule.problem!, /did not start/);
    assert.deepEqual(await counts(), { cards: before.cards + 1, runs: before.runs });
    assert.equal((await expect<Reply>(200, fire())).outcome, "skipped");
    await db.query("UPDATE users SET start='hand' WHERE id=$1", [agentId]);
    await expect(200, patch({ enabled: false }));
    await expect(400, patch({ enabled: true }));
    await expect(400, fire());
    await expect(204, request("DELETE", path, undefined, peer.cookie));
  } finally {
    await gate.query("SELECT pg_advisory_unlock_all()");
    gate.release();
  }
});
