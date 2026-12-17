import assert from "node:assert/strict";
import { test } from "node:test";
import { SignUpClosed, addPersonChange, checkSignUpOpen, needsOwnWorkspace, ownWorkspaceName, signUpChange } from "./sign-up.js";
import { type User, newHuman } from "./user.js";

const confirmed: User = { id: 1, ...newHuman("Ana", "ana@example.com", "hash") };
const pending: User = { id: 2, ...newHuman("Bob", "bob@example.com", null) };

test("closed sign up is refused, in the person's words", () => {
  assert.throws(() => checkSignUpOpen(false), new SignUpClosed());
  assert.equal(new SignUpClosed().message, "Sign up is closed on this server.");
  assert.doesNotThrow(() => checkSignUpOpen(true));
});

test("a sign up makes an account, renames one that is not confirmed, and keeps a confirmed one", () => {
  assert.equal(signUpChange(null, false), "create");
  assert.equal(signUpChange(pending, false), "rename");
  assert.equal(signUpChange(confirmed, false), "keep");
});

test("Add a person makes an account, takes the place of one that is not confirmed, and lets a confirmed one join", () => {
  assert.equal(addPersonChange(null, false), "create");
  assert.equal(addPersonChange(pending, false), "replace");
  assert.equal(addPersonChange(confirmed, false), "join");
});

test("an account with a Google or GitHub sign-in and no password is confirmed: it holds its email", () => {
  assert.equal(signUpChange(pending, true), "keep");
  assert.equal(addPersonChange(pending, true), "join");
});

test("a human's own workspace is named after them, and only a human in no workspace gets one", () => {
  assert.equal(ownWorkspaceName("Ana Silva"), "Ana Silva's workspace");
  assert.equal(needsOwnWorkspace(0), true);
  assert.equal(needsOwnWorkspace(1), false);
});
