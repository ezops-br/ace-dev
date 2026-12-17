import assert from "node:assert/strict";
import { test } from "node:test";
import { WRONG_CURRENT, changeSaves, checkCurrentPassword, samePassword, signsIn } from "./password.js";
import { InvalidUser } from "./user.js";

const withPassword = { passwordHash: "hash-1" };
const noPassword = { passwordHash: null };

test("a user signs in only with a password that matched; no user and no password never do", () => {
  assert.equal(signsIn(withPassword, true), true);
  assert.equal(signsIn(withPassword, false), false);
  assert.equal(signsIn(noPassword, true), false);
  assert.equal(signsIn(null, true), false);
});

test("the checked password is the same only while the saved one did not change", () => {
  assert.equal(samePassword("hash-1", withPassword), true);
  assert.equal(samePassword("hash-1", { passwordHash: "hash-2" }), false);
  assert.equal(samePassword("hash-1", noPassword), false);
  assert.equal(samePassword("hash-1", null), false);
});

test("a wrong current password is refused, in the person's words", () => {
  assert.doesNotThrow(() => checkCurrentPassword(true));
  assert.throws(() => checkCurrentPassword(false), new InvalidUser(WRONG_CURRENT));
  assert.equal(WRONG_CURRENT, "The current password is wrong.");
});

test("a change is saved while its session lives and its password is still saved", () => {
  assert.equal(changeSaves("hash-1", withPassword, true), true);
});

test("a change whose session ended meanwhile (a reset) is not saved: the human is signed out", () => {
  assert.equal(changeSaves("hash-1", withPassword, false), false);
  assert.equal(changeSaves("hash-1", { passwordHash: "hash-2" }, false), false);
  assert.equal(changeSaves("hash-1", null, true), false);
});

test("a change whose checked password was changed meanwhile by another session is refused", () => {
  assert.throws(() => changeSaves("hash-1", { passwordHash: "hash-2" }, true), new InvalidUser(WRONG_CURRENT));
});
