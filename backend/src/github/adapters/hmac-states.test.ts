import assert from "node:assert/strict";
import { test } from "node:test";
import type { State } from "../domain/state.js";
import { hmacStates } from "./hmac-states.js";

const state: State = { workspaceId: 12, userId: 7, purpose: "pick", expiresAt: 1_800_000_000_000, choices: [{ id: 181792944, account: "acme" }] };
const states = hmacStates("client-secret");

test("a signed state reads back as it was, and starts with the workspace and a dot", () => {
  const text = states.sign(state);
  assert.match(text, /^12\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(states.read(text), state);
});

test("one changed sign anywhere makes the state unreadable", () => {
  const text = states.sign(state);
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ".") continue;
    const other = text[i] === "A" ? "B" : "A";
    assert.equal(states.read(`${text.slice(0, i)}${other}${text.slice(i + 1)}`), null, `sign ${i} changed`);
  }
});

test("a state of another workspace, or signed with another secret, does not read", () => {
  const [, claims, signature] = states.sign(state).split(".");
  assert.equal(states.read(`13.${claims}.${signature}`), null);
  assert.equal(states.read(hmacStates("another-secret").sign(state)), null);
});

test("text that is not a state does not read", () => {
  for (const text of ["", "12", "12.a", "x.a.b", "12.a.b.c", `${states.sign(state)}.extra`]) assert.equal(states.read(text), null, text);
});
