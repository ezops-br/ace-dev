import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AlreadyMember,
  NoSuchPerson,
  NotAllowed,
  ONLY_AN_OWNER,
  type Person,
  checkMayManagePeople,
  checkNotMember,
  checkRemoval,
  leaving,
} from "./people.js";
import type { Member } from "./user.js";

const ana: Person = { id: 1, name: "Ana", email: "ana@example.com", role: "owner" };
const bob: Person = { id: 2, name: "Bob", email: "bob@example.com", role: "member" };
const carla: Person = { id: 3, name: "Carla", email: "carla@example.com", role: "owner" };

test("an owner may add and remove people; a member and an agent get the sentence", () => {
  checkMayManagePeople({ kind: "human", role: "owner" });
  assert.throws(() => checkMayManagePeople({ kind: "human", role: "member" }), new NotAllowed(ONLY_AN_OWNER));
  assert.throws(() => checkMayManagePeople({ kind: "agent", role: "member" }), new NotAllowed(ONLY_AN_OWNER));
  assert.throws(() => checkMayManagePeople({ kind: "agent", role: "owner" }), new NotAllowed(ONLY_AN_OWNER));
});

test("a human joins a workspace once", () => {
  checkNotMember({ id: 9 }, [ana, bob]);
  assert.throws(() => checkNotMember({ id: 2 }, [ana, bob]), AlreadyMember);
});

test("an owner removes a member, and another owner", () => {
  assert.equal(checkRemoval(ana.id, bob.id, [ana, bob]), bob);
  assert.equal(checkRemoval(ana.id, carla.id, [ana, bob, carla]), carla);
});

test("a member removes nobody", () => {
  assert.throws(() => checkRemoval(bob.id, ana.id, [ana, bob, carla]), new NotAllowed(ONLY_AN_OWNER));
});

test("someone who is no longer in the workspace removes nobody", () => {
  assert.throws(() => checkRemoval(9, bob.id, [ana, bob]), new NotAllowed(ONLY_AN_OWNER));
});

test("an owner can not remove themself", () => {
  assert.throws(() => checkRemoval(ana.id, ana.id, [ana, bob, carla]), /can not remove yourself/);
});

test("the last owner can not be removed", () => {
  assert.throws(() => checkRemoval(ana.id, ana.id, [ana, bob]), /Ana is the last owner/);
  assert.throws(() => checkRemoval(bob.id, ana.id, [ana, bob]), /Ana is the last owner/);
});

test("only a human member of the workspace can be removed", () => {
  assert.throws(() => checkRemoval(ana.id, 9, [ana, bob]), NoSuchPerson);
});

test("removing a human removes that human and every agent they own, and nobody else", () => {
  const members: Member[] = [
    { id: 1, name: "Ana", kind: "human", ownerId: null, start: null },
    { id: 2, name: "Bob", kind: "human", ownerId: null, start: null },
    { id: 4, name: "Ana Claude", kind: "agent", ownerId: 1, start: "computer" },
    { id: 5, name: "Bob Claude", kind: "agent", ownerId: 2, start: "computer" },
    { id: 6, name: "Bob Codex", kind: "agent", ownerId: 2, start: "computer" },
  ];
  assert.deepEqual(leaving(2, members), [2, 5, 6]);
  assert.deepEqual(leaving(1, members), [1, 4]);
});
