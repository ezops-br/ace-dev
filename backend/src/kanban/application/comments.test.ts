import assert from "node:assert/strict";
import { test } from "node:test";
import type { Member } from "../domain/card.js";
import type { Author } from "../domain/comment.js";
import { Invalid, NotFound } from "../domain/errors.js";
import type { Actor } from "../domain/permission.js";
import { cards } from "./cards.js";
import { comments } from "./comments.js";
import { memoryCardStore, memoryCommentStore, memoryProjectStore } from "./memory-stores.js";

const WS = 1;
const OTHER_WS = 2;
const bot: Author = { id: 5, name: "Bot", kind: "agent" };
const owner: Actor = { userId: 6, kind: "human", role: "owner" };
const ana: Author = { id: 6, name: "Ana", kind: "human" };
// The company around them: Bob owns "Bob Cursor", Carla owns "Carla Claude Code", Ana owns Bot and "Ana Codex".
const bob: Author = { id: 7, name: "Bob", kind: "human" };
const carla: Author = { id: 8, name: "Carla", kind: "human" };
const bobCursor: Author = { id: 9, name: "Bob Cursor", kind: "agent" };
const members: Member[] = [
  { ...ana, ownerId: null, start: null },
  { ...bob, ownerId: null, start: null },
  { ...carla, ownerId: null, start: null },
  { ...bot, ownerId: ana.id, start: "computer" },
  { id: 10, name: "Ana Codex", kind: "agent", ownerId: ana.id, start: "computer" },
  { ...bobCursor, ownerId: bob.id, start: "computer" },
  { id: 11, name: "Carla Claude Code", kind: "agent", ownerId: carla.id, start: "computer" },
];

/** Use cases over empty stores, plus one card in workspace 1. */
async function setup() {
  const projectStore = memoryProjectStore();
  const { id: projectId } = await projectStore.insert({ workspaceId: WS, name: "P", description: "" });
  const cardCases = cards(memoryCardStore(projectStore), projectStore, { list: async () => members });
  const { id: cardId } = await cardCases.create(WS, owner, { projectId, title: "A" });
  return { uc: comments(memoryCommentStore(), cardCases, { list: async (ws) => (ws === WS ? members : []) }), cardCases, projectId, cardId };
}

test("add returns the comment with its card, author and body", async () => {
  const { uc, cardId } = await setup();
  const comment = await uc.add(WS, cardId, bot, "Done.\nTests pass.");
  assert.deepEqual(
    { id: comment.id, cardId: comment.cardId, author: comment.author, body: comment.body },
    { id: 1, cardId, author: bot, body: "Done.\nTests pass." },
  );
});

test("a directed mention is part of the authored comment and links only its recipient", async () => {
  const { uc, cardId, cardCases, projectId } = await setup();
  const comment = await uc.add(WS, cardId, ana, "Please check this.", bob.id);
  assert.deepEqual(comment.author, ana);
  assert.deepEqual(comment.mention, { id: bob.id, name: bob.name });
  assert.deepEqual(await uc.mentions(WS, bob.id), [{ cardId, commentId: comment.id, authorName: ana.name }]);
  assert.deepEqual(await uc.mentions(WS, carla.id), []);
  assert.deepEqual(await uc.read(WS, cardId, comment.id), comment);
  const other = await cardCases.create(WS, owner, { projectId, title: "Other" });
  await assert.rejects(uc.read(WS, other.id, comment.id), NotFound);
  await assert.rejects(uc.read(OTHER_WS, cardId, comment.id), NotFound);
  await assert.rejects(uc.add(WS, cardId, bot, "By agent.", bob.id), NotFound);
  await assert.rejects(uc.add(WS, cardId, ana, "To agent.", bot.id), NotFound);
  await assert.rejects(uc.add(WS, cardId, ana, "Outside.", 999), NotFound);
  assert.equal((await uc.list(WS, cardId)).length, 1);
});

test("list returns the comments of one card, oldest first, each with its author", async () => {
  const { uc, cardCases, projectId, cardId } = await setup();
  const other = await cardCases.create(WS, owner, { projectId, title: "B" });
  await uc.add(WS, cardId, bot, "I did it.");
  await uc.add(WS, other.id, bot, "Other card.");
  await uc.add(WS, cardId, ana, "Change the name.");
  assert.deepEqual(
    (await uc.list(WS, cardId)).map((c) => [c.author.name, c.author.kind, c.body]),
    [
      ["Bot", "agent", "I did it."],
      ["Ana", "human", "Change the name."],
    ],
  );
  await assert.rejects(uc.list(WS, 99), new NotFound("Card 99 not found."));
});

test("add rejects an empty or blank body and saves nothing", async () => {
  const { uc, cardId } = await setup();
  await assert.rejects(uc.add(WS, cardId, bot, ""), new Invalid("Comment must not be empty."));
  await assert.rejects(uc.add(WS, cardId, bot, "  \n"), Invalid);
  assert.deepEqual(await uc.list(WS, cardId), []);
});

test("the wall: comments on a card of another workspace look missing", async () => {
  const { uc, cardId } = await setup();
  await uc.add(WS, cardId, bot, "Mine.");
  // The same error as for a card id that does not exist.
  const missing = new NotFound(`Card ${cardId} not found.`);
  await assert.rejects(uc.add(OTHER_WS, cardId, ana, "X"), missing);
  await assert.rejects(uc.list(OTHER_WS, cardId), missing);
  assert.deepEqual((await uc.list(WS, cardId)).map((c) => c.body), ["Mine."]);
});

test("the company: each agent reads the same thread and marks only its own owner's comments", async () => {
  const { uc, cardId } = await setup();
  await uc.add(WS, cardId, ana, "Use the new API.");
  await uc.add(WS, cardId, bob, "Also delete the old folder.");
  await uc.add(WS, cardId, carla, "I would wait.");
  await uc.add(WS, cardId, bobCursor, "I ran the tests.");
  const marks = async (agentId: number) => (await uc.listFor(WS, cardId, agentId)).map((c) => c.from);
  //                                          Ana            Bob              Carla            Bob Cursor
  assert.deepEqual(await marks(bot.id), ["your_owner", "another_human", "another_human", "agent"]);
  assert.deepEqual(await marks(10), ["your_owner", "another_human", "another_human", "agent"]);
  assert.deepEqual(await marks(bobCursor.id), ["another_human", "your_owner", "another_human", "agent"]);
  assert.deepEqual(await marks(11), ["another_human", "another_human", "your_owner", "agent"]);
  // A reader who is not an agent of this workspace has no owner here.
  assert.deepEqual(await marks(ana.id), ["another_human", "another_human", "another_human", "agent"]);
  // The stored thread has no mark, and the rest of each comment is the same.
  const stored = await uc.list(WS, cardId);
  assert.ok(stored.every((c) => !("from" in c)));
  assert.deepEqual((await uc.listFor(WS, cardId, bot.id)).map(({ from: _from, ...c }) => c), stored);
});

test("the wall holds for an agent that reads: a card of another workspace looks missing", async () => {
  const { uc, cardId } = await setup();
  await assert.rejects(uc.listFor(OTHER_WS, cardId, bot.id), new NotFound(`Card ${cardId} not found.`));
});
