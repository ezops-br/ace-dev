import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { httpAce } from "./http-ace.js";

test("a legacy copy offer leaves the run state and human answer available to the daemon", async t => {
  const answer = { text: "Continue" };
  const server = createServer((_req, res) => res.end(JSON.stringify({
    state: "running", answer, copyRequest: { repo: "acme/demo", environmentId: "old-editor" },
  })));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const ace = httpAce("http://127.0.0.1:" + (server.address() as AddressInfo).port, "fixture");
  assert.deepEqual(await ace.read(8), { state: "running", answer });
});

test("a take sends the engine report; a run with no engine is a Claude Code run, an unknown engine is none", async t => {
  const bodies: unknown[] = [];
  const runs = [
    { id: 1, cardId: 2, engine: "codex", token: "t", repos: [], mcpServers: [] },
    // An older server: no engine.
    { id: 3, cardId: 4, token: "t", repos: [] },
    { id: 5, cardId: 6, engine: "gemini", token: "t", repos: [] },
    { id: 7, cardId: 8, engine: null, token: "t", repos: [] },
  ];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    bodies.push([req.url, JSON.parse(Buffer.concat(chunks).toString())]);
    res.end(JSON.stringify({ run: runs.shift() }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const ace = httpAce("http://127.0.0.1:" + (server.address() as AddressInfo).port, "fixture");
  const report = { statuses: { claude: "ready", codex: "signed_out" }, checkedSecondsAgo: 7 } as const;
  assert.deepEqual((await ace.take(report))?.engine, "codex");
  assert.deepEqual((await ace.take(report))?.engine, "claude");
  assert.deepEqual((await ace.take(report))?.engine, null);
  assert.deepEqual((await ace.take(report))?.engine, null);
  const sent = { engines: { version: 1, checkedSecondsAgo: 7, claude: "ready", codex: "signed_out" } };
  assert.deepEqual(bodies, Array(4).fill(["/api/daemon/runs/take?images=1", sent]));
});
