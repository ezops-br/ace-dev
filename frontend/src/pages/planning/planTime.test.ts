import assert from "node:assert/strict";
import { test } from "node:test";
import { updatedLabel } from "./planTime.ts";

const now = Date.parse("2026-11-26T12:00:00Z");
const ago = (ms: number) => new Date(now - ms).toISOString();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

test("a change in the last minute is just now", () => {
  assert.equal(updatedLabel(ago(0), now), "just now");
  assert.equal(updatedLabel(ago(59_000), now), "just now");
});

test("minutes and hours count down to the unit", () => {
  assert.equal(updatedLabel(ago(MINUTE), now), "1 minute ago");
  assert.equal(updatedLabel(ago(45 * MINUTE), now), "45 minutes ago");
  assert.equal(updatedLabel(ago(HOUR), now), "1 hour ago");
  assert.equal(updatedLabel(ago(2 * HOUR + 30 * MINUTE), now), "2 hours ago");
});

test("days: yesterday, then a count, then last week", () => {
  assert.equal(updatedLabel(ago(DAY), now), "Yesterday");
  assert.equal(updatedLabel(ago(3 * DAY), now), "3 days ago");
  assert.equal(updatedLabel(ago(7 * DAY), now), "Last week");
  assert.equal(updatedLabel(ago(13 * DAY), now), "Last week");
});

test("older than two weeks is a date, with the year only for another year", () => {
  assert.match(updatedLabel(ago(30 * DAY), now), /Oct|10/);
  assert.match(updatedLabel(ago(400 * DAY), now), /2025/);
});

test("a time that is not valid is just now", () => {
  assert.equal(updatedLabel("not a date", now), "just now");
});
