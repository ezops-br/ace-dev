import assert from "node:assert/strict";
import { test } from "node:test";
import { LINK_GAP_SECONDS, LINK_MINUTES, LinkRefused, checkLink, mayIssue, newLink } from "./email-link.js";

const now = new Date("2026-01-01T10:00:00Z");
const later = (ms: number) => new Date(now.getTime() + ms);

test("a link works for 60 minutes and is not used yet", () => {
  assert.equal(LINK_MINUTES, 60);
  assert.deepEqual(newLink("hash", now), {
    secretHash: "hash",
    createdAt: now,
    expiresAt: later(60 * 60 * 1000),
    usedAt: null,
  });
});

test("a link works until its last millisecond, and not at its expiry", () => {
  const link = newLink("hash", now);
  assert.equal(checkLink(link, later(60 * 60 * 1000 - 1)), link);
  assert.throws(() => checkLink(link, later(60 * 60 * 1000)), new LinkRefused("expired"));
});

test("a used link and a link that is no more are refused, each with its own reason", () => {
  assert.throws(() => checkLink({ ...newLink("hash", now), usedAt: now }, now), new LinkRefused("used"));
  assert.throws(() => checkLink(null, now), new LinkRefused("invalid"));
  // A used link stays used after it expired: the person set their password with it.
  assert.throws(() => checkLink({ ...newLink("hash", now), usedAt: now }, later(2 * 60 * 60 * 1000)), new LinkRefused("used"));
});

test("the refusals say what happened, in the person's words", () => {
  assert.equal(new LinkRefused("invalid").message, "This link does not work.");
  assert.equal(new LinkRefused("used").message, "This link was already used.");
  assert.equal(new LinkRefused("expired").message, "This link has expired.");
});

test("a human gets a new link when they have none, or their last one is a minute old", () => {
  assert.equal(LINK_GAP_SECONDS, 60);
  const last = newLink("hash", now);
  assert.equal(mayIssue(null, now), true);
  assert.equal(mayIssue(last, later(60 * 1000 - 1)), false);
  assert.equal(mayIssue(last, later(60 * 1000)), true);
  // Used or not, the last link counts: a sign up right after a reset changes nothing.
  assert.equal(mayIssue({ ...last, usedAt: now }, later(1000)), false);
});
