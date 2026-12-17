import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationSummary, PlanSummary } from "../../api.ts";
import { chatPath, chatScope, recentWork, whenText } from "./recent.ts";

const now = Date.parse("2026-11-26T12:00:00.000Z");

test("a chat of a project opens under the project, a workspace chat at the workspace", () => {
  assert.equal(chatPath(2, 7, null), "/w/2/chat/7");
  assert.equal(chatPath(2, 7, 3), "/w/2/p/3/chat/7");
});
const ago = (ms: number) => new Date(now - ms).toISOString();
const MIN = 60_000;
const H = 60 * MIN;
const D = 24 * H;

test("a time under a minute is Just now, also when the clock is a little behind", () => {
  assert.equal(whenText(ago(10_000), now), "Just now");
  assert.equal(whenText(ago(-5_000), now), "Just now");
});

test("minutes and hours", () => {
  assert.equal(whenText(ago(5 * MIN), now), "5 min ago");
  assert.equal(whenText(ago(59 * MIN), now), "59 min ago");
  assert.equal(whenText(ago(H), now), "1 h ago");
  assert.equal(whenText(ago(23 * H + 59 * MIN), now), "23 h ago");
});

test("days and weeks", () => {
  assert.equal(whenText(ago(D), now), "Yesterday");
  assert.equal(whenText(ago(3 * D), now), "3 days ago");
  assert.equal(whenText(ago(6 * D), now), "6 days ago");
  assert.equal(whenText(ago(7 * D), now), "Last week");
  assert.equal(whenText(ago(13 * D), now), "Last week");
  assert.equal(whenText(ago(14 * D), now), "2 weeks ago");
  assert.equal(whenText(ago(34 * D), now), "4 weeks ago");
});

test("an old time is a date, and a bad time is empty", () => {
  assert.equal(whenText("2025-01-05T10:00:00.000Z", now), "5 Jan 2025");
  assert.equal(whenText("not a date", now), "");
});

test("the scope of a chat", () => {
  assert.equal(chatScope(null, undefined, false), "Workspace chat");
  assert.equal(chatScope(3, "Platform", false), "Project · Platform");
  assert.equal(chatScope(3, undefined, true), "Loading project.");
  assert.equal(chatScope(3, undefined, false), "Project unavailable.");
});

const chat = (id: number, projectId: number | null, updatedAt: string): ConversationSummary => ({
  id, title: `Chat ${id}`, projectId, updatedAt, plan: null,
});
const plan = (id: number, projectId: number, updatedAt: string): PlanSummary => ({
  id, projectId, title: `Plan ${id}`, revision: 1, status: "draft", updatedAt, access: "creator", visibility: "project",
});

test("recent work mixes chats and plans, newest first, with a context and a link", () => {
  const items = recentWork(
    [chat(1, null, ago(5 * D)), chat(2, 7, ago(2 * H))],
    [plan(9, 7, ago(H)), plan(8, 4, ago(9 * D))],
    2,
    (id) => (id === 7 ? "Platform" : `Project #${id}`),
  );
  assert.deepEqual(items.map((item) => [item.title, item.context, item.to]), [
    ["Plan 9", "Plan · Platform", "/w/2/p/7/planning/9"],
    ["Chat 2", "Chat · Platform", "/w/2/p/7/chat/2"],
    ["Chat 1", "Chat · Workspace", "/w/2/chat/1"],
    ["Plan 8", "Plan · Project #4", "/w/2/p/4/planning/8"],
  ]);
});

test("recent work of nothing is empty", () => {
  assert.deepEqual(recentWork([], [], 1, () => ""), []);
});
