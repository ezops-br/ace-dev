import assert from "node:assert/strict";
import { test } from "node:test";
import { prLabel, prTag } from "./api.ts";
import { initials, memberLabel } from "./member.ts";

test("initials take the first letter of the first two words", () => {
  assert.equal(initials("sam rivera nair"), "SR");
  assert.equal(initials("ace-dev"), "A");
});

test("an agent is marked with whose it is", () => {
  const human = { id: 1, name: "Sam", kind: "human" as const, ownerId: null, start: null };
  const agent = { id: 5, name: "ace-dev", kind: "agent" as const, ownerId: 1, start: "hand" as const };
  assert.equal(memberLabel(human, 1), "Sam");
  assert.equal(memberLabel(agent, 1), "ace-dev (your agent)");
  assert.equal(memberLabel({ ...agent, ownerName: "Priya" }, 2), "ace-dev (agent of Priya)");
  // Until the list of members is in, the owner's name is not known.
  assert.equal(memberLabel(agent, 2), "ace-dev (agent)");
});

test("only the managed ACE has no owner label when a personal agent has the same name", () => {
  const personal = { id: 5, name: "ACE", kind: "agent" as const, ownerId: 1, start: "hand" as const };
  assert.equal(memberLabel(personal, 1), "ACE (your agent)");
  assert.equal(memberLabel({ ...personal, id: 9, ownerId: null, managed: true }, 1), "ACE");
});

test("the PR tag of a tile counts or numbers the pull requests", () => {
  assert.equal(prTag([{ id: 1, url: "https://github.com/o/api/pull/151" }]), "PR #151");
  assert.equal(prTag([{ id: 1, url: "https://example.com/review" }]), "PR");
  assert.equal(prTag([{ id: 1, url: "a" }, { id: 2, url: "b" }]), "2 PRs");
  assert.equal(prLabel("https://github.com/o/api/pull/151"), "api #151");
});
