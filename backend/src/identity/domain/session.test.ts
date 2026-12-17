import assert from "node:assert/strict";
import { test } from "node:test";
import { SESSION_COOKIE, secureCookie } from "./session.js";

test("the session cookie does not have the name legacy ACE uses", () => {
  assert.notEqual(SESSION_COOKIE, "ace_session");
});

test("the cookie is secure only when the server's own address is https", () => {
  assert.equal(secureCookie("https://ace.example.com"), true);
  assert.equal(secureCookie("http://localhost:3000"), false);
});
