import assert from "node:assert/strict";
import { test } from "node:test";
import { STATUSES } from "./card.js";
import { Forbidden } from "./errors.js";
import {
  type Action,
  type Actor,
  PERMISSIONS,
  checkMay,
  checkMayAssign,
  checkMayPutIn,
  limitsOf,
  may,
  mayStart,
  who,
} from "./permission.js";

const owner: Actor = { userId: 1, kind: "human", role: "owner" };
const member: Actor = { userId: 2, kind: "human", role: "member" };
const agent: Actor = { userId: 3, kind: "agent", role: "member" };
const startRefusal = "Only the human who owns an agent can start it.";
const assignRefusal = "An agent can assign a card only to itself, not to another user and not to nobody.";
const reposRefusal = "Only an owner of the workspace can choose the repositories of a project.";

// The table of docs/plan.md, one line per row and one answer per kind of caller.
const table: [Action, { owner: boolean; member: boolean; agent: boolean }, string][] = [
  ["moveToDone", { owner: true, member: true, agent: false }, "Only a human can move a card to done."],
  ["deleteCard", { owner: true, member: true, agent: false }, "Only a human can delete a card."],
  ["assignToAnyone", { owner: true, member: true, agent: false }, assignRefusal],
  ["createProject", { owner: true, member: true, agent: false }, "Only a human can create a project."],
  ["editProject", { owner: true, member: true, agent: false }, "Only a human can change a project's name and key."],
  ["describeProject", { owner: true, member: true, agent: false }, "Only a human can change the description of a project."],
  ["editProjectKnowledge", { owner: true, member: true, agent: false }, "Only a human can save project knowledge."],
  ["chooseRepos", { owner: true, member: false, agent: false }, reposRefusal],
  ["startAgentOfAnother", { owner: false, member: false, agent: false }, startRefusal],
];

test("the table has exactly the rows under test", () => {
  assert.deepEqual(Object.keys(PERMISSIONS), table.map(([action]) => action));
});

for (const [action, expected, refusal] of table) {
  for (const [name, actor] of Object.entries({ owner, member, agent })) {
    const allowed = expected[name as keyof typeof expected];
    test(`${action}: ${name} ${allowed ? "may" : "may not"}`, () => {
      assert.equal(may(actor, action), allowed);
      if (allowed) checkMay(actor, action);
      else assert.throws(() => checkMay(actor, action), new Forbidden(refusal));
    });
  }
}

test("an agent is an agent whatever its role says", () => {
  const agentOwner: Actor = { userId: 4, kind: "agent", role: "owner" };
  assert.equal(who(agentOwner), "agent");
  for (const [action] of table) assert.equal(may(agentOwner, action), false);
});

test("only done is a guarded status, and only for an agent", () => {
  for (const status of [...STATUSES, undefined]) {
    checkMayPutIn(owner, status);
    checkMayPutIn(member, status);
    if (status === "done") {
      assert.throws(() => checkMayPutIn(agent, status), new Forbidden("Only a human can move a card to done."));
    } else {
      checkMayPutIn(agent, status);
    }
  }
});

test("a human may give a card to any user or to nobody; an agent only to itself", () => {
  for (const human of [owner, member]) {
    for (const assigneeId of [owner.userId, member.userId, agent.userId, null, undefined]) {
      checkMayAssign(human, assigneeId);
    }
  }
  checkMayAssign(agent, agent.userId);
  // An edit that does not name an assignee is not an assignment.
  checkMayAssign(agent, undefined);
  for (const assigneeId of [owner.userId, member.userId, null]) {
    assert.throws(() => checkMayAssign(agent, assigneeId), new Forbidden(assignRefusal));
  }
});

test("only the human who owns an agent may start it, whatever the role in the workspace", () => {
  // The owner of the workspace owns nothing here. The member owns one agent.
  const mine = { ownerId: member.userId };
  assert.equal(mayStart(member, mine), true);
  assert.equal(mayStart(owner, mine), false);
  assert.equal(mayStart(agent, mine), false);
  // An agent is never an owner, even if a row said so.
  assert.equal(mayStart(agent, { ownerId: agent.userId }), false);
  // A human is not an agent: there is nothing to start.
  assert.equal(mayStart(owner, { ownerId: null }), false);
});

test("the limits of each kind of caller are its refusal sentences", () => {
  assert.deepEqual(limitsOf("owner"), [startRefusal]);
  assert.deepEqual(limitsOf("member"), [reposRefusal, startRefusal]);
  assert.deepEqual(limitsOf("agent"), table.map(([, , refusal]) => refusal));
});
