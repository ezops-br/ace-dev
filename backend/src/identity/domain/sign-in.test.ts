import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LINKED_TWICE,
  type ProviderAccount,
  SignInRefused,
  checkNoOtherLogin,
  emailInUse,
  noEmail,
  otherLogin,
  signUpName,
  whoSignsIn,
} from "./sign-in.js";
import { SignUpClosed } from "./sign-up.js";
import { type User, newHuman } from "./user.js";

const gmail: ProviderAccount = { provider: "google", id: "g-1", name: "Ana", login: null, email: "ana@gmail.com", authority: true };
const other: ProviderAccount = { ...gmail, email: "ana@example.com", authority: false };
const github: ProviderAccount = { provider: "github", id: "7", name: null, login: "ana-gh", email: "ana@example.com", authority: false };

const confirmed: User = { id: 1, ...newHuman("Ana", "ana@gmail.com", "hash") };
const pending: User = { id: 2, ...newHuman("Bob", "ana@gmail.com", null) };

const choose = (account: ProviderAccount, more: Partial<Parameters<typeof whoSignsIn>[0]> = {}) =>
  whoSignsIn({ account, loginOwner: null, linked: [], emailOwner: null, signUpOpen: true, ...more });

test("1. an account that signs a human in already signs that human in, whatever the email says", () => {
  assert.deepEqual(choose(other, { loginOwner: 9, emailOwner: { user: confirmed, hasLogin: false } }), { kind: "known", userId: 9 });
  assert.deepEqual(choose({ ...github, email: null }, { loginOwner: 9, signUpOpen: false }), { kind: "known", userId: 9 });
});

test("2. GitHub: the one human who linked the account gets it as a sign-in; two who did are refused", () => {
  assert.deepEqual(choose(github, { linked: [4] }), { kind: "add_login", userId: 4 });
  assert.deepEqual(choose({ ...github, email: null }, { linked: [4], signUpOpen: false }), { kind: "add_login", userId: 4 });
  assert.throws(() => choose(github, { linked: [4, 5] }), new SignInRefused(LINKED_TWICE));
});

test("2. a Google account is never joined through a GitHub link", () => {
  assert.deepEqual(choose(gmail, { linked: [4] }), { kind: "create" });
});

test("3. no account has the email: a new human, only when sign up is open", () => {
  assert.deepEqual(choose(gmail), { kind: "create" });
  assert.deepEqual(choose(github), { kind: "create" });
  assert.throws(() => choose(gmail, { signUpOpen: false }), new SignUpClosed());
});

test("3. an account that is not confirmed does not hold its email: the new human takes its place", () => {
  assert.deepEqual(choose(other, { emailOwner: { user: pending, hasLogin: false } }), { kind: "replace", userId: 2 });
  assert.deepEqual(choose(github, { emailOwner: { user: pending, hasLogin: false } }), { kind: "replace", userId: 2 });
  assert.throws(() => choose(gmail, { emailOwner: { user: pending, hasLogin: false }, signUpOpen: false }), new SignUpClosed());
});

test("3. with no verified email, a sign-in that is not known is refused", () => {
  assert.throws(() => choose({ ...gmail, email: null, authority: false }), new SignInRefused(noEmail("google")));
  assert.throws(() => choose({ ...github, email: null }), new SignInRefused(noEmail("github")));
  assert.equal(noEmail("google"), "ACE needs a verified email on your Google account.");
});

test("4. Google, the authority for the email, joins the confirmed account that has it", () => {
  assert.deepEqual(choose(gmail, { emailOwner: { user: confirmed, hasLogin: false } }), { kind: "add_login", userId: 1 });
  // A Google sign-in confirms the account too, so it holds its email.
  assert.deepEqual(choose(gmail, { emailOwner: { user: pending, hasLogin: true } }), { kind: "add_login", userId: 2 });
});

test("5. a provider that is not the authority never joins a confirmed account by email", () => {
  assert.throws(() => choose(other, { emailOwner: { user: confirmed, hasLogin: false } }), new SignInRefused(emailInUse("google"), 1));
  assert.throws(() => choose(github, { emailOwner: { user: confirmed, hasLogin: false } }), new SignInRefused(emailInUse("github"), 1));
  assert.equal(emailInUse("google"), "An ACE account already uses this email. Sign in to it the way you did before.");
  assert.match(emailInUse("github"), /Then use "Link my GitHub" in the account menu, and GitHub signs you in next time\.$/);
});

test("a human signs in with at most one account of each provider", () => {
  assert.doesNotThrow(() => checkNoOtherLogin([], "google", 1));
  assert.doesNotThrow(() => checkNoOtherLogin(["github"], "google", 1));
  assert.throws(() => checkNoOtherLogin(["google"], "google", 1), new SignInRefused(otherLogin("google"), 1));
  assert.equal(otherLogin("google"), "This ACE account signs in with another Google account.");
});

test("a new human takes the provider's name, else GitHub's login, else the start of the email", () => {
  assert.equal(signUpName(gmail), "Ana");
  assert.equal(signUpName({ ...github, name: "  " }), "ana-gh");
  assert.equal(signUpName({ ...gmail, name: null }), "ana");
});
