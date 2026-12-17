import assert from "node:assert/strict";
import { test } from "node:test";
import { ALERT, IN_PLACE_OF_ALERT_WORD, errorText, idsOf, line } from "./line.js";

const at = new Date("2026-11-17T10:00:00.000Z");

test("a line is one JSON object on one line: ts, level, msg first, then the fields", () => {
  const text = line("info", "Run queued", { requestId: "r1", runId: 7, cardId: 3, start: "computer" }, at);
  assert.doesNotMatch(text, /\n/);
  assert.deepEqual(Object.keys(JSON.parse(text)), ["ts", "level", "msg", "requestId", "runId", "cardId", "start"]);
  assert.deepEqual(JSON.parse(text), {
    ts: "2026-11-17T10:00:00.000Z",
    level: "info",
    msg: "Run queued",
    requestId: "r1",
    runId: 7,
    cardId: 3,
    start: "computer",
  });
});

test("an id or a field that is not known is left out, and a field can not replace ts, level or msg", () => {
  const parsed = JSON.parse(line("info", "Request", { userId: undefined, agentId: undefined, reason: null, status: 200, level: "x", msg: "y" }, at));
  assert.deepEqual(parsed, { ts: "2026-11-17T10:00:00.000Z", level: "info", msg: "Request", status: 200 });
});

test("a text over several lines stays on one line", () => {
  const text = line("error", "Request", { error: "first\nsecond\r\nthird" }, at);
  assert.equal(text.split("\n").length, 1);
  assert.equal(JSON.parse(text).error, "first\nsecond\r\nthird");
});

test("the alert fires on the words error and err, alone, in any case", () => {
  for (const hit of ["error", "Error: x", "an ERR here", "ERR_INVALID", '"error":"x"', "x err"]) assert.match(hit, ALERT, hit);
  for (const miss of ["errors", "stderr", "InternalServerError", "erred", "ferret", "terror"]) assert.doesNotMatch(miss, ALERT, miss);
});

test("an info line never matches the alert: the words from outside ACE are replaced, every one", () => {
  const reason = "The agent could not start: error: git said err, ERROR and Error:error";
  const text = line("info", "Run failed", { runId: 1, reason }, at);
  assert.doesNotMatch(text, ALERT);
  assert.equal(
    JSON.parse(text).reason,
    `The agent could not start: ${IN_PLACE_OF_ALERT_WORD}: git said ${IN_PLACE_OF_ALERT_WORD}, ${IN_PLACE_OF_ALERT_WORD} and ${IN_PLACE_OF_ALERT_WORD}:${IN_PLACE_OF_ALERT_WORD}`,
  );
  // Words the alert does not fire on stay as they are.
  assert.equal(JSON.parse(line("info", "x", { reason: "stderr has errors" }, at)).reason, "stderr has errors");
});

test("an error line keeps its words: the alert must fire on it", () => {
  const text = line("error", "Request", { error: "Error: the database is down" }, at);
  assert.match(text, ALERT);
  assert.equal(JSON.parse(text).error, "Error: the database is down");
});

test("the text of a fault holds its stack and its cause; anything else is its text", () => {
  const fault = new Error("fetch failed", { cause: new Error("connect refused") });
  const text = errorText(fault);
  assert.match(text, /^Error: fetch failed\n {4}at /);
  assert.match(text, /Cause: Error: connect refused/);
  assert.equal(errorText("no answer"), "no answer");
});

test("only the ids are taken from the notes of a request", () => {
  assert.deepEqual(idsOf({ requestId: "r", userId: 2, scheduleId: 5, route: "/api/me", reason: "x", quiet: true }), { requestId: "r", userId: 2, scheduleId: 5 });
  assert.deepEqual(idsOf(undefined), {});
});
