import assert from "node:assert/strict";
import { test } from "node:test";
import { daysLabel, stateLine } from "./schedules.ts";

test("days read as a short phrase", () => {
  assert.equal(daysLabel([1, 2, 3, 4, 5, 6, 7]), "Every day");
  assert.equal(daysLabel([1, 2, 3, 4, 5]), "Weekdays");
  assert.equal(daysLabel([1]), "Every Monday");
  assert.equal(daysLabel([1, 3, 5]), "Mon, Wed and Fri");
  assert.equal(daysLabel([6, 7]), "Sat and Sun");
});

test("the next time is in the zone of the schedule", () => {
  // 2026-11-25 11:00 UTC is 08:00 in Sao Paulo (UTC-3) and 11:00 in London.
  const nextAt = "2026-11-25T11:00:00.000Z";
  assert.equal(stateLine({ nextAt, problem: null, timeZone: "America/Sao_Paulo" }), "Next: Wed 25 Nov at 08:00.");
  assert.equal(stateLine({ nextAt, problem: null, timeZone: "UTC" }), "Next: Wed 25 Nov at 11:00.");
});

test("a problem comes first, then the next time", () => {
  const nextAt = "2026-11-25T11:00:00.000Z";
  assert.equal(
    stateLine({ nextAt, problem: "Skipped on Tue 24 Nov at 11:00: #412 is not done.", timeZone: "UTC" }),
    "Skipped on Tue 24 Nov at 11:00: #412 is not done. Next: Wed 25 Nov at 11:00.",
  );
});

test("a paused schedule shows its problem, or a plain word", () => {
  assert.equal(stateLine({ nextAt: null, problem: "Paused: ace-ops now starts by hand.", timeZone: "UTC" }), "Paused: ace-ops now starts by hand.");
  assert.equal(stateLine({ nextAt: null, problem: null, timeZone: "UTC" }), "Paused.");
});
