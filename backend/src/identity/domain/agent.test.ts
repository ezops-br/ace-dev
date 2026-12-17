import assert from "node:assert/strict";
import { test } from "node:test";
import { NoSuchAgent, ONLY_ITS_OWNER, ownAgent } from "./agent.js";
import { NotAllowed } from "./people.js";
import { type Member } from "./user.js";

const ana = { userId: 1, kind: "human" } as const;
const bob = { userId: 2, kind: "human" } as const;
const members: Member[] = [
  { id: 1, name: "Ana", kind: "human", ownerId: null, start: null },
  { id: 2, name: "Bob", kind: "human", ownerId: null, start: null },
  { id: 3, name: "Ana Claude Code", kind: "agent", ownerId: 1, start: "computer" },
  { id: 4, name: "Bob Codex", kind: "agent", ownerId: 2, start: "hand" },
];

test("a human manages the agents they own", () => {
  assert.equal(ownAgent(ana, 3, members), members[2]);
  assert.equal(ownAgent(bob, 4, members), members[3]);
});

test("nobody manages the agent of another human, in either direction", () => {
  assert.throws(() => ownAgent(bob, 3, members), new NotAllowed(ONLY_ITS_OWNER));
  assert.throws(() => ownAgent(ana, 4, members), new NotAllowed(ONLY_ITS_OWNER));
});

test("an agent manages no agent, not even itself", () => {
  assert.throws(() => ownAgent({ userId: 3, kind: "agent" }, 3, members), new NotAllowed(ONLY_ITS_OWNER));
});

test("a human and an id outside the workspace are not agents of it", () => {
  assert.throws(() => ownAgent(ana, 1, members), NoSuchAgent);
  assert.throws(() => ownAgent(ana, 9, members), NoSuchAgent);
});
