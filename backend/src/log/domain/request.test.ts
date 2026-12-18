import assert from "node:assert/strict";
import { test } from "node:test";
import { ALERT } from "./line.js";
import { memoryLog } from "./memory-log.js";
import { isQuiet, outsideCall, requestEnd, requestIdFrom } from "./request.js";

test("a request id from the client is kept when it is short and safe", () => {
  assert.equal(requestIdFrom("abc-123_X.y"), "abc-123_X.y");
  assert.equal(requestIdFrom("a".repeat(64)), "a".repeat(64));
  assert.equal(requestIdFrom("4f1c2d3e-0000-4000-8000-123456789abc"), "4f1c2d3e-0000-4000-8000-123456789abc");
});

test("a request id that is long, empty, repeated or holds other signs is not kept", () => {
  for (const bad of ["", "a".repeat(65), "a b", 'a"b', "a\nb", "a/b", "a=b;c", "{}"]) assert.equal(requestIdFrom(bad), null, bad);
  assert.equal(requestIdFrom(undefined), null);
  assert.equal(requestIdFrom(["a", "b"]), null);
});

test("a GET that succeeds is quiet; a write is quiet only when its reply says so", () => {
  assert.equal(isQuiet({ method: "GET", status: 200, quiet: false }), true);
  assert.equal(isQuiet({ method: "GET", status: 304, quiet: false }), true);
  assert.equal(isQuiet({ method: "POST", status: 200, quiet: false }), false);
  assert.equal(isQuiet({ method: "POST", status: 200, quiet: true }), true);
  assert.equal(isQuiet({ method: "DELETE", status: 204, quiet: false }), false);
});

test("a request that fails is never quiet, a GET or a reply that says quiet too", () => {
  assert.equal(isQuiet({ method: "GET", status: 404, quiet: false }), false);
  assert.equal(isQuiet({ method: "GET", status: 503, quiet: false }), false);
  assert.equal(isQuiet({ method: "POST", status: 400, quiet: true }), false);
});

const request = { method: "PATCH", route: "/api/workspaces/:w/cards/:id", durationMs: 12, quiet: false, reason: undefined };

test("the last line of a request: method, route, status and time; a quiet one writes nothing", () => {
  assert.deepEqual(requestEnd({ ...request, status: 200 }), {
    level: "info",
    fields: { method: "PATCH", route: "/api/workspaces/:w/cards/:id", status: 200, durationMs: 12 },
  });
  assert.equal(requestEnd({ ...request, method: "GET", status: 200 }), null);
});

test("a refusal is info with its reason; a 5xx and a thrown fault are errors", () => {
  assert.deepEqual(requestEnd({ ...request, status: 403, reason: "Only a human can move a card to done." }), {
    level: "info",
    fields: { method: "PATCH", route: "/api/workspaces/:w/cards/:id", status: 403, durationMs: 12, reason: "Only a human can move a card to done." },
  });
  const fault = new Error("the database is down");
  assert.deepEqual(requestEnd({ ...request, method: "GET", status: 500, fault }), {
    level: "error",
    error: fault,
    fields: { method: "GET", route: "/api/workspaces/:w/cards/:id", status: 500, durationMs: 12 },
  });
  assert.equal(requestEnd({ ...request, status: 503, reason: "ACE could not send the email. Try again." })?.level, "error");
  // A quiet GET that crashes after its answer started is still written.
  assert.equal(requestEnd({ ...request, method: "GET", status: 200, fault })?.level, "error");
});

test("a refused request's line does not match the alert, an error line does", () => {
  const log = memoryLog();
  for (const [status, reason] of [
    [401, "Wrong email or password."],
    [400, "The body is not valid JSON."],
    [404, "Not Found"],
    [403, "Only an owner can add a person."],
  ] as const) {
    const ended = requestEnd({ ...request, status, reason })!;
    assert.equal(ended.level, "info");
    log.info("Request", ended.fields);
  }
  log.error("Request", new Error("boom"), { status: 500 });
  const [errorLine, ...infoLines] = log.texts.reverse();
  for (const text of infoLines) assert.doesNotMatch(text, ALERT, text);
  assert.match(errorLine!, ALERT);
});

test("a call to another service: info with its status, an error with no answer or a 5xx", () => {
  const call = { service: "github", asked: "GET /user", durationMs: 40 };
  assert.deepEqual(outsideCall({ ...call, status: 200 }), { level: "info", fields: { ...call, status: 200 } });
  assert.equal(outsideCall({ ...call, status: 404 }).level, "info");
  assert.deepEqual(outsideCall({ ...call, status: 502 }), { level: "error", error: "github answered 502", fields: { ...call, status: 502 } });
  const fault = new Error("fetch failed");
  assert.deepEqual(outsideCall({ ...call, fault }), { level: "error", error: fault, fields: { ...call, status: undefined } });
});

test("a timed call writes its line and gives the answer, or throws on what the work threw", async () => {
  const log = memoryLog();
  assert.equal(await log.call("aws", "AssumeRoleWithWebIdentity", async () => ({ code: 200 }), (answer) => answer.code).then((a) => a.code), 200);
  await assert.rejects(
    log.call("daytona", "create the sandbox", async () => {
      throw new Error("fetch failed");
    }, () => 0),
    /fetch failed/,
  );
  assert.deepEqual(
    log.lines.map(({ level, service, asked, status }) => ({ level, service, asked, status })),
    [
      { level: "info", service: "aws", asked: "AssumeRoleWithWebIdentity", status: 200 },
      { level: "error", service: "daytona", asked: "create the sandbox", status: undefined },
    ],
  );
  assert.match(String(log.lines[1]!.error), /fetch failed/);
});
