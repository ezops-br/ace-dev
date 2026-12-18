import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { httpAce } from "../../daemon/adapters/http-ace.js";
import type { EngineStatus } from "../../identity/domain/engine.js";
import type { CardWithRun } from "../domain/run.js";
import type { Schedule } from "../domain/schedule.js";
import { planningServer, postgresTest } from "./testing/planning-server.js";

const report = (claude: EngineStatus, codex: EngineStatus, checkedSecondsAgo = 0) => ({ statuses: { claude, codex }, checkedSecondsAgo });
const CLAUDE = report("ready", "missing");
const CODEX = report("signed_out", "ready");
const BOTH = report("ready", "ready");
const NONE = report("signed_out", "missing");

type Agent = { id: number; engine: string };
type Device = { token: string; computer: { id: number } };
type ShownEngines = { claude: string; codex: string; checkedAt: string; current: boolean };
type ShownComputer = { id: number; name: string; connected: boolean; engines: ShownEngines | null };
type Ace = ReturnType<typeof httpAce>;

async function board(t: Parameters<typeof planningServer>[0]) {
  const s = await planningServer(t);
  const { request, expect, db } = s;
  const project = (await expect<{ id: number }>(201, request("POST", "/projects", { name: "Engines" }))).id;
  const agent = (body: object) => expect<Agent>(201, request("POST", "/agents", { start: "computer", ...body }));
  const computer = (name: string) => expect<Device>(201, request("POST", "/computers", { name }));
  const card = async (title: string, assigneeId: number, status = "todo") =>
    (await expect<CardWithRun>(201, request("POST", `/projects/${project}/cards`, { title, assigneeId, status }))).id;
  const start = (id: number) => expect<CardWithRun>(200, request("PATCH", "/cards/" + id, { status: "in_progress" }));
  const runs = async (cardId: number) =>
    (await db.query("SELECT id, state, engine FROM runs WHERE card_id=$1 ORDER BY id", [cardId])).rows;
  const runTokens = async () => (await db.query("SELECT count(*)::int AS n FROM tokens WHERE run_id IS NOT NULL")).rows[0].n as number;
  /** Takes until no run is given. */
  const drain = async (ace: Ace, from: typeof BOTH) => {
    const taken: NonNullable<Awaited<ReturnType<Ace["take"]>>>[] = [];
    for (let run = await ace.take(from); run; run = await ace.take(from)) taken.push(run);
    return taken;
  };
  // Object.assign keeps `url` a getter: it changes when the server restarts.
  return Object.assign(s, { project, agent, computer, card, start, runs, runTokens, drain });
}

test("a queued run keeps the engine its agent had; the next queue takes the new engine (PM example)", postgresTest, async t => {
  const s = await board(t);
  const { request, expect, db, card, start, runs, runTokens } = s;
  const builder = await s.agent({ name: "Builder" });
  assert.equal(builder.engine, "claude");
  const laptop = await s.computer("Laptop");
  const engineOf = async () => (await expect<Agent[]>(200, request("GET", "/agents"))).find(a => a.id === builder.id)!.engine;
  const readRun = async (id: number) => (await expect<CardWithRun>(200, request("GET", "/cards/" + id))).run;

  // One Claude card runs and one waits in the queue.
  const running = await card("Running", builder.id), waiting = await card("Waiting", builder.id);
  assert.equal((await start(running)).run?.engine, "claude");
  const first = (await httpAce(s.url, laptop.token).take(CLAUDE))!;
  assert.deepEqual([first.cardId, first.engine], [running, "claude"]);
  assert.deepEqual(await readRun(waiting), null);
  assert.deepEqual((await start(waiting)).run, { state: "queued", agentId: builder.id, engine: "claude", waits: false, wait: null });
  const [queued] = await runs(waiting);

  // The agent changes to Codex: no run ends, and no run changes its engine.
  await expect(204, request("PATCH", "/agents/" + builder.id, { engine: "codex" }));
  assert.equal(await engineOf(), "codex");
  assert.deepEqual(await runs(running), [{ id: first.id, state: "running", engine: "claude" }]);
  assert.deepEqual(await runs(waiting), [queued]);

  // After a restart: the agent says Codex, the queued run keeps its ID and Claude.
  await s.restart();
  const laptopAce = httpAce(s.url, laptop.token);
  assert.equal(await engineOf(), "codex");
  assert.equal((await readRun(waiting))?.engine, "claude");
  assert.equal((await readRun(running))?.engine, "claude");
  assert.deepEqual(await runs(waiting), [queued]);

  // Only Codex is ready: the Claude run waits, and no token is made for it.
  const tokens = await runTokens();
  assert.equal(await laptopAce.take(CODEX), null);
  assert.equal(await runTokens(), tokens);
  assert.deepEqual(await runs(waiting), [queued]);
  // Claude is ready again: the run is taken once, with Claude.
  const second = (await laptopAce.take(CLAUDE))!;
  assert.deepEqual([second.id, second.cardId, second.engine], [queued.id, waiting, "claude"]);
  assert.equal(await laptopAce.take(BOTH), null);
  assert.equal(await runTokens(), tokens + 1);
  assert.equal((await readRun(waiting))?.state, "running");

  // The next queue uses Codex: from a direct change, a review and a schedule.
  const next = await card("Next", builder.id);
  assert.equal((await start(next)).run?.engine, "codex");
  const reviewed = await card("Reviewed", builder.id, "review");
  await expect(200, request("POST", `/cards/${reviewed}/reviews`, { occurrence: 1, decision: "request_changes", reason: "Cover the empty list." }));
  const schedule = await expect<Schedule>(201, request("POST", `/projects/${s.project}/schedules`,
    { agentId: builder.id, title: "Report", brief: "Summarize.", at: "01:45", days: [1, 2, 3, 4, 5, 6, 7], timeZone: "UTC" }));
  const fired = await expect<{ outcome: string; schedule: Schedule }>(200, request("POST", `/schedules/${schedule.id}/fire`, {}));
  assert.equal(fired.outcome, "created");
  const scheduled = fired.schedule.lastCard!.id;
  for (const id of [next, reviewed, scheduled]) assert.deepEqual((await runs(id)).map(run => [run.state, run.engine]), [["queued", "codex"]]);
  assert.equal(await laptopAce.take(CLAUDE), null);
  const codexRuns = await s.drain(laptopAce, CODEX);
  assert.deepEqual(codexRuns.map(run => [run.cardId, run.engine]).sort(), [[next, "codex"], [reviewed, "codex"], [scheduled, "codex"]].sort());

  // The daemon restarts: its runs fail and keep their engine. A retry queues a new run with the agent's engine now.
  const failed = await expect<{ failed: { id: number }[] }>(200, fetch(s.url + "/api/daemon/runs/fail-running",
    { method: "POST", headers: { authorization: "Bearer " + laptop.token } }));
  assert.equal(failed.failed.length, 5);
  assert.equal((await start(running)).run?.engine, "codex");
  assert.deepEqual((await runs(running)).map(run => [run.state, run.engine]), [["failed", "claude"], ["queued", "codex"]]);
  assert.deepEqual((await db.query("SELECT engine FROM users WHERE id=$1", [builder.id])).rows, [{ engine: "codex" }]);
});

test("two computers on two servers take each run once, and only runs of an engine they report ready", postgresTest, async t => {
  const s = await board(t);
  const { request, expect, db, mario, other, card, start, runs, runTokens, drain } = s;
  const secondServer = await s.replica();
  const claudeAgent = await s.agent({ name: "Claude agent" });
  const codexAgent = await s.agent({ name: "Codex agent", engine: "codex" });
  assert.equal(codexAgent.engine, "codex");
  const a = await s.computer("Computer A"), b = await s.computer("Computer B");
  const elsewhere = await expect<Device>(201, request("POST", "/computers", { name: "Elsewhere" }, mario.cookie, other));
  const onA = httpAce(s.url, a.token), onB = httpAce(secondServer, b.token), outside = httpAce(secondServer, elsewhere.token);
  const queue = async (agentId: number, count: number) => {
    const ids: number[] = [];
    for (let n = 0; n < count; n++) {
      const id = await card("Card " + n, agentId);
      await start(id);
      ids.push(id);
    }
    return ids;
  };
  const cardsOf = (taken: { cardId: number }[]) => taken.map(run => run.cardId).sort((x, y) => x - y);

  // Engines that do not overlap: each computer takes only its engine's runs.
  const claudeCards = await queue(claudeAgent.id, 4), codexCards = await queue(codexAgent.id, 4);
  const [byA, byB, outsideFirst] = await Promise.all([drain(onA, CLAUDE), drain(onB, CODEX), drain(outside, BOTH)]);
  assert.deepEqual(cardsOf(byA), claudeCards);
  assert.deepEqual(cardsOf(byB), codexCards);
  assert.ok(byA.every(run => run.engine === "claude") && byB.every(run => run.engine === "codex"));
  assert.deepEqual(outsideFirst, []);

  // Engines that overlap, with a review image: every run is taken once, by one computer.
  const image = await readFile(new URL("../../../test/fixtures/checkpoint/b.png", import.meta.url), "base64");
  const reviewed = await card("Review image", codexAgent.id, "review");
  await expect(200, request("POST", `/cards/${reviewed}/reviews`,
    { occurrence: 1, decision: "request_changes", reason: "Check the screenshot", image }));
  const mixed = [...await queue(claudeAgent.id, 3), ...await queue(codexAgent.id, 3), reviewed].sort((x, y) => x - y);
  const [againA, againB, outsideSecond] = await Promise.all([drain(onA, BOTH), drain(onB, BOTH), drain(outside, BOTH)]);
  assert.deepEqual(cardsOf([...againA, ...againB]), mixed);
  assert.deepEqual(outsideSecond, []);
  const withImage = [...againA, ...againB].find(run => run.cardId === reviewed)!;
  assert.deepEqual([withImage.engine, withImage.reviewImage], ["codex", image]);
  const perRun = await db.query("SELECT run_id, count(*)::int AS n FROM tokens WHERE run_id IS NOT NULL GROUP BY run_id");
  assert.equal(perRun.rowCount, 15);
  assert.ok(perRun.rows.every(row => row.n === 1));
  assert.deepEqual((await db.query("SELECT count(*)::int AS n FROM runs WHERE state='queued'")).rows, [{ n: 0 }]);

  // No run waits: no computer gets one, and no token is made.
  const tokens = await runTokens();
  assert.equal(await onA.take(BOTH), null);
  assert.equal(await onB.take(NONE), null);
  assert.equal(await runTokens(), tokens);

  // A daemon that restarts fails only the runs of its own computer, with their engines kept.
  const takenByA = cardsOf([...byA, ...againA]), takenByB = cardsOf([...byB, ...againB]);
  const failed = await expect<{ failed: { cardId: number }[] }>(200, fetch(s.url + "/api/daemon/runs/fail-running",
    { method: "POST", headers: { authorization: "Bearer " + a.token } }));
  assert.deepEqual(cardsOf(failed.failed), takenByA);
  await s.restart();
  for (const id of takenByB) assert.equal((await runs(id))[0].state, "running");
  for (const run of [...byA, ...againA]) assert.deepEqual(await runs(run.cardId), [{ id: run.id, state: "failed", engine: run.engine }]);
});

test("a stale, empty or unreadable report gives no run; a legacy daemon takes only Claude runs; the computer shows its last check", postgresTest, async t => {
  const s = await board(t);
  const { request, expect, db, card, start, runs, runTokens } = s;
  const claudeAgent = await s.agent({ name: "Claude agent" });
  const codexAgent = await s.agent({ name: "Codex agent", engine: "codex" });
  const laptop = await s.computer("Laptop");
  const ace = httpAce(s.url, laptop.token);
  const raw = (body?: unknown) => fetch(s.url + "/api/daemon/runs/take?images=1", {
    method: "POST",
    headers: { authorization: "Bearer " + laptop.token, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const shown = async () => (await expect<ShownComputer[]>(200, request("GET", "/computers"))).find(c => c.id === laptop.computer.id)!;
  const engines = async () => {
    const view = await shown();
    return view.engines && { connected: view.connected, claude: view.engines.claude, codex: view.engines.codex, current: view.engines.current };
  };
  assert.equal((await shown()).engines, null);

  const claudeCard = await card("Claude card", claudeAgent.id);
  await start(claudeCard);
  const [queued] = await runs(claudeCard);
  const tokens = await runTokens();

  // Claude is signed out: the run waits, and the computer shows why.
  assert.equal(await ace.take(NONE), null);
  assert.deepEqual(await engines(), { connected: true, claude: "signed_out", codex: "missing", current: true });
  // A check older than 30 seconds: no run. It does not replace the newer check.
  assert.equal(await ace.take(report("ready", "ready", 31)), null);
  assert.deepEqual(await engines(), { connected: true, claude: "signed_out", codex: "missing", current: true });
  // Reports this server does not read: refused before any take.
  const engine = { version: 1, checkedSecondsAgo: 0, claude: "ready", codex: "ready" };
  for (const engines of [
    { ...engine, version: 2 }, { ...engine, checkedSecondsAgo: -1 }, { ...engine, checkedSecondsAgo: 86401 },
    { ...engine, checkedSecondsAgo: 1.5 }, { ...engine, codex: "maybe" }, { ...engine, gemini: "ready" },
    { version: 1, checkedSecondsAgo: 0, claude: "ready" }, "ready",
  ]) {
    assert.equal((await expect<{ error: string }>(400, raw({ engines }))).error, "The engine report is not one this server reads.");
  }
  assert.equal((await raw({ engines: { ...engine, pad: "x".repeat(2000) } })).status, 413);
  assert.deepEqual(await runs(claudeCard), [queued]);
  assert.equal(await runTokens(), tokens);
  assert.deepEqual(await engines(), { connected: true, claude: "signed_out", codex: "missing", current: true });

  // Signed in again: the same card's same run is taken.
  const taken = (await ace.take(CLAUDE))!;
  assert.deepEqual([taken.id, taken.engine], [queued.id, "claude"]);
  assert.deepEqual(await engines(), { connected: true, claude: "ready", codex: "missing", current: true });

  // Offline: the computer stops asking. Its last check is shown, but not as current.
  await db.query("UPDATE tokens SET last_seen_at = now() - interval '1 minute' WHERE id=$1", [laptop.computer.id]);
  await db.query("UPDATE computer_engines SET checked_at = now() - interval '1 minute' WHERE computer_id=$1", [laptop.computer.id]);
  assert.deepEqual(await engines(), { connected: false, claude: "ready", codex: "missing", current: false });

  // A legacy daemon sends no report: its kept check is dropped, and it may take Claude runs only.
  const codexCard = await card("Codex card", codexAgent.id), nextClaude = await card("Next Claude card", claudeAgent.id);
  await start(codexCard);
  await start(nextClaude);
  const legacy = await expect<{ run: { cardId: number; engine: string } | null }>(200, raw());
  assert.deepEqual([legacy.run?.cardId, legacy.run?.engine], [nextClaude, "claude"]);
  assert.deepEqual(await expect(200, raw()), { run: null });
  assert.deepEqual(await expect(200, raw({})), { run: null });
  assert.equal((await shown()).connected, true);
  assert.equal((await shown()).engines, null);
  assert.equal((await runs(codexCard))[0].state, "queued");
  // The newer daemon again: the Codex run is taken once Codex is ready.
  assert.equal((await ace.take(CODEX))?.cardId, codexCard);
  assert.deepEqual(await engines(), { connected: true, claude: "signed_out", codex: "ready", current: true });
});

test("concurrent Starts queue one execution; recovery takes that ID and a failed attempt waits for retry", postgresTest, async t => {
  const s = await board(t);
  const builder = await s.agent({ name: "Builder" });
  const id = await s.card("One attempt", builder.id);
  const device = await s.computer("Laptop");
  const ace = httpAce(s.url, device.token);
  await s.expect(200, s.request("PATCH", "/cards/" + id, { status: "in_progress" }, s.peer.cookie));
  assert.deepEqual(await s.runs(id), []);
  await Promise.all([s.start(id), s.start(id)]);
  const queued = await s.runs(id);
  assert.equal(queued.length, 1);
  assert.equal(await ace.take(NONE), null);
  assert.deepEqual(await s.runs(id), queued);
  const claimed = await ace.take(CLAUDE);
  assert.equal(claimed?.id, queued[0].id);
  assert.equal(await ace.take(CLAUDE), null);
  assert.equal(await s.runTokens(), 1);
  await ace.fail(queued[0].id, "Fixture terminal ended.");
  assert.equal(await ace.take(CLAUDE), null);
  assert.deepEqual((await s.runs(id)).map(r => r.state), ["failed"]);
  await s.start(id);
  assert.deepEqual((await s.runs(id)).map(r => r.state), ["failed", "queued"]);
});

test("computer readiness keeps connection and report freshness independent, within the owner's workspace", postgresTest, async t => {
  const s = await board(t);
  const device = await s.computer("Laptop");
  const ace = httpAce(s.url, device.token);
  const shown = async () => (await s.expect<ShownComputer[]>(200, s.request("GET", "/computers")))[0]!;
  await s.expect(201, s.request("POST", "/computers", { name: "Peer computer" }, s.peer.cookie));
  assert.equal((await s.expect<ShownComputer[]>(200, s.request("GET", "/computers"))).length, 1);
  await ace.take(CLAUDE);
  for (const [seen, checked] of [[10, 10], [10, 45], [45, 10], [45, 45]] as const) {
    await s.db.query("UPDATE tokens SET last_seen_at=now()-$2 * interval '1 second' WHERE id=$1", [device.computer.id, seen]);
    await s.db.query("UPDATE computer_engines SET checked_at=now()-$2 * interval '1 second' WHERE computer_id=$1", [device.computer.id, checked]);
    const view = await shown();
    assert.equal(view.connected, seen === 10);
    assert.equal(view.engines?.current, seen === 10 && checked === 10);
    assert.ok(view.engines?.checkedAt);
  }
  await s.expect(200, fetch(s.url + "/api/daemon/runs/take", { method: "POST", headers: { authorization: "Bearer " + device.token } }));
  assert.equal((await shown()).engines, null);
});

test("a concurrent preference edit and Claude claim preserve the queued engine", postgresTest, async t => {
  const s = await board(t);
  const agent = await s.agent({ name: "Builder" });
  const card = await s.card("Keep the queued engine", agent.id);
  const laptop = await s.computer("Laptop");
  await s.start(card);
  const [queued] = await s.runs(card);
  const [, taken] = await Promise.all([
    s.expect(204, s.request("PATCH", "/agents/" + agent.id, { engine: "codex" })),
    httpAce(s.url, laptop.token).take(CLAUDE),
  ]);
  assert.equal(taken?.id, queued.id);
  assert.deepEqual(await s.runs(card), [{ id: queued.id, state: "running", engine: "claude" }]);
  const visible = await s.expect<CardWithRun>(200, s.request("GET", "/cards/" + card));
  assert.equal(visible.run?.engine, "claude");
  const agents = await s.expect<Agent[]>(200, s.request("GET", "/agents"));
  assert.equal(agents.find(a => a.id === agent.id)?.engine, "codex");
});
