import assert from "node:assert/strict";
import { test } from "node:test";
import { GoogleRefused, checkOrigin, googleAccount, keysKeptUntil, mayReadKeysAgain } from "./google.js";

const now = new Date("2026-11-23T12:00:00Z");
const seconds = now.getTime() / 1000;
const expected = { clientId: "client-1.apps.googleusercontent.com", nonce: "nonce-1", now };
const claims = {
  iss: "https://accounts.google.com",
  aud: "client-1.apps.googleusercontent.com",
  sub: "1234567890",
  exp: seconds + 3600,
  nonce: "nonce-1",
  email: "Ana@Gmail.com",
  email_verified: true,
  name: "Ana Silva",
};
const refused = (reason: "origin" | "expired" | "unchecked") => new GoogleRefused(reason);

test("the request must come from the ACE web, exactly", () => {
  assert.doesNotThrow(() => checkOrigin("https://app.example.com", "https://app.example.com"));
  assert.throws(() => checkOrigin(undefined, "https://app.example.com"), refused("origin"));
  assert.throws(() => checkOrigin("https://other.example.com", "https://app.example.com"), refused("origin"));
  assert.throws(() => checkOrigin("https://app.example.com:8443", "https://app.example.com"), refused("origin"));
  assert.equal(refused("origin").message, "Google sign-in works only from the ACE web.");
});

test("a token that passes gives the Google id, the name and the verified email in its kept form", () => {
  assert.deepEqual(googleAccount(claims, expected), {
    provider: "google",
    id: "1234567890",
    name: "Ana Silva",
    login: null,
    email: "ana@gmail.com",
    authority: true,
  });
  assert.equal(googleAccount({ ...claims, iss: "accounts.google.com" }, expected).id, "1234567890");
});

test("another issuer, another audience or no sub: the token could not be checked", () => {
  for (const changed of [{ iss: "https://evil.example.com" }, { iss: undefined }, { aud: "other-client" }, { aud: [expected.clientId] }, { sub: "" }, { sub: 7 }]) {
    assert.throws(() => googleAccount({ ...claims, ...changed }, expected), refused("unchecked"), JSON.stringify(changed));
  }
  assert.equal(refused("unchecked").message, "Google's answer could not be checked.");
});

test("a token past its exp, or with the nonce of another browser, has expired", () => {
  assert.throws(() => googleAccount({ ...claims, exp: seconds }, expected), refused("expired"));
  assert.throws(() => googleAccount({ ...claims, exp: undefined }, expected), refused("expired"));
  assert.throws(() => googleAccount({ ...claims, nonce: "nonce-2" }, expected), refused("expired"));
  assert.throws(() => googleAccount({ ...claims, nonce: undefined }, expected), refused("expired"));
  assert.equal(refused("expired").message, "This Google sign-in has expired. Try again.");
});

test("an email counts only when Google says it is verified", () => {
  assert.equal(googleAccount({ ...claims, email_verified: false }, expected).email, null);
  assert.equal(googleAccount({ ...claims, email_verified: "true" }, expected).email, null);
  assert.equal(googleAccount({ ...claims, email_verified: false }, expected).authority, false);
});

test("Google is the authority for a Gmail address and for a Google Workspace one (hd), not for another", () => {
  assert.equal(googleAccount(claims, expected).authority, true);
  assert.equal(googleAccount({ ...claims, email: "ana@example.com", hd: "example.com" }, expected).authority, true);
  assert.equal(googleAccount({ ...claims, email: "ana@example.com" }, expected).authority, false);
  assert.equal(googleAccount({ ...claims, email: "ana@example.com", hd: "" }, expected).authority, false);
  assert.equal(googleAccount({ ...claims, email: "ana@gmail.com.example.com" }, expected).authority, false);
});

test("Google's keys are kept for the max-age of their answer, and not at all without one", () => {
  assert.deepEqual(keysKeptUntil("public, max-age=22978, must-revalidate, no-transform", now), new Date(now.getTime() + 22978 * 1000));
  assert.deepEqual(keysKeptUntil("no-cache", now), now);
  assert.deepEqual(keysKeptUntil(null, now), now);
  assert.deepEqual(keysKeptUntil("s-max-age=99", now), now);
});

test("a kid that is not in the keys reads them again at most once a minute", () => {
  assert.equal(mayReadKeysAgain(null, now), true);
  assert.equal(mayReadKeysAgain(new Date(now.getTime() - 59_000), now), false);
  assert.equal(mayReadKeysAgain(new Date(now.getTime() - 60_000), now), true);
});
