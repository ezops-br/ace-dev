import assert from "node:assert/strict";
import { test } from "node:test";
import type { Member } from "../domain/card.js";
import { Forbidden, Invalid, NotFound } from "../domain/errors.js";
import { ALREADY_ANSWERED, DAEMON_RESTARTED, NOT_WAITING, ONLY_OWNER_ANSWERS, type Server, WAIT_CHANGED } from "../domain/run.js";
import { cards } from "./cards.js";
import { daemon } from "./daemon.js";
import { memoryRunStore } from "./memory-run-store.js";
import { memoryCardStore, memoryCommentStore, memoryProjectStore } from "./memory-stores.js";
import { runs } from "./runs.js";
import { memoryLog } from "../../log/domain/memory-log.js";
import type { Engine, EngineReport, EngineStatus } from "../../identity/domain/engine.js";
import type { RunMcpServer } from "./ports.js";

const WS = 1;
const ana: Server = { userId: 1, kind: "human", role: "owner", runId: null, computerName: "Ana laptop", computerId: 1 };
const eve: Server = { userId: 6, kind: "human", role: "member", runId: null, computerName: "Eve laptop", computerId: 2 };
const botActor: Server = { userId: 3, kind: "agent", role: "member", runId: null, computerName: null, computerId: null };
const bot: Member = { id: 3, name: "Bot", kind: "agent", ownerId: 1, start: "computer" };
const members: Member[] = [{ id: 1, name: "Ana", kind: "human", ownerId: null, start: null }, { id: 6, name: "Eve", kind: "human", ownerId: null, start: null }, bot];

/** Ana owns Bot. Eve owns no agent. The tokens are kept by run id, as identity keeps them. */
async function setup() {
  const projectStore = memoryProjectStore();
  const { id: projectId } = await projectStore.insert({ workspaceId: WS, name: "P", description: "" });
  const { id: otherProjectId } = await projectStore.insert({ workspaceId: 2, name: "Other", description: "" });
  /** The engine each agent has now, as identity keeps it. */
  const engines = new Map<number, Engine>();
  const runStore = memoryRunStore((agentId) => engines.get(agentId) ?? "claude");
  const commentStore = memoryCommentStore();
  const live = new Map<number, string>();
  /** The engine reports kept, by computer, as identity keeps them. */
  const reports: [number, EngineReport | null][] = [];
  const tokens = {
    create: async (runId: number) => (live.set(runId, `token-${runId}`), `token-${runId}`),
    revoke: async (runIds: number[]) => runIds.forEach((id) => live.delete(id)),
  };
  const cardCases = cards(memoryCardStore(projectStore), projectStore, { list: async () => members });
  const log = memoryLog();
  const board = runs(runStore, cardCases, tokens, null, log);
  /** The MCP servers of each agent, as identity gives them to a run. */
  const servers = new Map<number, RunMcpServer[]>();
  const uc = daemon(
    runStore,
    cardCases,
    commentStore,
    { list: async (ownerId) => (ownerId === ana.userId ? [bot] : []) },
    tokens,
    { read: async (agentId) => servers.get(agentId) ?? [] },
    projectStore,
    { save: async (computerId, report) => void reports.push([computerId, report]) },
    log,
  );
  /** A new card with a queued run for Bot. */
  async function queue(workspaceId = WS, project = projectId) {
    const { id } = await board.create(workspaceId, ana, { projectId: project, title: "A" });
    await board.update(workspaceId, ana, id, { status: "in_progress", assigneeId: bot.id });
    return id;
  }
  return { uc, board, runStore, commentStore, live, queue, projectStore, projectId, otherProjectId, log, servers, engines, reports };
}

test("a daemon takes the oldest queued run of its human's agent: running, with a token for that run", async () => {
  const { uc, live, queue, board } = await setup();
  const first = await queue();
  const second = await queue();

  const taken = await uc.take(WS, ana);
  assert.deepEqual(taken, { id: 1, cardId: first, engine: "claude", agent: { id: bot.id, name: "Bot" }, token: "token-1", repos: [], mcpServers: [] });
  assert.deepEqual((await board.read(WS, ana, first)).run, { state: "running", agentId: bot.id, engine: "claude", waits: false, wait: null });
  assert.deepEqual([...live], [[1, "token-1"]]);

  // A run is taken once. The next take gets the next run, then nothing.
  assert.equal((await uc.take(WS, ana))!.cardId, second);
  assert.equal(await uc.take(WS, ana), null);
});

// Engines: a run keeps the engine of its agent when it is queued; a take gives only what the computer can start.

const report = (claude: EngineStatus, codex: EngineStatus, checkedSecondsAgo = 0): EngineReport => ({ statuses: { claude, codex }, checkedSecondsAgo });

test("a queued run keeps the engine its agent had; a new engine is for the runs queued after it", async () => {
  const { uc, queue, engines, board } = await setup();
  const claudeCard = await queue();
  engines.set(bot.id, "codex");
  const codexCard = await queue();
  assert.equal((await board.read(WS, ana, claudeCard)).run?.engine, "claude");
  assert.equal((await board.read(WS, ana, codexCard)).run?.engine, "codex");
  // Only Codex is ready: the older Claude Code run is skipped, not waited for.
  const taken = await uc.take(WS, ana, false, report("signed_out", "ready"));
  assert.deepEqual([taken?.cardId, taken?.engine], [codexCard, "codex"]);
  assert.equal(await uc.take(WS, ana, false, report("signed_out", "ready")), null);
  assert.equal((await uc.take(WS, ana, false, report("ready", "missing")))?.cardId, claudeCard);
});

test("a take with no ready engine, or with an old check, takes nothing and makes no token", async () => {
  const { uc, queue, live, runStore } = await setup();
  await queue();
  for (const sent of [report("missing", "unknown"), report("signed_out", "signed_out"), report("ready", "ready", 31)]) {
    assert.equal(await uc.take(WS, ana, false, sent), null);
  }
  assert.equal(live.size, 0);
  assert.deepEqual(runStore.all().map((run) => run.state), ["queued"]);
});

test("an older daemon sends no report: it takes Claude Code runs only, and the check kept before is dropped", async () => {
  const { uc, queue, engines, reports } = await setup();
  engines.set(bot.id, "codex");
  await queue();
  await uc.take(WS, ana, false, report("ready", "ready"));
  engines.set(bot.id, "claude");
  const claudeCard = await queue();
  assert.equal((await uc.take(WS, ana))?.cardId, claudeCard);
  assert.deepEqual(reports, [[ana.computerId, report("ready", "ready")], [ana.computerId, null]]);
});

test("each take keeps the report of the computer that sent it, also when no run waits", async () => {
  const { uc, reports } = await setup();
  await uc.take(WS, ana, false, report("ready", "missing", 4));
  await uc.take(WS, eve, false, report("signed_out", "ready"));
  assert.deepEqual(reports, [[1, report("ready", "missing", 4)], [2, report("signed_out", "ready")]]);
});

test("a taken run holds the repositories of its card's project, sorted, and no other project's", async () => {
  const { uc, queue, projectStore, projectId } = await setup();
  const { id: otherId } = await projectStore.insert({ workspaceId: WS, name: "Q", description: "" });
  await projectStore.setRepos(projectId, ["acme/web", "acme/api"]);
  await projectStore.setRepos(otherId, ["tools/cli"]);
  await queue();
  await queue(WS, otherId);
  assert.deepEqual((await uc.take(WS, ana))!.repos, ["acme/api", "acme/web"]);
  assert.deepEqual((await uc.take(WS, ana))!.repos, ["tools/cli"]);
});

test("a taken run holds the MCP servers of its agent, with their Authorization values, and no log line holds one", async () => {
  const { uc, queue, servers, log } = await setup();
  const authorization = `Bearer ${"made-up-server-token-".repeat(5)}`;
  const mcpServers = [
    { name: "docs", url: "https://mcp.example.com/mcp", authorization: null },
    { name: "tracker", url: "https://tracker.example.com/mcp", authorization },
  ];
  servers.set(bot.id, mcpServers);
  await queue();
  assert.deepEqual((await uc.take(WS, ana))!.mcpServers, mcpServers);
  assert.ok(log.texts.length > 0);
  for (const text of log.texts) assert.ok(!text.includes("made-up-server-token"), text);
});

test("a card deleted right after the take: no run is given and no token is made", async () => {
  const s = await setup();
  const cardId = await s.queue();
  const real = s.runStore.take;
  s.runStore.take = async (agentIds, workspaceId, of, engines, computerName) => {
    const run = await real(agentIds, workspaceId, of, engines, computerName);
    await s.board.remove(WS, ana, cardId);
    return run;
  };
  assert.equal(await s.uc.take(WS, ana), null);
  assert.equal(s.live.size, 0);
});

test("a human who does not own the agent takes nothing and does not see the run", async () => {
  const { uc, queue, runStore } = await setup();
  await queue();
  assert.equal(await uc.take(WS, eve), null);
  await uc.take(WS, ana);
  await assert.rejects(uc.read(WS, eve, 1), new NotFound("Run 1 not found."));
  await assert.rejects(uc.fail(WS, eve, 1), new NotFound("Run 1 not found."));
  assert.deepEqual(await uc.failRunning(WS, eve), []);
  assert.equal(runStore.all()[0]!.state, "running");
});

test("a run on a card of another workspace is not found", async () => {
  const { uc, queue, otherProjectId } = await setup();
  await queue(2, otherProjectId);
  await assert.rejects(uc.read(WS, ana, 1), new NotFound("Run 1 not found."));
  assert.equal((await uc.read(2, ana, 1)).state, "queued");
});

test("read gives the state while the run exists, and not found once it is removed", async () => {
  const { uc, board, queue } = await setup();
  const cardId = await queue();
  assert.equal((await uc.read(WS, ana, 1)).state, "queued");
  await uc.take(WS, ana);
  assert.deepEqual(await uc.read(WS, ana, 1), { ...(await uc.read(WS, ana, 1)), state: "running", cardId });
  await board.update(WS, ana, cardId, { assigneeId: null });
  await assert.rejects(uc.read(WS, ana, 1), new NotFound("Run 1 not found."));
  await assert.rejects(uc.read(WS, ana, 99), new NotFound("Run 99 not found."));
});

test("fail: the run is failed, its token is deleted and a safe outcome is a comment by the agent", async () => {
  const { uc, board, commentStore, live, queue } = await setup();
  const cardId = await queue();
  await uc.take(WS, ana);

  assert.equal((await uc.fail(WS, ana, 1)).state, "failed");
  assert.equal(live.size, 0);
  assert.equal((await board.read(WS, ana, cardId)).run, null);
  const [comment] = await commentStore.list(cardId);
  assert.deepEqual(
    [comment!.author, comment!.body],
    [{ id: bot.id, name: bot.name, kind: bot.kind }, "Run failed: The agent run ended without completing the work."],
  );
  assert.equal((await uc.read(WS, ana, 1)).state, "failed");
});

test("only a running run can fail", async () => {
  const { uc, commentStore, queue, runStore } = await setup();
  const cardId = await queue();
  await assert.rejects(uc.fail(WS, ana, 1), Invalid); // queued
  await uc.take(WS, ana);
  assert.equal(runStore.all()[0]!.state, "running");
  await uc.fail(WS, ana, 1);
  await assert.rejects(uc.fail(WS, ana, 1), Invalid); // failed
  assert.equal((await commentStore.list(cardId)).length, 1);
});

test("a daemon that starts fails every running run of its agents, and leaves queued runs", async () => {
  const { uc, commentStore, live, queue, runStore } = await setup();
  const cardIds = [await queue(), await queue(), await queue()];
  await uc.take(WS, ana);
  await uc.take(WS, ana);

  const failed = await uc.failRunning(WS, ana);
  assert.deepEqual(
    failed.map((run) => [run.id, run.state]),
    [
      [1, "failed"],
      [2, "failed"],
    ],
  );
  assert.deepEqual(
    runStore.all().map((run) => run.state),
    ["failed", "failed", "queued"],
  );
  assert.equal(live.size, 0);
  assert.equal((await commentStore.list(cardIds[0]!))[0]!.body, `Run failed: ${DAEMON_RESTARTED}`);
  assert.deepEqual(await uc.failRunning(WS, ana), []);
});

test("another computer of the same human that starts does not fail the run this one serves", async () => {
  const { uc, live, queue, runStore } = await setup();
  await queue();
  const desktop: Server = { ...ana, computerName: "Ana desktop" };
  await uc.take(WS, ana);

  // The desktop daemon starts: the run of the laptop is not its own, so it is left alone.
  assert.deepEqual(await uc.failRunning(WS, desktop), []);
  assert.deepEqual(
    runStore.all().map((run) => run.state),
    ["running"],
  );
  assert.equal(live.size, 1);
  // The laptop comes back: now its own run is failed.
  assert.deepEqual(
    (await uc.failRunning(WS, ana)).map((run) => [run.id, run.state]),
    [[1, "failed"]],
  );
  assert.equal(live.size, 0);
});

test("a wait: the daemon reports it, the owner answers on the card, the daemon reads the answer, a new report drops it", async () => {
  const { uc, board, queue } = await setup();
  const cardId = await queue();
  await assert.rejects(uc.wait(WS, ana, 1, { text: "q", choices: [] }), Invalid); // queued
  await uc.take(WS, ana);
  await assert.rejects(board.answer(WS, ana, cardId, "q", { text: "x" }), new Invalid(NOT_WAITING));

  await uc.wait(WS, ana, 1, { text: "Trust this folder?", choices: ["No, exit", "Yes"] });
  assert.deepEqual((await board.read(WS, ana, cardId)).run!.wait, {
    text: "Trust this folder?",
    choices: ["No, exit", "Yes"],
    answered: false,
  });
  assert.equal((await uc.read(WS, ana, 1)).wait!.answer, null);

  const card = await board.answer(WS, ana, cardId, "Trust this folder?", { choice: 1 });
  assert.equal(card.run!.wait!.answered, true);
  assert.deepEqual((await uc.read(WS, ana, 1)).wait!.answer, { choice: 1 });
  await assert.rejects(board.answer(WS, ana, cardId, "Trust this folder?", { choice: 0 }), new Invalid(ALREADY_ANSWERED));

  // The terminal asks something else: the old answer is gone, and an answer to the old text is refused.
  await uc.wait(WS, ana, 1, { text: "permission: approve Bash: ls", choices: [] });
  assert.equal((await uc.read(WS, ana, 1)).wait!.answer, null);
  await assert.rejects(board.answer(WS, ana, cardId, "Trust this folder?", { choice: 1 }), new Invalid(WAIT_CHANGED));

  // The terminal goes on.
  await uc.wait(WS, ana, 1, null);
  assert.deepEqual((await board.read(WS, ana, cardId)).run, { state: "running", agentId: bot.id, engine: "claude", waits: false, wait: null });
});

test("a wait: another human sees that the run waits, gets no text, and can not answer or report", async () => {
  const { uc, board, queue } = await setup();
  const cardId = await queue();
  await uc.take(WS, ana);
  await uc.wait(WS, ana, 1, { text: "secret command", choices: ["Yes", "No"] });
  assert.deepEqual((await board.read(WS, eve, cardId)).run, { state: "running", agentId: bot.id, engine: "claude", waits: true, wait: null });
  assert.deepEqual((await board.list(WS, eve, 1))[0]!.run!.wait, null);
  assert.deepEqual((await board.read(WS, botActor, cardId)).run!.wait, null);
  await assert.rejects(board.answer(WS, eve, cardId, "secret command", { choice: 0 }), new Forbidden(ONLY_OWNER_ANSWERS));
  await assert.rejects(board.answer(WS, botActor, cardId, "secret command", { choice: 0 }), new Forbidden(ONLY_OWNER_ANSWERS));
  await assert.rejects(uc.wait(WS, eve, 1, null), new NotFound("Run 1 not found."));
  assert.equal((await uc.read(WS, ana, 1)).wait!.answer, null);
});

test("a wait that changes between the owner's read and the answer: the answer is refused", async () => {
  const s = await setup();
  const cardId = await s.queue();
  await s.uc.take(WS, ana);
  await s.uc.wait(WS, ana, 1, { text: "q", choices: [] });
  const real = s.runStore.active;
  s.runStore.active = async (ids) => {
    const found = await real(ids);
    await s.uc.wait(WS, ana, 1, { text: "q", choices: ["now with choices"] });
    return found;
  };
  await assert.rejects(s.board.answer(WS, ana, cardId, "q", { text: "x" }), new Invalid(WAIT_CHANGED));
});

test("the run token lives from the take to the end of the run, however it ends", async () => {
  const ends = {
    completed: async (s: Awaited<ReturnType<typeof setup>>, cardId: number) =>
      void (await s.board.update(WS, botActor, cardId, { status: "review" })),
    stopped: async (s: Awaited<ReturnType<typeof setup>>, cardId: number) => {
      await s.board.update(WS, ana, cardId, { status: "todo" });
      // The daemon reads the state and learns that the run is over.
      assert.equal((await s.uc.read(WS, ana, 1)).state, "stopped");
    },
    failed: async (s: Awaited<ReturnType<typeof setup>>) => void (await s.uc.fail(WS, ana, 1)),
    removed: async (s: Awaited<ReturnType<typeof setup>>, cardId: number) =>
      void (await s.board.update(WS, ana, cardId, { assigneeId: null })),
    deleted: async (s: Awaited<ReturnType<typeof setup>>, cardId: number) => s.board.remove(WS, ana, cardId),
  };
  for (const [name, end] of Object.entries(ends)) {
    const s = await setup();
    const cardId = await s.queue();
    assert.equal(s.live.size, 0, name);
    await s.uc.take(WS, ana);
    assert.equal(s.live.get(1), "token-1", name);
    await end(s, cardId);
    assert.equal(s.live.size, 0, name);
  }
});

test("a run that ends between the take and its token: no run is given and no token is left", async () => {
  const s = await setup();
  const cardId = await s.queue();
  const real = s.runStore.take;
  // The owner clears the assignee right after the take statement.
  s.runStore.take = async (agentIds, workspaceId, of, engines, computerName) => {
    const run = await real(agentIds, workspaceId, of, engines, computerName);
    await s.board.update(WS, ana, cardId, { assigneeId: null });
    return run;
  };
  assert.equal(await s.uc.take(WS, ana), null);
  assert.equal(s.live.size, 0);
});

test("the company: the computer of each developer takes only the runs of that developer's agents", async () => {
  // Ana owns "Ana Claude Code" and "Ana Codex", Bob owns "Bob Cursor", Carla owns "Carla Claude Code".
  const human = (id: number, name: string): Member => ({ id, name, kind: "human", ownerId: null, start: null });
  const agentOf = (id: number, name: string, owner: Member): Member => ({ id, name, kind: "agent", ownerId: owner.id, start: "computer" });
  const [anaM, bobM, carlaM] = [human(1, "Ana"), human(2, "Bob"), human(4, "Carla")];
  const agents = [
    agentOf(3, "Ana Claude Code", anaM!),
    agentOf(5, "Ana Codex", anaM!),
    agentOf(6, "Bob Cursor", bobM!),
    agentOf(7, "Carla Claude Code", carlaM!),
  ];
  const actor = (member: Member): Server => ({ userId: member.id, kind: "human", role: "member", runId: null, computerName: `${member.name} computer`, computerId: member.id });
  const projectStore = memoryProjectStore();
  const { id: projectId } = await projectStore.insert({ workspaceId: WS, name: "P", description: "" });
  const runStore = memoryRunStore();
  const tokens = { create: async (runId: number) => `token-${runId}`, revoke: async () => {} };
  const cardCases = cards(memoryCardStore(projectStore), projectStore, { list: async () => [anaM!, bobM!, carlaM!, ...agents] });
  const log = memoryLog();
  const board = runs(runStore, cardCases, tokens, null, log);
  const uc = daemon(
    runStore,
    cardCases,
    memoryCommentStore(),
    { list: async (ownerId) => agents.filter((agent) => agent.ownerId === ownerId) },
    tokens,
    { read: async () => [] },
    projectStore,
    { save: async () => {} },
    log,
  );
  // Each owner starts one card for each of their agents: four queued runs.
  for (const agent of agents) {
    const { id } = await board.create(WS, actor(human(agent.ownerId!, "")), { projectId, title: agent.name });
    await board.update(WS, actor(human(agent.ownerId!, "")), id, { status: "in_progress", assigneeId: agent.id });
  }
  const takenBy = async (dev: Member) => {
    const names: string[] = [];
    for (let run = await uc.take(WS, actor(dev)); run; run = await uc.take(WS, actor(dev))) names.push(run.agent.name);
    return names;
  };
  // Carla first: she gets her run only, though the runs of Ana and Bob are older.
  assert.deepEqual(await takenBy(carlaM!), ["Carla Claude Code"]);
  assert.deepEqual(await takenBy(bobM!), ["Bob Cursor"]);
  assert.deepEqual(await takenBy(anaM!), ["Ana Claude Code", "Ana Codex"]);
  // A run of another developer's agent is "not found" for a computer, to read and to fail.
  const runOfBob = runStore.all().find((run) => run.agentId === 6)!;
  await assert.rejects(uc.read(WS, actor(anaM!), runOfBob.id), NotFound);
  await assert.rejects(uc.fail(WS, actor(carlaM!), runOfBob.id), NotFound);
  assert.equal((await uc.read(WS, actor(bobM!), runOfBob.id)).state, "running");
});

test("a take, a wait, the terminal going on and a failure each write one line with a server-owned outcome", async () => {
  const { uc, queue, log, projectId } = await setup();
  const cardId = await queue();
  log.texts.length = 0;
  await uc.take(WS, ana);
  await uc.take(WS, ana); // no run: no line
  await uc.wait(WS, ana, 1, { text: "Do you trust the files in this folder?", choices: ["Yes", "No"] });
  await uc.wait(WS, ana, 1, null);
  await uc.fail(WS, ana, 1);

  const ids = { workspaceId: WS, runId: 1, cardId, agentId: bot.id };
  assert.deepEqual(
    log.lines.map(({ ts, ...rest }) => rest),
    [
      { level: "info", msg: "Run taken", ...ids, projectId },
      { level: "info", msg: "Run waits for a human", ...ids },
      { level: "info", msg: "Run goes on", ...ids },
      { level: "info", msg: "Run failed", ...ids, outcome: "agent" },
    ],
  );
  assert.equal(log.texts.some((text) => text.includes("screen") || text.includes("trust")), false);
});
