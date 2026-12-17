import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card } from "../api.ts";
import { DEFAULT_VIEW, arrange, filterCount, isFiltered, paramsOfView, viewFromParams, type BoardView } from "./boardView.ts";

const person = (id: number, name: string, ownerId: number | null = null) => ({ id, name, kind: ownerId === null ? "human" : "agent", ownerId, start: null }) as Card["assignee"];
const card = (id: number, title: string, edit: Partial<Card> = {}): Card => ({
  id, isStory: false, parentId: null, projectId: 1, title, description: "", status: "todo", prs: [], assignee: null, run: null, startBy: null,
  createdAt: `2026-11-${String(10 + id).padStart(2, "0")}T10:00:00.000Z`, updatedAt: `2026-11-${String(10 + id).padStart(2, "0")}T10:00:00.000Z`, ...edit,
});
const view = (edit: Partial<BoardView>): BoardView => ({ ...DEFAULT_VIEW, ...edit });
const context = { myId: 1, yourMove: (c: Card) => c.status === "review" };
const ids = (cards: Card[]) => cards.map((one) => one.id);

const cards = [
  card(1, "Write the log line", { description: "One JSON line per event", assignee: person(5, "ace-dev", 1) }),
  card(2, "Retry the sandbox start"),
  card(3, "Read allowed hosts", { assignee: person(2, "Priya"), prs: [{ id: 1, url: "u", state: "open" }] }),
  card(4, "Show the PR on the tile", { status: "review", prs: [{ id: 2, url: "u", state: "merged" }] }),
];

test("the plain view shows every card, oldest first", () => {
  assert.deepEqual(ids(arrange(cards, DEFAULT_VIEW, context)), [1, 2, 3, 4]);
  assert.equal(isFiltered(DEFAULT_VIEW), false);
});

test("the search reads the number, the title, the description and the assignee", () => {
  assert.deepEqual(ids(arrange(cards, view({ q: "#3" }), context)), [3]);
  assert.deepEqual(ids(arrange(cards, view({ q: "SANDBOX" }), context)), [2]);
  assert.deepEqual(ids(arrange(cards, view({ q: "json event" }), context)), [1]);
  assert.deepEqual(ids(arrange(cards, view({ q: "priya" }), context)), [3]);
  assert.deepEqual(ids(arrange(cards, view({ q: "nothing like this" }), context)), []);
});

test("mine is the human and the agents they own", () => {
  assert.deepEqual(ids(arrange(cards, view({ who: "mine" }), context)), [1]);
  assert.deepEqual(ids(arrange(cards, view({ who: "none" }), context)), [2, 4]);
  assert.deepEqual(ids(arrange(cards, view({ who: "2" }), context)), [3]);
  assert.deepEqual(ids(arrange(cards, view({ who: "mine" }), { ...context, myId: undefined })), []);
});

test("waiting for me uses the rule of the page", () => {
  assert.deepEqual(ids(arrange(cards, view({ needsMe: true }), context)), [4]);
});

test("the pull request filter", () => {
  assert.deepEqual(ids(arrange(cards, view({ pr: "none" }), context)), [1, 2]);
  assert.deepEqual(ids(arrange(cards, view({ pr: "open" }), context)), [3]);
  assert.deepEqual(ids(arrange(cards, view({ pr: "merged" }), context)), [4]);
  assert.deepEqual(ids(arrange(cards, view({ pr: "closed" }), context)), []);
});

test("the filters and the search work together", () => {
  assert.deepEqual(ids(arrange(cards, view({ q: "the", pr: "none" }), context)), [1, 2]);
  assert.equal(filterCount(view({ who: "mine", needsMe: true, q: "x" })), 2);
});

test("the orders", () => {
  assert.deepEqual(ids(arrange(cards, view({ order: "newest" }), context)), [4, 3, 2, 1]);
  assert.deepEqual(ids(arrange(cards, view({ order: "title" }), context)), [3, 2, 4, 1]);
  const touched = [card(1, "a", { updatedAt: "2026-11-30T00:00:00.000Z" }), card(2, "b"), card(3, "c")];
  assert.deepEqual(ids(arrange(touched, view({ order: "updated" }), context)), [1, 3, 2]);
});

test("the view goes to the address and back, and the plain view has no parameters", () => {
  assert.equal(paramsOfView(DEFAULT_VIEW).toString(), "");
  const busy = view({ q: "log", who: "5", needsMe: true, pr: "open", order: "title" });
  assert.deepEqual(viewFromParams(paramsOfView(busy)), busy);
});

test("a value in the address that is not a choice is the default", () => {
  const parsed = viewFromParams(new URLSearchParams("who=everyone&pr=maybe&order=random&needs=yes"));
  assert.deepEqual(parsed, DEFAULT_VIEW);
});

test("a teammate's link restores any selected label and the shared rank after a fresh read", () => {
  const records = [
    card(1, "First", { manualRank: 3, labels: [{ id: 8, name: "Billing" }] }),
    card(2, "Second", { manualRank: 1, labels: [{ id: 9, name: "Escalation" }] }),
    card(3, "Third", { manualRank: 2 }),
  ];
  const url = paramsOfView(view({ labels: [8, 9] })).toString();
  assert.equal(url, "label=8&label=9");
  const shared = viewFromParams(new URLSearchParams(url));
  assert.deepEqual(ids(arrange(structuredClone(records), shared, context)), [2, 1]);
  assert.deepEqual(ids(arrange(records, { ...shared, order: "oldest" }, context)), [1, 2]);
  assert.deepEqual(ids(arrange(records, view({ labels: [99] }), context)), []);
});
