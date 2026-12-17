import assert from "node:assert/strict";
import { test } from "node:test";
import { type Author, type Comment, FROM, checkBody, from, readBy } from "./comment.js";
import { Invalid } from "./errors.js";

test("a comment body must not be empty or blank", () => {
  assert.equal(checkBody("Done."), "Done.");
  assert.throws(() => checkBody(""), /Comment must not be empty/);
  assert.throws(() => checkBody(" \n\t"), /Comment must not be empty/);
  assert.throws(() => checkBody(""), Invalid);
});

// The company: Ana owns "Ana Claude Code" and "Ana Codex", Bob owns "Bob Cursor", Carla owns "Carla Claude Code".
const ana: Author = { id: 1, name: "Ana", kind: "human" };
const bob: Author = { id: 2, name: "Bob", kind: "human" };
const carla: Author = { id: 4, name: "Carla", kind: "human" };
const anaClaude: Author = { id: 3, name: "Ana Claude Code", kind: "agent" };
const bobCursor: Author = { id: 6, name: "Bob Cursor", kind: "agent" };
const ownerOf = { "Ana Claude Code": ana, "Ana Codex": ana, "Bob Cursor": bob, "Carla Claude Code": carla };

test("an agent marks as from its owner only the comments of its own owner", () => {
  assert.deepEqual([...FROM], ["your_owner", "another_human", "agent"]);
  for (const [reader, owner] of Object.entries(ownerOf)) {
    for (const human of [ana, bob, carla]) {
      // Bob is a human and owns agents, but to an agent of Ana he is another human.
      assert.equal(from(human, owner.id), human === owner ? "your_owner" : "another_human", `${reader} reads ${human.name}`);
    }
    // A comment by an agent is a report, also when the two agents have the same owner, and its own.
    for (const agent of [anaClaude, bobCursor]) assert.equal(from(agent, owner.id), "agent", reader);
  }
});

test("a reader with no owner has no owner comment, and an agent is never the owner", () => {
  assert.equal(from(ana, null), "another_human");
  assert.equal(from({ id: 1, kind: "agent" }, 1), "agent");
});

test("the mark is added to the comment as it is read, and the comment is not changed", () => {
  const comment: Comment = { id: 9, cardId: 1, author: bob, body: "Do this.", createdAt: "t" };
  assert.deepEqual(readBy(comment, ana.id), { ...comment, from: "another_human" });
  assert.deepEqual(readBy(comment, bob.id), { ...comment, from: "your_owner" });
  assert.deepEqual(Object.keys(comment), ["id", "cardId", "author", "body", "createdAt"]);
});
