import assert from "node:assert/strict";
import { test } from "node:test";
import { type GitHubPerson, GitHubRefused, checkSignInState, githubAccount, signInState } from "./github.js";

const person: GitHubPerson = {
  id: 77,
  login: "ana-gh",
  name: "Ana Silva",
  emails: [
    { email: "old@example.com", primary: false, verified: true },
    { email: "Ana@Example.com", primary: true, verified: true },
  ],
};

test("a sign-in state starts with sign-in., apart from the states of step 22, and holds the cookie's secret", () => {
  assert.equal(signInState("s-1"), "sign-in.s-1");
  assert.doesNotThrow(() => checkSignInState("sign-in.s-1", "s-1"));
});

test("a state with no cookie, from another browser or of another kind has expired", () => {
  const expired = new GitHubRefused("expired");
  assert.throws(() => checkSignInState("sign-in.s-1", ""), expired);
  assert.throws(() => checkSignInState("sign-in.s-1", "s-2"), expired);
  assert.throws(() => checkSignInState("s-1", "s-1"), expired);
  assert.throws(() => checkSignInState("sign-in.", ""), expired);
  assert.equal(expired.message, "This GitHub sign-in has expired. Try again.");
  assert.equal(new GitHubRefused("code").message, "GitHub did not accept this sign-in. Try again.");
});

test("a GitHub account: GitHub's id as text, its login and name, and the verified primary email in its kept form", () => {
  assert.deepEqual(githubAccount(person), {
    provider: "github",
    id: "77",
    name: "Ana Silva",
    login: "ana-gh",
    email: "ana@example.com",
    authority: false,
  });
});

test("no verified primary email, or no email permission: the account has no email", () => {
  assert.equal(githubAccount({ ...person, emails: [{ email: "ana@example.com", primary: true, verified: false }] }).email, null);
  assert.equal(githubAccount({ ...person, emails: [{ email: "ana@example.com", primary: false, verified: true }] }).email, null);
  assert.equal(githubAccount({ ...person, emails: [] }).email, null);
});

test("GitHub is never the authority for an email", () => {
  assert.equal(githubAccount(person).authority, false);
});
