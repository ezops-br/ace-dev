import assert from "node:assert/strict";
import { test } from "node:test";
import type { Caller } from "../../identity/domain/caller.js";
import { cards } from "../application/cards.js";
import { type Daemon, daemon } from "../application/daemon.js";
import { memoryRunStore } from "../application/memory-run-store.js";
import { memoryCardStore, memoryCommentStore, memoryProjectStore } from "../application/memory-stores.js";
import { runs } from "../application/runs.js";
import type { Member } from "../domain/card.js";
import { type Run, runNotFound } from "../domain/run.js";
import { daemonRoutes } from "./daemon-routes.js";
import { memoryLog } from "../../log/domain/memory-log.js";

const human: Caller = { userId: 1, name: "Ana", kind: "human", workspaceId: 7, role: "owner", runId: null, computerName: "Ana laptop", computerId: 1 };
const run: Run = { id: 4, cardId: 9, agentId: 3, state: "running", start: "computer", engine: "claude", wait: null, createdAt: "t" };
const taken = {
  id: 4,
  cardId: 9,
  engine: "claude" as const,
  agent: { id: 3, name: "Bot" },
  token: "secret",
  repos: ["acme/api", "acme/web"],
  mcpServers: [{ name: "docs", url: "https://mcp.example.com/mcp", authorization: "Bearer made-up" }],
};

const call = (daemon: Partial<Daemon>, method: string, path: string, body?: unknown) =>
  daemonRoutes(daemon as Daemon)
    .find((route) => route.method === method && route.path === path)!
    .handler({ params: { id: "4" }, query: {}, body }, human);

test("take answers the run with its token, the repositories of its project and its agent's MCP servers, or a clear empty answer that is quiet in the log", async () => {
  assert.deepEqual(await call({ take: async () => taken }, "POST", "/daemon/runs/take"), {
    status: 200,
    body: { run: taken },
    quiet: false,
  });
  assert.deepEqual(await call({ take: async () => null }, "POST", "/daemon/runs/take"), {
    status: 200,
    body: { run: null },
    quiet: true,
  });
});

test("take reads the engine report of a newer daemon, and no report from an older one", async () => {
  const asked: unknown[] = [];
  const take: Daemon["take"] = async (_ws, _caller, _images, report) => (asked.push(report), null);
  const engines = { version: 1, checkedSecondsAgo: 4, claude: "ready", codex: "signed_out" };
  for (const body of [{ engines }, undefined, {}]) assert.equal((await call({ take }, "POST", "/daemon/runs/take", body)).status, 200);
  assert.deepEqual(asked, [{ statuses: { claude: "ready", codex: "signed_out" }, checkedSecondsAgo: 4 }, null, null]);
});

test("a report of another version, engine or status, or a wrong age, is refused before any run is taken", async () => {
  let takes = 0;
  const take: Daemon["take"] = async () => (takes++, null);
  const good = { version: 1, checkedSecondsAgo: 0, claude: "ready", codex: "ready" };
  for (const engines of [
    { ...good, version: 2 },
    { ...good, gemini: "ready" },
    { ...good, claude: "maybe" },
    { version: 1, checkedSecondsAgo: 0, claude: "ready" },
    { ...good, checkedSecondsAgo: -1 },
    { ...good, checkedSecondsAgo: 1.5 },
    { ...good, checkedSecondsAgo: 86_401 },
    null,
  ]) {
    const answer = await call({ take }, "POST", "/daemon/runs/take", { engines });
    assert.equal(answer.status, 400, JSON.stringify(engines));
  }
  assert.equal((await call({ take }, "POST", "/daemon/runs/take", ["ready"])).status, 400);
  assert.equal(takes, 0);
  const route = daemonRoutes({ take } as Daemon).find((one) => one.path === "/daemon/runs/take")!;
  assert.equal(route.maxBodyBytes, 1024);
});

test("read, fail and fail-running show the run as id, state and card id, in the caller's workspace", async () => {
  const shown = { id: 4, state: "running", cardId: 9, answer: null };
  const seen: unknown[] = [];
  const daemon: Partial<Daemon> = {
    read: async (ws, _actor, id) => (seen.push([ws, id]), run),
    fail: async (ws, _actor, id) => (seen.push([ws, id]), run),
    failRunning: async (ws) => (seen.push([ws]), [run]),
  };
  assert.deepEqual(await call(daemon, "GET", "/daemon/runs/:id"), { status: 200, body: shown });
  assert.deepEqual(await call(daemon, "POST", "/daemon/runs/:id/fail", { message: "raw first line\n\nThe end of the screen:\nprivate marker" }), { status: 200, body: shown });
  assert.deepEqual(await call(daemon, "POST", "/daemon/runs/fail-running"), { status: 200, body: { failed: [shown] } });
  assert.deepEqual(seen, [[7, 4], [7, 4], [7]]);
});

test("a run that is gone is 404, a fail with no message is accepted", async () => {
  assert.deepEqual(await call({ read: async () => Promise.reject(runNotFound(4)) }, "GET", "/daemon/runs/:id"), {
    status: 404,
    body: { error: "Run 4 not found." },
  });
  assert.equal((await call({ fail: async () => run }, "POST", "/daemon/runs/:id/fail", {})).status, 200);
});

test("a wait is kept with its text and choices, cleared with DELETE, and the run answer shows the owner's answer", async () => {
  const seen: unknown[] = [];
  const answered: Run = { ...run, wait: { text: "q", choices: ["Yes", "No"], answer: { choice: 1 } } };
  const daemon: Partial<Daemon> = {
    wait: async (ws, _actor, id, shown) => (seen.push([ws, id, shown]), run),
    read: async () => answered,
  };
  const body = { text: "q", choices: ["Yes", "No"] };
  assert.equal((await call(daemon, "PUT", "/daemon/runs/:id/wait", body)).status, 200);
  assert.equal((await call(daemon, "DELETE", "/daemon/runs/:id/wait")).status, 200);
  assert.deepEqual(seen, [[7, 4, body], [7, 4, null]]);
  assert.deepEqual(await call(daemon, "GET", "/daemon/runs/:id"), {
    status: 200,
    body: { id: 4, state: "running", cardId: 9, answer: { choice: 1 } },
  });
  assert.equal((await call(daemon, "PUT", "/daemon/runs/:id/wait", { text: "q" })).status, 400);
});

// Step 16, the wall, through the routes with the real use cases. Ana (user 1) owns an agent that
// starts in the cloud and one that a computer starts. Run 1 and run 2 are cloud runs, run 3 is not.
test("the wall on the routes: a computer token gets no cloud run, a sandbox token gets no other run", async () => {
  const members: Member[] = [
    { id: 1, name: "Ana", kind: "human", ownerId: null, start: null },
    { id: 3, name: "Cloud Bot", kind: "agent", ownerId: 1, start: "cloud" },
    { id: 4, name: "Laptop Bot", kind: "agent", ownerId: 1, start: "computer" },
  ];
  const projectStore = memoryProjectStore();
  await projectStore.insert({ workspaceId: 7, name: "P", description: "" });
  const runStore = memoryRunStore();
  const tokens = { create: async () => "run-token", revoke: async () => {} };
  const cardCases = cards(memoryCardStore(projectStore), projectStore, { list: async () => members });
  const log = memoryLog();
  const board = runs(runStore, cardCases, tokens, { check: async () => ({ plan: {}, problem: null }), launch: async () => {} }, log);
  for (const agentId of [3, 3, 4]) {
    const { id } = await board.create(7, human, { projectId: 1, title: "A" });
    await board.update(7, human, id, { status: "in_progress", assigneeId: agentId });
  }
  const routes = daemonRoutes(daemon(runStore, cardCases, memoryCommentStore(), { list: async () => members.slice(1) }, tokens, { read: async () => [] }, projectStore, { save: async () => {} }, log));
  const ask = (caller: Caller, method: string, path: string, id = "0", body?: unknown) =>
    routes.find((route) => route.method === method && route.path === path)!.handler({ params: { id }, query: {}, body }, caller);
  const computer = human;
  const sandbox: Caller = { ...human, runId: 2 };
  const taken = async (caller: Caller) => ((await ask(caller, "POST", "/daemon/runs/take")).body as any).run?.id ?? null;

  // The computer token: it takes the computer run and then nothing, with two cloud runs queued.
  assert.equal(await taken(computer), 3);
  assert.equal(await taken(computer), null);
  // The sandbox token of run 2: it takes run 2 and then nothing, with cloud run 1 still queued.
  assert.equal(await taken(sandbox), 2);
  assert.equal(await taken(sandbox), null);
  assert.equal(runStore.all()[0]!.state, "queued");

  const wait = { text: "q", choices: [] };
  for (const [caller, own, others] of [[computer, "3", ["1", "2"]], [sandbox, "2", ["1", "3"]]] as const) {
    assert.equal((await ask(caller, "GET", "/daemon/runs/:id", own)).status, 200);
    for (const other of others) {
      assert.equal((await ask(caller, "GET", "/daemon/runs/:id", other)).status, 404);
      assert.equal((await ask(caller, "PUT", "/daemon/runs/:id/wait", other, wait)).status, 404);
      assert.equal((await ask(caller, "DELETE", "/daemon/runs/:id/wait", other)).status, 404);
      assert.equal((await ask(caller, "POST", "/daemon/runs/:id/fail", other, { message: "m" })).status, 404);
    }
  }
  // fail-running fails only what the caller serves.
  assert.deepEqual(((await ask(sandbox, "POST", "/daemon/runs/fail-running")).body as any).failed.map((run: any) => run.id), [2]);
  assert.deepEqual(((await ask(computer, "POST", "/daemon/runs/fail-running")).body as any).failed.map((run: any) => run.id), [3]);
  assert.deepEqual(runStore.all().map((run) => run.state), ["queued", "failed", "failed"]);
});
