import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryLog } from "../../log/domain/memory-log.js";
import { countingSecrets, memoryIdentityStore } from "../adapters/memory-identity-store.js";
import { type GitHubPerson, GitHubRefused, GitHubUnreachable } from "../domain/github.js";
import { GoogleRefused, GoogleUnreachable } from "../domain/google.js";
import { type ProviderAccount, SignInRefused, emailInUse, otherLogin } from "../domain/sign-in.js";
import { SignUpClosed } from "../domain/sign-up.js";
import { identity } from "./identity.js";
import type { GitHubSignIn, GoogleIdTokens, Mailer } from "./ports.js";
import { providerSignIn } from "./sign-in.js";
import { signUp } from "./sign-up.js";

const WEB = "https://app.example.com";
const CLIENT = "client-1.apps.googleusercontent.com";
const NOW = new Date("2026-11-23T12:00:00Z");

/**
 * Sign-in with a provider on a store in memory. Google's port gives the claims of the ID token
 * named in `google.tokens`; any other token is not one Google signed. Secrets are counted:
 * secret-1, secret-2, ...; a hash shows what it was made from, so the nonce of the cookie secret
 * "c" is "hash(c)".
 */
function setup(open = true) {
  const memory = memoryIdentityStore();
  const secrets = countingSecrets();
  const log = memoryLog();
  const google = { tokens: new Map<string, Record<string, unknown>>(), down: false, asked: 0 };
  const tokens: GoogleIdTokens = {
    async claims(idToken) {
      google.asked++;
      if (google.down) throw new GoogleUnreachable();
      return google.tokens.get(idToken) ?? null;
    },
  };
  // GitHub's side: the person of each code, the humans who linked each GitHub account.
  const github = { people: new Map<string, GitHubPerson | "refused" | "unreachable">(), linked: new Map<number, number[]>() };
  const githubSide: GitHubSignIn = {
    authorizeUrl: (state) => `https://github.com/login/oauth/authorize?client_id=app&state=${state}`,
    person: async (code) => github.people.get(code) ?? "refused",
    linkedHumans: async (id) => github.linked.get(id) ?? [],
  };
  const now = () => NOW;
  const cases = providerSignIn(memory.store, secrets, now, open, { clientId: CLIENT, webUrl: WEB, tokens }, githubSide, log);
  const app = identity(memory.store, secrets, now, null, log);
  const mailer: Mailer = { sendPasswordLink: async () => {} };
  const accounts = signUp(memory.store, secrets, mailer, now, open, log);
  /** An ID token Google signed for this browser (its cookie secret), with these claims. */
  const token = (name: string, claims: Record<string, unknown>, cookieSecret = "c") => {
    google.tokens.set(name, {
      iss: "https://accounts.google.com",
      aud: CLIENT,
      exp: NOW.getTime() / 1000 + 3600,
      nonce: `hash(${cookieSecret})`,
      email_verified: true,
      ...claims,
    });
    return name;
  };
  const signIn = (credential: string, cookieSecret = "c", origin: string | undefined = WEB) =>
    cases.google!.signIn({ credential, cookieSecret, origin });
  return { memory, cases, app, accounts, log, google, token, signIn, github };
}

/** Ana's password account, made by the seed: user 1, in workspace 1. */
async function withAna(t: ReturnType<typeof setup>, email = "ana@gmail.com") {
  await t.app.seed({ workspace: "ACE", human: { name: "Ana", email }, agent: "Bot" });
}

test("the nonce: a browser with no secret gets a new one; one that has a secret keeps it", () => {
  const { cases } = setup();
  assert.deepEqual(cases.google!.nonce(""), { secret: "secret-1", nonce: "hash(secret-1)", fresh: true });
  assert.deepEqual(cases.google!.nonce("secret-1"), { secret: "secret-1", nonce: "hash(secret-1)", fresh: false });
});

test("with no Google client id there is no Google sign-in, with no GitHub App no GitHub sign-in", () => {
  const memory = memoryIdentityStore();
  const none = providerSignIn(memory.store, countingSecrets(), () => NOW, true, null, null, memoryLog());
  assert.equal(none.google, null);
  assert.equal(none.github, null);
});

test("a new Google person, with sign up open: a human with no password, the sign-in, their own workspace and a session", async () => {
  const t = setup();
  const session = await t.signIn(t.token("t1", { sub: "g-1", email: "Bea@Gmail.com", name: "Bea Lima" }));

  assert.deepEqual(t.memory.users, [
    { id: 1, name: "Bea Lima", kind: "human", email: "bea@gmail.com", passwordHash: null, ownerId: null, start: null },
  ]);
  assert.deepEqual(t.memory.logins, [{ provider: "google", providerUserId: "g-1", userId: 1, createdAt: NOW }]);
  assert.deepEqual(t.memory.workspaces, ["Bea Lima's workspace"]);
  assert.deepEqual(t.memory.members, [{ workspaceId: 1, userId: 1, role: "owner" }]);
  assert.equal((await t.app.me(session))?.user.id, 1);
  assert.deepEqual(
    t.log.lines.map(({ msg, userId, change, provider }) => ({ msg, userId, change, provider })),
    [
      { msg: "Sign-up", userId: 1, change: "create", provider: "google" },
      { msg: "Signed in", userId: 1, change: undefined, provider: "google" },
    ],
  );
});

test("a new Google person with sign up closed is refused, and nothing is saved", async () => {
  const t = setup(false);
  await assert.rejects(t.signIn(t.token("t1", { sub: "g-1", email: "bea@gmail.com" })), new SignUpClosed());
  assert.deepEqual([t.memory.users, t.memory.logins, t.memory.sessions], [[], [], []]);
  assert.deepEqual(t.log.lines.at(-1), {
    ts: new Date(0).toISOString(),
    level: "info",
    msg: "Sign-in refused",
    provider: "google",
    reason: "Sign up is closed on this server.",
  });
});

test("a returning Google person signs in by their Google id, whatever email the token has now, even with sign up closed", async () => {
  const t = setup(false);
  await withAna(t);
  t.memory.logins.push({ provider: "google", providerUserId: "g-1", userId: 1, createdAt: NOW });
  const session = await t.signIn(t.token("t1", { sub: "g-1", email: "new@example.com" }));
  assert.equal((await t.app.me(session))?.user.id, 1);
  assert.equal(t.memory.users.length, 2);
  assert.equal(t.memory.logins.length, 1);
});

test("a Gmail address joins the confirmed human who has it, and their password stays", async () => {
  const t = setup(false);
  await withAna(t, "Ana@Gmail.com");
  const password = t.memory.users[0]!.passwordHash;
  const session = await t.signIn(t.token("t1", { sub: "g-1", email: "ana@gmail.com", name: "Someone Else" }));
  assert.equal((await t.app.me(session))?.user.id, 1);
  assert.deepEqual(t.memory.logins, [{ provider: "google", providerUserId: "g-1", userId: 1, createdAt: NOW }]);
  assert.equal(t.memory.users[0]!.passwordHash, password);
  assert.equal(t.memory.users[0]!.name, "Ana");
  assert.deepEqual(t.memory.workspaces, ["ACE"]);
});

test("a Google Workspace address (hd) joins the confirmed human who has it", async () => {
  const t = setup();
  await withAna(t, "ana@example.com");
  await t.signIn(t.token("t1", { sub: "g-1", email: "ana@example.com", hd: "example.com" }));
  assert.deepEqual(t.memory.logins.map((l) => l.userId), [1]);
});

test("another address on a Google account never joins a confirmed human: refused, with that human on the line", async () => {
  const t = setup();
  await withAna(t, "ana@example.com");
  await assert.rejects(t.signIn(t.token("t1", { sub: "g-1", email: "ana@example.com" })), new SignInRefused(emailInUse("google"), 1));
  assert.deepEqual(t.memory.logins, []);
  assert.equal(t.memory.sessions.length, 0);
  assert.equal(t.log.lines.at(-1)!.userId, 1);
});

test("a Google sign-up takes the place of an account that is not confirmed, and its link goes", async () => {
  const t = setup();
  await t.accounts.signUp({ name: "Mallory", email: "bea@gmail.com" });
  assert.equal(t.memory.links.size, 1);
  await t.signIn(t.token("t1", { sub: "g-1", email: "bea@gmail.com", name: "Bea" }));
  assert.deepEqual(t.memory.users.map(({ id, name, passwordHash }) => ({ id, name, passwordHash })), [{ id: 1, name: "Bea", passwordHash: null }]);
  assert.equal(t.memory.links.size, 0);
  assert.deepEqual(t.memory.logins.map((l) => l.userId), [1]);
  assert.deepEqual(t.memory.workspaces, ["Bea's workspace"]);
});

test("a human with a Google sign-in is confirmed: a sign up for their email changes nothing, Add a person joins them", async () => {
  const t = setup();
  await withAna(t, "owner@example.com");
  await t.signIn(t.token("t1", { sub: "g-1", email: "bea@gmail.com", name: "Bea" }));
  await t.accounts.signUp({ name: "Mallory", email: "bea@gmail.com" });
  assert.equal(t.memory.users.find((u) => u.email === "bea@gmail.com")!.name, "Bea");
  const owner = (await t.app.callerIn((await t.app.login("owner@example.com", "secret-1"))!, 1)) as Exclude<
    Awaited<ReturnType<typeof t.app.callerIn>>,
    string
  >;
  const added = await t.app.addPerson(owner, { name: "Mallory", email: "bea@gmail.com", password: "a-first-password" });
  assert.equal(added.created, false);
  assert.equal(added.person.name, "Bea");
});

test("a human signs in with one Google account only: a second one for the same Gmail is refused", async () => {
  const t = setup();
  await withAna(t);
  t.memory.logins.push({ provider: "google", providerUserId: "g-old", userId: 1, createdAt: NOW });
  await assert.rejects(t.signIn(t.token("t1", { sub: "g-new", email: "ana@gmail.com" })), new SignInRefused(otherLogin("google"), 1));
  assert.equal(t.memory.logins.length, 1);
});

test("with no verified email, an unknown Google account is refused", async () => {
  const t = setup();
  await assert.rejects(t.signIn(t.token("t1", { sub: "g-1", email: "bea@gmail.com", email_verified: false })), /verified email on your Google account/);
});

test("a request from another origin is refused before Google is asked", async () => {
  const t = setup();
  const id = t.token("t1", { sub: "g-1", email: "bea@gmail.com" });
  await assert.rejects(t.signIn(id, "c", "https://other.example.com"), new GoogleRefused("origin"));
  await assert.rejects(t.cases.google!.signIn({ credential: id, cookieSecret: "c", origin: undefined }), new GoogleRefused("origin"));
  assert.equal(t.google.asked, 0);
});

test("with no cookie, or a token made for another browser, the sign-in has expired", async () => {
  const t = setup();
  const id = t.token("t1", { sub: "g-1", email: "bea@gmail.com" }, "c");
  await assert.rejects(t.signIn(id, ""), new GoogleRefused("expired"));
  await assert.rejects(t.signIn(id, "another-browser"), new GoogleRefused("expired"));
  assert.deepEqual(t.memory.users, []);
});

test("a token Google did not sign could not be checked; Google that does not answer is said so", async () => {
  const t = setup();
  await assert.rejects(t.signIn("forged"), new GoogleRefused("unchecked"));
  t.google.down = true;
  await assert.rejects(t.signIn("anything"), new GoogleUnreachable());
});

test("GitHub: the one human who linked the account signs in with it, and gets it as a sign-in", async () => {
  const t = setup(false);
  await withAna(t, "ana@example.com");
  const github: ProviderAccount = { provider: "github", id: "77", name: null, login: "ana-gh", email: null, authority: false };
  const session = await t.cases.signInWith(github, [1]);
  assert.equal((await t.app.me(session))?.user.id, 1);
  assert.deepEqual(t.memory.logins.map(({ provider, providerUserId, userId }) => ({ provider, providerUserId, userId })), [
    { provider: "github", providerUserId: "77", userId: 1 },
  ]);
});

// GitHub sign-in: the trip, and who signs in.

const bea: GitHubPerson = { id: 88, login: "bea-gh", name: null, emails: [{ email: "Bea@Example.com", primary: true, verified: true }] };

/** A trip started in this browser: the cookie's secret and the state GitHub sends back. */
function trip(t: ReturnType<typeof setup>) {
  const { secret, url } = t.cases.github!.start();
  return { secret, state: new URL(url).searchParams.get("state")! };
}

test("a trip to GitHub: a new secret for the cookie, and GitHub's address with the secret in a sign-in state", () => {
  const t = setup();
  const { secret, url } = t.cases.github!.start();
  assert.equal(secret, "secret-1");
  assert.equal(new URL(url).searchParams.get("state"), "sign-in.secret-1");
});

test("a new GitHub person, with sign up open: GitHub's login as the name, the verified primary email, their own workspace", async () => {
  const t = setup();
  t.github.people.set("code-1", bea);
  const { secret, state } = trip(t);
  const session = await t.cases.github!.signIn({ code: "code-1", state, cookieSecret: secret });
  assert.deepEqual(t.memory.users.map(({ id, name, email, passwordHash }) => ({ id, name, email, passwordHash })), [
    { id: 1, name: "bea-gh", email: "bea@example.com", passwordHash: null },
  ]);
  assert.deepEqual(t.memory.logins.map(({ provider, providerUserId, userId }) => ({ provider, providerUserId, userId })), [
    { provider: "github", providerUserId: "88", userId: 1 },
  ]);
  assert.deepEqual(t.memory.workspaces, ["bea-gh's workspace"]);
  assert.equal((await t.app.me(session))?.user.id, 1);
});

test("a trip from another browser, with no cookie or of step 22 has expired; a code GitHub refuses is said so", async () => {
  const t = setup();
  t.github.people.set("code-1", bea);
  const { secret, state } = trip(t);
  const expired = new GitHubRefused("expired");
  await assert.rejects(t.cases.github!.signIn({ code: "code-1", state, cookieSecret: "another-browser" }), expired);
  await assert.rejects(t.cases.github!.signIn({ code: "code-1", state, cookieSecret: "" }), expired);
  await assert.rejects(t.cases.github!.signIn({ code: "code-1", state: "4.signed-by-step-22", cookieSecret: secret }), expired);
  await assert.rejects(t.cases.github!.signIn({ code: "used-code", state, cookieSecret: secret }), new GitHubRefused("code"));
  t.github.people.set("code-2", "unreachable");
  await assert.rejects(t.cases.github!.signIn({ code: "code-2", state, cookieSecret: secret }), new GitHubUnreachable());
  assert.deepEqual(t.memory.users, []);
  assert.deepEqual(t.log.lines.filter((l) => l.msg === "Sign-in refused").map((l) => l.reason), [
    "This GitHub sign-in has expired. Try again.",
    "This GitHub sign-in has expired. Try again.",
    "This GitHub sign-in has expired. Try again.",
    "GitHub did not accept this sign-in. Try again.",
  ]);
});

test("GitHub never joins by email: a confirmed human with the email is refused, and told to link GitHub", async () => {
  const t = setup();
  await withAna(t, "bea@example.com");
  t.github.people.set("code-1", bea);
  const { secret, state } = trip(t);
  await assert.rejects(t.cases.github!.signIn({ code: "code-1", state, cookieSecret: secret }), new SignInRefused(emailInUse("github"), 1));
  assert.deepEqual(t.memory.logins, []);
});

test("GitHub joins the human who linked this account in step 22, whatever the email", async () => {
  const t = setup(false);
  await withAna(t, "ana@example.com");
  t.github.people.set("code-1", bea);
  t.github.linked.set(88, [1]);
  const { secret, state } = trip(t);
  const session = await t.cases.github!.signIn({ code: "code-1", state, cookieSecret: secret });
  assert.equal((await t.app.me(session))?.user.id, 1);
  assert.deepEqual(t.memory.logins.map((l) => [l.provider, l.providerUserId, l.userId]), [["github", "88", 1]]);
});

test("a GitHub account that two humans linked is refused", async () => {
  const t = setup();
  t.github.people.set("code-1", bea);
  t.github.linked.set(88, [1, 2]);
  const { secret, state } = trip(t);
  await assert.rejects(t.cases.github!.signIn({ code: "code-1", state, cookieSecret: secret }), /linked to more than one ACE account/);
});

test("with no verified primary email, a GitHub person who is not known is refused", async () => {
  const t = setup();
  t.github.people.set("code-1", { ...bea, emails: [] });
  const { secret, state } = trip(t);
  await assert.rejects(t.cases.github!.signIn({ code: "code-1", state, cookieSecret: secret }), new SignInRefused("ACE needs a verified email on your GitHub account."));
});
