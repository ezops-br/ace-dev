import assert from "node:assert/strict";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { stdoutLog } from "../adapters/stdout-log.js";
import type { Log } from "../domain/line.js";
import { loggedRequests } from "./http.js";

type Handler = (req: IncomingMessage, res: ServerResponse, log: Log) => Promise<void>;

/** A server with the wrapper around `handle`, and the lines it wrote, read back. */
async function serve(handle: Handler) {
  const texts: string[] = [];
  const requestLog = stdoutLog((text) => texts.push(text), () => new Date(0));
  const server = createServer(loggedRequests(requestLog, (req, res) => handle(req, res, requestLog.log)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // The last line is written when the answer is closed: give it a moment.
  const lines = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return texts.map((text) => JSON.parse(text));
  };
  return { url, texts, lines, close: () => new Promise((resolve) => server.close(resolve)) };
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

test("a request keeps a safe x-request-id, sends it back, and puts it on every line it causes", async (t) => {
  const server = await serve(async (_req, res, log) => {
    log.note({ route: "/api/things/:id", workspaceId: 4, userId: 9 });
    await pause();
    log.info("Thing done", { cardId: 3 });
    res.writeHead(204).end();
  });
  t.after(server.close);
  const answer = await fetch(`${server.url}/api/things/7`, { method: "POST", headers: { "x-request-id": "from-the-web-1" } });
  assert.equal(answer.headers.get("x-request-id"), "from-the-web-1");
  assert.deepEqual(await server.lines(), [
    { ts: "1970-01-01T00:00:00.000Z", level: "info", msg: "Thing done", requestId: "from-the-web-1", workspaceId: 4, userId: 9, cardId: 3 },
    {
      ts: "1970-01-01T00:00:00.000Z",
      level: "info",
      msg: "Request",
      requestId: "from-the-web-1",
      workspaceId: 4,
      userId: 9,
      method: "POST",
      route: "/api/things/:id",
      status: 204,
      durationMs: (await server.lines())[1].durationMs,
    },
  ]);
});

test("with no request id, or one that is not safe, ACE makes one", async (t) => {
  const server = await serve(async (_req, res) => void res.writeHead(201).end());
  t.after(server.close);
  const made = await fetch(`${server.url}/x`, { method: "POST" });
  const unsafe = await fetch(`${server.url}/x`, { method: "POST", headers: { "x-request-id": "a b" } });
  for (const answer of [made, unsafe]) assert.match(answer.headers.get("x-request-id")!, /^[0-9a-f-]{36}$/);
  assert.notEqual(made.headers.get("x-request-id"), unsafe.headers.get("x-request-id"));
  assert.deepEqual(
    (await server.lines()).map((line) => line.requestId),
    [made.headers.get("x-request-id"), unsafe.headers.get("x-request-id")],
  );
});

test("two requests at the same time keep their own ids", async (t) => {
  const server = await serve(async (req, res, log) => {
    const userId = Number(req.url!.slice(1));
    log.note({ userId });
    await pause();
    log.info("Done");
    res.writeHead(204).end();
  });
  t.after(server.close);
  await Promise.all([1, 2, 3].map((n) => fetch(`${server.url}/${n}`, { method: "POST", headers: { "x-request-id": `r${n}` } })));
  for (const line of await server.lines()) assert.equal(line.requestId, `r${line.userId}`);
});

test("a GET that succeeds and a write whose reply says quiet write nothing; a failed GET writes its line", async (t) => {
  const server = await serve(async (req, res, log) => {
    if (req.url === "/take") log.note({ quiet: true });
    if (req.url === "/missing") {
      log.note({ reason: "Card 7 not found." });
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200).end();
  });
  t.after(server.close);
  await fetch(`${server.url}/health`);
  await fetch(`${server.url}/take`, { method: "POST" });
  await fetch(`${server.url}/missing`);
  await fetch(`${server.url}/nothing-noted-for-me`, { method: "DELETE" });
  assert.deepEqual(
    (await server.lines()).map(({ level, method, status, reason }) => ({ level, method, status, reason })),
    [
      { level: "info", method: "GET", status: 404, reason: "Card 7 not found." },
      { level: "info", method: "DELETE", status: 200, reason: undefined },
    ],
  );
});

test("a refusal with no reason given gets the name of its status", async (t) => {
  const server = await serve(async (_req, res) => void res.writeHead(405).end());
  t.after(server.close);
  await fetch(`${server.url}/mcp`);
  assert.equal((await server.lines())[0].reason, "Method Not Allowed");
});

test("a handler that throws answers 500, and its one line is an error with the fault", async (t) => {
  const server = await serve(async (_req, _res, log) => {
    log.note({ route: "/api/boom" });
    throw new Error("the database is down");
  });
  t.after(server.close);
  const answer = await fetch(`${server.url}/api/boom`);
  assert.equal(answer.status, 500);
  const lines = await server.lines();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].level, "error");
  assert.equal(lines[0].route, "/api/boom");
  assert.equal(lines[0].status, 500);
  assert.match(lines[0].error, /^Error: the database is down\n/);
});

test("a line written after the answer, by work the request started, still has its ids", async (t) => {
  let later: Promise<void> = Promise.resolve();
  const server = await serve(async (_req, res, log) => {
    log.note({ runId: 5 });
    later = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      log.info("Sandbox made");
    })();
    res.writeHead(200).end();
  });
  t.after(server.close);
  await fetch(`${server.url}/x`, { method: "POST", headers: { "x-request-id": "launch" } });
  await later;
  const lines = await server.lines();
  assert.deepEqual(
    lines.map(({ msg, requestId, runId }) => ({ msg, requestId, runId })),
    [
      { msg: "Request", requestId: "launch", runId: 5 },
      { msg: "Sandbox made", requestId: "launch", runId: 5 },
    ],
  );
});

test("a line outside any request has no request id, and a note there does nothing", () => {
  const texts: string[] = [];
  const { log } = stdoutLog((text) => texts.push(text), () => new Date(0));
  log.note({ userId: 1 });
  log.info("The server listens", { port: 3000 });
  assert.deepEqual(JSON.parse(texts[0]!), { ts: "1970-01-01T00:00:00.000Z", level: "info", msg: "The server listens", port: 3000 });
});
