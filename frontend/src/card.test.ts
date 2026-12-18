import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card } from "./api.ts";
import { isYourMove, stopsWork } from "./card.ts";

const agent = { id: 5, name: "ace-dev", kind: "agent" as const, ownerId: 1, start: "computer" as const };
const card = (edit: Partial<Card>): Card => ({
  id: 7,
  isStory: false, parentId: null, projectId: 1,
  title: "A card",
  description: "",
  status: "todo",
  prs: [],
  assignee: null,
  run: null,
  startBy: null,
  createdAt: "",
  updatedAt: "",
  ...edit,
});
const run = (waits: boolean) => ({ state: "running" as const, agentId: 5, waits, wait: null });

test("a move stops work only when the card has a run and leaves In progress", () => {
  assert.equal(stopsWork(card({ run: run(false) }), "review"), true);
  assert.equal(stopsWork(card({ run: run(false) }), "in_progress"), false);
  assert.equal(stopsWork(card({}), "done"), false);
});

test("a card in Review is everyone's move", () => {
  assert.equal(isYourMove(card({ status: "review" }), 1), true);
  assert.equal(isYourMove(card({ status: "review" }), undefined), true);
});

test("a start is the move of the one human who can start the agent", () => {
  assert.equal(isYourMove(card({ startBy: 1 }), 1), true);
  assert.equal(isYourMove(card({ startBy: 1 }), 2), false);
  // Until the signed in human is known, nothing is theirs.
  assert.equal(isYourMove(card({ startBy: 1 }), undefined), false);
});

test("an agent that waits is the move of its owner only", () => {
  assert.equal(isYourMove(card({ assignee: agent, run: run(true) }), 1), true);
  assert.equal(isYourMove(card({ assignee: agent, run: run(true) }), 2), false);
  assert.equal(isYourMove(card({ assignee: agent, run: run(false) }), 1), false);
});

test("managed ACE asks only the human who receives the unanswered prompt", () => {
  const assignee = { ...agent, name: "ACE", ownerId: null, managed: true };
  const wait = { text: "Continue?", choices: [], answered: false };
  assert.equal(isYourMove(card({ assignee, run: { ...run(true), wait } }), 1), true);
  assert.equal(isYourMove(card({ assignee, run: run(true) }), 2), false);
  assert.equal(isYourMove(card({ assignee, run: { ...run(true), wait: { ...wait, answered: true } } }), 1), false);
});
