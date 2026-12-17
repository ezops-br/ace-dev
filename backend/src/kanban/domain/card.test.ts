import assert from "node:assert/strict";
import { test } from "node:test";
import { type Member, type StoredCard, checkAssignee, checkEdit, checkPrUrl, withAssignee } from "./card.js";
import { Invalid, NotFound } from "./errors.js";

test("a PR address must be an http or https URL", () => {
  assert.equal(checkPrUrl("https://github.com/acme/app/pull/151"), "https://github.com/acme/app/pull/151");
  assert.equal(checkPrUrl("http://git.local/acme/app/pull/2"), "http://git.local/acme/app/pull/2");
  for (const bad of ["", " ", "not a url", "github.com/acme/app/pull/1", "ftp://host/x", "javascript:alert(1)"]) {
    assert.throws(() => checkPrUrl(bad), new Invalid("PR address must be an http or https URL."), bad);
  }
});

test("an edit must hold at least one field", () => {
  assert.deepEqual(checkEdit({ description: "" }), { description: "" });
  assert.throws(() => checkEdit({}), /Nothing to update/);
});

const members: Member[] = [
  { id: 1, name: "Ana", kind: "human", ownerId: null, start: null },
  { id: 2, name: "Bot", kind: "agent", ownerId: 1, start: "computer" },
];

test("an edit may hold only an assignee, or null to give the card to nobody", () => {
  assert.deepEqual(checkEdit({ assigneeId: 2 }), { assigneeId: 2 });
  assert.deepEqual(checkEdit({ assigneeId: null }), { assigneeId: null });
});

test("a card can be given only to a member; any other id is an unknown user", () => {
  checkAssignee(1, members);
  checkAssignee(2, members);
  assert.throws(() => checkAssignee(3, members), new NotFound("User 3 not found."));
  assert.throws(() => checkAssignee(1, []), new NotFound("User 1 not found."));
});

test("a card shows its assignee as id, name and kind, or null", () => {
  const stored: StoredCard = {
    id: 1,
    isStory: false, parentId: null, projectId: 3,
    title: "A",
    description: "",
    status: "todo",
    prs: [{ id: 5, url: "https://github.com/acme/api/pull/1", state: "open" }],
    assigneeId: 2,
    createdAt: "t",
    updatedAt: "t",
  };
  const { assigneeId, ...rest } = stored;
  assert.deepEqual(withAssignee(stored, members), { ...rest, assignee: { id: 2, name: "Bot", kind: "agent", ownerId: 1, start: "computer" } });
  assert.deepEqual(withAssignee({ ...stored, assigneeId: null }, members), { ...rest, assignee: null });
  // A user who left the workspace is shown as nobody.
  assert.deepEqual(withAssignee({ ...stored, assigneeId: 9 }, members), { ...rest, assignee: null });
});
