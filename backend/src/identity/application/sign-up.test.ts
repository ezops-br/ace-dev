import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryLog } from "../../log/domain/memory-log.js";
import { countingSecrets, memoryIdentityStore } from "../adapters/memory-identity-store.js";
import { LinkRefused, MailNotSent } from "../domain/email-link.js";
import { SESSION_DAYS } from "../domain/session.js";
import { SignUpClosed } from "../domain/sign-up.js";
import { InvalidUser } from "../domain/user.js";
import { identity } from "./identity.js";
import type { Mailer } from "./ports.js";
import { signUp } from "./sign-up.js";

const MINUTE = 60 * 1000;

/**
 * Sign up on a store in memory, with a clock the test moves and a mailer that keeps what it sent.
 * `failNext` makes the next send fail. Secrets are counted: secret-1, secret-2, ...
 */
function setup(open = true) {
  const memory = memoryIdentityStore();
  const clock = { now: new Date("2026-01-01T10:00:00Z") };
  const sent: { to: string; secret: string }[] = [];
  const mail = { failNext: false, during: null as null | (() => Promise<void>) };
  const mailer: Mailer = {
    async sendPasswordLink(to, secret) {
      if (mail.during) {
        const during = mail.during;
        mail.during = null;
        await during();
      }
      if (mail.failNext) {
        mail.failNext = false;
        throw new Error("SES is down");
      }
      sent.push({ to, secret });
    },
  };
  const secrets = countingSecrets();
  const now = () => clock.now;
  const log = memoryLog();
  const cases = signUp(memory.store, secrets, mailer, now, open, log);
  const app = identity(memory.store, secrets, now, null, log);
  const later = (ms: number) => (clock.now = new Date(clock.now.getTime() + ms));
  return { memory, clock, sent, mail, cases, app, later, log };
}

test("closed sign up is refused: nothing is saved and nothing is sent", async () => {
  const { memory, sent, cases } = setup(false);
  assert.equal(cases.open, false);
  await assert.rejects(cases.signUp({ name: "Ana", email: "ana@example.com" }), SignUpClosed);
  assert.deepEqual([memory.users, sent], [[], []]);
});

test("a sign up saves a human with no password and no workspace, and sends a link kept only as its hash", async () => {
  const { memory, clock, sent, cases } = setup();
  await cases.signUp({ name: "Ana", email: " Ana@Example.com " });

  assert.deepEqual(memory.users, [
    { id: 1, name: "Ana", kind: "human", email: "ana@example.com", passwordHash: null, ownerId: null, start: null },
  ]);
  assert.deepEqual(memory.members, []);
  assert.deepEqual(sent, [{ to: "ana@example.com", secret: "secret-1" }]);
  assert.deepEqual(memory.links.get(1), {
    secretHash: "hash(secret-1)",
    createdAt: clock.now,
    expiresAt: new Date(clock.now.getTime() + 60 * MINUTE),
    usedAt: null,
  });
});

test("a sign up needs a name and a valid email; a bad one saves and sends nothing", async () => {
  const { memory, sent, cases } = setup();
  await assert.rejects(cases.signUp({ name: " ", email: "ana@example.com" }), /Name must not be empty/);
  await assert.rejects(cases.signUp({ name: "Ana", email: "ana@example" }), new InvalidUser("Give a valid email, like ana@example.com."));
  assert.deepEqual([memory.users, sent], [[], []]);
});

test("within a minute of the last link, a sign up changes nothing: no new name, no new link, the first link stays good", async () => {
  const { memory, sent, cases, later } = setup();
  await cases.signUp({ name: "Ana", email: "ana@example.com" });
  later(MINUTE - 1);
  await cases.signUp({ name: "Mallory", email: "ana@example.com" });

  assert.equal(memory.users[0]!.name, "Ana");
  assert.equal(memory.links.get(1)!.secretHash, "hash(secret-1)");
  assert.equal(sent.length, 1);
  assert.notEqual(await cases.usePasswordLink("secret-1", "first-password"), null);
});

test("after a minute, a sign up for an account that is not confirmed gives it the new name and a new link; the old link stops", async () => {
  const { memory, sent, cases, later } = setup();
  await cases.signUp({ name: "Ana", email: "ana@example.com" });
  later(MINUTE);
  await cases.signUp({ name: "Ana Silva", email: "ANA@example.com" });

  assert.equal(memory.users.length, 1);
  assert.equal(memory.users[0]!.name, "Ana Silva");
  assert.deepEqual(sent.map((one) => one.secret), ["secret-1", "secret-2"]);
  await assert.rejects(cases.usePasswordLink("secret-1", "first-password"), new LinkRefused("invalid"));
});

test("a sign up for a confirmed account changes nothing about it, and sends the same link, which resets its password", async () => {
  const { memory, sent, cases, app } = setup();
  await app.seed({ workspace: "ACE", human: { name: "Ana", email: "ana@example.com" }, agent: "Bot" });
  const before = structuredClone(memory.users[0]);
  await cases.signUp({ name: "Mallory", email: "ana@example.com" });

  assert.deepEqual(memory.users[0], before);
  assert.deepEqual(sent, [{ to: "ana@example.com", secret: "secret-2" }]);
});

test("a link request sends a link to an account, confirmed or not, and nothing for an email with no account", async () => {
  const { sent, cases, app } = setup();
  await app.seed({ workspace: "ACE", human: { name: "Ana", email: "ana@example.com" }, agent: "Bot" });
  await cases.signUp({ name: "Bob", email: "bob@example.com" }); // secret-2

  await cases.sendPasswordLink("nobody@example.com");
  await cases.sendPasswordLink(" ANA@example.com");
  assert.deepEqual(sent, [
    { to: "bob@example.com", secret: "secret-2" },
    { to: "ana@example.com", secret: "secret-3" },
  ]);
  await assert.rejects(cases.sendPasswordLink("ana"), InvalidUser);
});

test("a link request within a minute of the last link sends nothing", async () => {
  const { sent, cases, later } = setup();
  await cases.signUp({ name: "Ana", email: "ana@example.com" });
  later(MINUTE - 1);
  await cases.sendPasswordLink("ana@example.com");
  later(1);
  await cases.sendPasswordLink("ana@example.com");
  assert.deepEqual(sent.map((one) => one.secret), ["secret-1", "secret-2"]);
});

test("a send that fails removes its link and its minute: the next request, at once, sends again", async () => {
  const { memory, sent, mail, cases } = setup();
  mail.failNext = true;
  await assert.rejects(cases.signUp({ name: "Ana", email: "ana@example.com" }), new MailNotSent());
  assert.equal(memory.links.has(1), false);
  assert.equal(memory.users.length, 1);

  await cases.sendPasswordLink("ana@example.com");
  assert.deepEqual(sent, [{ to: "ana@example.com", secret: "secret-2" }]);
  await assert.rejects(cases.usePasswordLink("secret-1", "first-password"), new LinkRefused("invalid"));
});

test("a send that fails never removes a newer link", async () => {
  const { memory, sent, mail, cases, later } = setup();
  await cases.signUp({ name: "Ana", email: "ana@example.com" }); // secret-1, sent
  later(MINUTE);
  // While the email of secret-2 goes out, a minute passes and secret-3 is made and sent; then secret-2's send fails.
  mail.during = async () => {
    later(MINUTE);
    await cases.sendPasswordLink("ana@example.com");
    mail.failNext = true;
  };
  await assert.rejects(cases.sendPasswordLink("ana@example.com"), MailNotSent);

  assert.equal(memory.links.get(1)!.secretHash, "hash(secret-3)");
  assert.deepEqual(sent.map((one) => one.secret), ["secret-1", "secret-3"]);
});

test("using a link sets the password, ends every session, starts one, and gives a human in no workspace their own", async () => {
  const { memory, clock, cases, app } = setup();
  await cases.signUp({ name: "Ana Silva", email: "ana@example.com" }); // secret-1
  const session = await cases.usePasswordLink("secret-1", "first-password"); // the session is secret-2

  assert.equal(session, "secret-2");
  assert.equal(memory.users[0]!.passwordHash, "slow(first-password)");
  assert.deepEqual(memory.links.get(1)!.usedAt, clock.now);
  assert.deepEqual(memory.sessions, [
    { secretHash: "hash(secret-2)", userId: 1, expiresAt: new Date(clock.now.getTime() + SESSION_DAYS * 24 * 60 * MINUTE) },
  ]);
  assert.deepEqual(memory.workspaces, ["Ana Silva's workspace"]);
  assert.deepEqual(memory.members, [{ workspaceId: 1, userId: 1, role: "owner" }]);
  assert.deepEqual((await app.me(session))?.workspaces, [{ id: 1, name: "Ana Silva's workspace", slug: "ana-silva-s-workspace", role: "owner" }]);
  assert.notEqual(await app.login("ana@example.com", "first-password"), null);
});

test("before the link is used, the account has no password, and login answers as for a wrong one", async () => {
  const { cases, app } = setup();
  await cases.signUp({ name: "Ana", email: "ana@example.com" });
  assert.equal(await app.login("ana@example.com", ""), null);
  assert.equal(await app.login("ana@example.com", "any-password"), null);
});

test("a reset ends every session of a confirmed human, keeps their workspaces, and makes none", async () => {
  const { memory, cases, app } = setup();
  const seeded = (await app.seed({ workspace: "ACE", human: { name: "Ana", email: "ana@example.com" }, agent: "Bot" }))!;
  const one = (await app.login("ana@example.com", seeded.password))!;
  const two = (await app.login("ana@example.com", seeded.password))!;
  await cases.sendPasswordLink("ana@example.com"); // secret-4
  const fresh = await cases.usePasswordLink("secret-4", "new-password");

  assert.equal(await app.me(one), null);
  assert.equal(await app.me(two), null);
  assert.deepEqual((await app.me(fresh))?.workspaces, [{ id: 1, name: "ACE", slug: "ace", role: "owner" }]);
  assert.deepEqual(memory.workspaces, ["ACE"]);
  assert.equal(await app.login("ana@example.com", seeded.password), null);
  assert.notEqual(await app.login("ana@example.com", "new-password"), null);
});

test("a short password uses nothing: the link still works after", async () => {
  const { memory, cases } = setup();
  await cases.signUp({ name: "Ana", email: "ana@example.com" });
  await assert.rejects(cases.usePasswordLink("secret-1", "1234567"), /at least 8 characters/);
  assert.equal(memory.links.get(1)!.usedAt, null);
  assert.equal(memory.users[0]!.passwordHash, null);
  assert.notEqual(await cases.usePasswordLink("secret-1", "12345678"), null);
});

test("a link works once: a second use is refused as used, and changes nothing", async () => {
  const { memory, cases } = setup();
  await cases.signUp({ name: "Ana", email: "ana@example.com" });
  const session = await cases.usePasswordLink("secret-1", "first-password");
  await assert.rejects(cases.usePasswordLink("secret-1", "other-password"), new LinkRefused("used"));
  assert.equal(memory.users[0]!.passwordHash, "slow(first-password)");
  assert.deepEqual(memory.sessions.map((s) => s.secretHash), [`hash(${session})`]);
  assert.equal(memory.workspaces.length, 1);
});

test("an unknown link and an expired one are refused, each with its reason, and change nothing", async () => {
  const { memory, cases, later } = setup();
  await cases.signUp({ name: "Ana", email: "ana@example.com" });
  await assert.rejects(cases.usePasswordLink("secret-9", "first-password"), new LinkRefused("invalid"));
  later(60 * MINUTE);
  await assert.rejects(cases.usePasswordLink("secret-1", "first-password"), new LinkRefused("expired"));
  assert.equal(memory.users[0]!.passwordHash, null);
  assert.deepEqual([memory.sessions, memory.workspaces], [[], []]);
});

test("an email saved before step 23 keeps its spelling: it is found in any case, and its link goes to it as saved", async () => {
  const { memory, sent, cases, app, later } = setup();
  await app.seed({ workspace: "ACE", human: { name: "Ana", email: "ana@example.com" }, agent: "Bot" });
  memory.users[0]!.email = "Ana@Example.com"; // as an older server saved it

  await cases.sendPasswordLink("ana@example.com");
  later(MINUTE);
  await cases.signUp({ name: "Mallory", email: " ANA@example.com" });
  assert.deepEqual(sent.map((one) => one.to), ["Ana@Example.com", "Ana@Example.com"]);
  assert.deepEqual([memory.users.length, memory.users[0]!.name, memory.users[0]!.email], [2, "Ana", "Ana@Example.com"]);
  await cases.usePasswordLink("secret-3", "new-password");
  assert.notEqual(await app.login("ana@EXAMPLE.com", "new-password"), null);
});

test("each sign up writes one line with what it changed, and a link used writes a sign in, never an email or a secret", async () => {
  const { cases, later, log } = setup();
  await cases.signUp({ name: "Ana", email: "ana@example.com" }); // secret-1
  await cases.signUp({ name: "Ana", email: "ana@example.com" }); // too soon
  later(MINUTE);
  await cases.signUp({ name: "Ana Silva", email: "ana@example.com" }); // secret-2
  await cases.usePasswordLink("secret-2", "first-password"); // the session is secret-3
  later(MINUTE);
  await cases.signUp({ name: "Mallory", email: "ana@example.com" }); // secret-4

  assert.deepEqual(
    log.lines.map(({ msg, userId, change }) => ({ msg, userId, change })),
    [
      { msg: "Sign-up", userId: 1, change: "create" },
      { msg: "Sign-up", userId: 1, change: "too_soon" },
      { msg: "Sign-up", userId: 1, change: "rename" },
      { msg: "Signed in with a password link", userId: 1, change: undefined },
      { msg: "Sign-up", userId: 1, change: "keep" },
    ],
  );
  for (const text of log.texts) {
    for (const kept of ["secret-", "first-password", "@example.com", "Mallory", "Ana"]) assert.ok(!text.includes(kept), text);
  }
});
