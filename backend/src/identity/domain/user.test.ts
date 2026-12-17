import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_START, STARTS, type User, checkEmail, checkPassword, emailKey, isConfirmed, newAgent, newHuman, pickWorkspace } from "./user.js";

const ana: User = { id: 7, ...newHuman("Ana", "ana@example.com", "hash") };

test("a human has an email, a password hash and no owner", () => {
  assert.deepEqual(newHuman("Ana", "ana@example.com", "hash"), {
    name: "Ana",
    kind: "human",
    email: "ana@example.com",
    passwordHash: "hash",
    ownerId: null,
    start: null,
  });
});

test("a human without a valid email is rejected", () => {
  for (const email of [" ", "ana", "ana@example", "@example.com", "ana@", "a na@example.com", "ana@@example.com"]) {
    assert.throws(() => newHuman("Ana", email, "hash"), /Give a valid email, like ana@example.com\./, email);
  }
});

test("an email is kept and compared trimmed and in lower case", () => {
  assert.equal(emailKey("  Ana@Example.COM "), "ana@example.com");
  assert.equal(checkEmail(" Ana@Example.com"), "ana@example.com");
  assert.equal(newHuman("Ana", " ANA@example.com ", "hash").email, "ana@example.com");
});

test("a human made by public sign up has no password, and is not confirmed until they have one or a sign-in", () => {
  const pending = newHuman("Ana", "ana@example.com", null);
  assert.equal(pending.passwordHash, null);
  assert.equal(isConfirmed(pending, false), false);
  assert.equal(isConfirmed(newHuman("Ana", "ana@example.com", "hash"), false), true);
  assert.equal(isConfirmed(pending, true), true);
});

test("an agent has its human owner, a way to start, no email and no password", () => {
  assert.deepEqual(newAgent("Bot", ana), {
    name: "Bot",
    kind: "agent",
    email: null,
    passwordHash: null,
    ownerId: 7,
    start: "computer",
  });
});

test("an agent starts by a computer unless its owner says in the cloud or by hand", () => {
  assert.equal(DEFAULT_START, "computer");
  assert.deepEqual(STARTS, ["computer", "cloud", "hand"]);
  assert.equal(newAgent("Bot", ana).start, "computer");
  assert.equal(newAgent("Bot", ana, "hand").start, "hand");
});

test("an agent can not own an agent", () => {
  const bot: User = { id: 8, ...newAgent("Bot", ana) };
  assert.throws(() => newAgent("Bot 2", bot), /must be a human/);
});

test("an empty name is rejected for both kinds", () => {
  assert.throws(() => newHuman("", "ana@example.com", "hash"), /Name must not be empty/);
  assert.throws(() => newAgent(" ", ana), /Name must not be empty/);
});

test("a password needs at least 8 characters", () => {
  assert.equal(checkPassword("12345678"), "12345678");
  assert.throws(() => checkPassword("1234567"), /at least 8 characters/);
  assert.throws(() => checkPassword(""), /at least 8 characters/);
});

test("a token works in one workspace of its user: the only one, or the one asked for", () => {
  assert.equal(pickWorkspace([{ id: 4 }]), 4);
  assert.equal(pickWorkspace([{ id: 4 }, { id: 5 }], 5), 5);
  assert.equal(pickWorkspace([{ id: 4 }, { id: 5 }]), null);
  assert.equal(pickWorkspace([{ id: 4 }], 9), null);
  assert.equal(pickWorkspace([]), null);
});
