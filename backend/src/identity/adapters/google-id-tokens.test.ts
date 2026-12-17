import assert from "node:assert/strict";
import { type KeyObject, generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { GoogleUnreachable } from "../domain/google.js";
import { type GoogleKeys, googleIdTokens } from "./google-id-tokens.js";

// Google's keys and tokens made here with keys of the test's own: no network.

const pair = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const first = pair();
const second = pair();
const jwk = (publicKey: KeyObject, kid: string) => ({ ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" });
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A token signed with `privateKey`, as Google makes one. */
function token(privateKey: KeyObject, header: Record<string, unknown>, claims: Record<string, unknown> = { sub: "g-1" }) {
  const signed = `${b64({ typ: "JWT", ...header })}.${b64(claims)}`;
  return `${signed}.${sign("sha256", Buffer.from(signed), privateKey).toString("base64url")}`;
}

/** Google's keys as the test sets them, with a clock it moves; `reads` counts the reads. */
function setup(answer: GoogleKeys) {
  const state = { answer, reads: 0, down: false, now: new Date("2026-11-23T12:00:00Z") };
  const read = async () => {
    state.reads++;
    if (state.down) throw new GoogleUnreachable();
    return state.answer;
  };
  const later = (seconds: number) => (state.now = new Date(state.now.getTime() + seconds * 1000));
  return { state, later, tokens: googleIdTokens(read, () => state.now) };
}

const kept = (seconds: number) => `public, max-age=${seconds}, must-revalidate, no-transform`;

test("a token signed by the Google key its kid names gives its claims", async () => {
  const { tokens } = setup({ keys: [jwk(first.publicKey, "k1")], cacheControl: kept(3600) });
  assert.deepEqual(await tokens.claims(token(first.privateKey, { alg: "RS256", kid: "k1" }, { sub: "g-1", aud: "c" })), { sub: "g-1", aud: "c" });
});

test("a token signed by another key, changed after signing, or with another algorithm is not Google's", async () => {
  const { tokens } = setup({ keys: [jwk(first.publicKey, "k1")], cacheControl: kept(3600) });
  assert.equal(await tokens.claims(token(second.privateKey, { alg: "RS256", kid: "k1" })), null);
  const [head, , signature] = token(first.privateKey, { alg: "RS256", kid: "k1" }, { sub: "g-1" }).split(".");
  assert.equal(await tokens.claims(`${head}.${b64({ sub: "g-2" })}.${signature}`), null);
  assert.equal(await tokens.claims(token(first.privateKey, { alg: "none", kid: "k1" })), null);
  assert.equal(await tokens.claims(token(first.privateKey, { alg: "HS256", kid: "k1" })), null);
  assert.equal(await tokens.claims(token(first.privateKey, { alg: "RS256" })), null);
});

test("a text that is not three parts of JSON is not a token", async () => {
  const { tokens, state } = setup({ keys: [jwk(first.publicKey, "k1")], cacheControl: kept(3600) });
  for (const text of ["", "a.b", "a.b.c.d", "not.json.at-all", `${b64([1])}.${b64({})}.x`]) {
    assert.equal(await tokens.claims(text), null, text);
  }
  assert.equal(state.reads, 0);
});

test("the keys are read once and kept for the max-age of their answer", async () => {
  const { tokens, state, later } = setup({ keys: [jwk(first.publicKey, "k1")], cacheControl: kept(600) });
  const id = token(first.privateKey, { alg: "RS256", kid: "k1" });
  await tokens.claims(id);
  later(599);
  await tokens.claims(id);
  assert.equal(state.reads, 1);
  later(1);
  await tokens.claims(id);
  assert.equal(state.reads, 2);
});

test("a kid that is not in the keys reads them again, at most once a minute: a new Google key works at once", async () => {
  const { tokens, state, later } = setup({ keys: [jwk(first.publicKey, "k1")], cacheControl: kept(22978) });
  await tokens.claims(token(first.privateKey, { alg: "RS256", kid: "k1" }));
  later(60);
  state.answer = { keys: [jwk(first.publicKey, "k1"), jwk(second.publicKey, "k2")], cacheControl: kept(22978) };
  assert.deepEqual(await tokens.claims(token(second.privateKey, { alg: "RS256", kid: "k2" })), { sub: "g-1" });
  assert.equal(state.reads, 2);
  // A made-up kid within the minute does not read again.
  assert.equal(await tokens.claims(token(second.privateKey, { alg: "RS256", kid: "made-up" })), null);
  later(59);
  assert.equal(await tokens.claims(token(second.privateKey, { alg: "RS256", kid: "made-up" })), null);
  assert.equal(state.reads, 2);
});

test("keys that can not be read are said so, and the next sign-in reads them again", async () => {
  const { tokens, state } = setup({ keys: [jwk(first.publicKey, "k1")], cacheControl: kept(3600) });
  state.down = true;
  const id = token(first.privateKey, { alg: "RS256", kid: "k1" });
  await assert.rejects(tokens.claims(id), GoogleUnreachable);
  state.down = false;
  assert.deepEqual(await tokens.claims(id), { sub: "g-1" });
});
