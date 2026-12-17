import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { ALERT } from "../../log/domain/line.js";
import { memoryLog } from "../../log/domain/memory-log.js";
import { loggedRequests } from "../../log/entrypoints/http.js";
import { countingSecrets, memoryIdentityStore } from "../adapters/memory-identity-store.js";
import { identity } from "../application/identity.js";
import type { GitHubSignIn, GoogleIdTokens, Vault } from "../application/ports.js";
import { providerSignIn } from "../application/sign-in.js";
import { signUp } from "../application/sign-up.js";
import { SIGN_IN_COOKIE } from "../domain/github.js";
import { BAD_SERVER_TOKEN } from "../domain/mcp-server.js";
import { GOOGLE_COOKIE } from "../domain/google.js";
import { SESSION_COOKIE } from "../domain/session.js";
import { type Route, apiHandler, googleCookie, googleSecret, isJson, sessionCookie, sessionSecret } from "./http.js";

test("a public route takes JSON only: what a form on another site sends is not JSON", () => {
  assert.equal(isJson("application/json"), true);
  assert.equal(isJson("application/json; charset=utf-8"), true);
  assert.equal(isJson("Application/JSON"), true);
  for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "application/jsonp", ""]) {
    assert.equal(isJson(type), false, type);
  }
  assert.equal(isJson(undefined), false);
});

test("the cookie is host-only, HttpOnly and SameSite=Lax, and Secure only when asked", () => {
  assert.equal(sessionCookie("s", 60, false), `${SESSION_COOKIE}=s; HttpOnly; SameSite=Lax; Path=/api; Max-Age=60`);
  assert.equal(
    sessionCookie("s", 60, true),
    `${SESSION_COOKIE}=s; HttpOnly; SameSite=Lax; Path=/api; Max-Age=60; Secure`,
  );
  assert.doesNotMatch(sessionCookie("s", 60, true), /Domain/i);
});

test("the secret is read from our cookie, wherever it stands among foreign ones", () => {
  assert.equal(sessionSecret(`${SESSION_COOKIE}=ours`), "ours");
  assert.equal(sessionSecret(`ace_session=legacy; ${SESSION_COOKIE}=ours`), "ours");
  assert.equal(sessionSecret(`${SESSION_COOKIE}=ours; ace_session=legacy`), "ours");
});

test("the Google cookie goes only to the sign-in routes, lives an hour, and is read apart from the session", () => {
  assert.equal(googleCookie("g", 3600, false), `${GOOGLE_COOKIE}=g; HttpOnly; SameSite=Lax; Path=/api/sign-in; Max-Age=3600`);
  assert.equal(googleCookie("g", 3600, true), `${GOOGLE_COOKIE}=g; HttpOnly; SameSite=Lax; Path=/api/sign-in; Max-Age=3600; Secure`);
  assert.equal(googleSecret(`${SESSION_COOKIE}=s; ${GOOGLE_COOKIE}=g`), "g");
  assert.equal(sessionSecret(`${GOOGLE_COOKIE}=g`), "");
  assert.equal(googleSecret(`${SESSION_COOKIE}=s`), "");
});

test("a foreign cookie alone gives no secret", () => {
  assert.equal(sessionSecret("ace_session=legacy"), "");
  assert.equal(sessionSecret(`x${SESSION_COOKIE}=other`), "");
  assert.equal(sessionSecret(undefined), "");
});

// The log of /api: what reaches a line, and what never does.

/**
 * /api over HTTP on a store in memory, with the server's request wrapper and a log the test reads.
 * With `google`, Google sign-in is on with these ID tokens, for the web at WEB, and sign up is open.
 * With `github`, GitHub sign-in is on with this side of GitHub. With `vault`, secrets can be saved.
 * With `localEdition`, the server is the local edition.
 */
async function apiServer(google?: GoogleIdTokens, github?: GitHubSignIn, vault: Vault | null = null, localEdition = false) {
  const memory = memoryIdentityStore();
  const log = memoryLog();
  const now = () => new Date("2026-01-01T00:00:00Z");
  const app = identity(memory.store, countingSecrets(), now, vault, log);
  // secret-1 is Ana's password. The seed makes no token.
  const seeded = (await app.seed({ workspace: "ACE", human: { name: "Ana", email: "ana@example.com" }, agent: "Bot" }))!;
  const daemonRoutes: Route[] = [
    {
      method: "POST",
      path: "/daemon/runs/take",
      handler: async () => ({ status: 200, body: { run: null }, quiet: true }),
    },
    { method: "POST", path: "/daemon/runs/:id/fail", handler: async () => ({ status: 200, body: {} }) },
  ];
  const mailer = { sendPasswordLink: async () => {} };
  const open = google !== undefined || github !== undefined;
  const googleSide = google ? { clientId: CLIENT, webUrl: WEB, tokens: google } : null;
  const signIns = providerSignIn(memory.store, countingSecrets(), now, open, googleSide, github ?? null, log);
  // The agents whose way to start changed, as kanban is told.
  const startChanged: number[][] = [];
  const handler = apiHandler(app, signUp(memory.store, countingSecrets(), mailer, now, false, log), signIns, "http://localhost:3000", [], daemonRoutes, async () => {}, async (_caller, ids) => { startChanged.push(ids); }, log, localEdition);
  const server = createServer(loggedRequests(log, handler));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
  return { url, log, seeded, settled, app, startChanged, close: () => new Promise((resolve) => server.close(resolve)) };
}

// Long made-up values: none of them may reach a line.
const SENT = {
  password: "made-up-wrong-password-that-is-long-enough-to-be-found-anywhere",
  cookie: "made-up-session-value-that-is-long-enough-to-be-found-anywhere",
  bearer: "made-up-bearer-token-that-is-long-enough-to-be-found-anywhere",
  query: "made-up-query-value-that-is-long-enough-to-be-found-anywhere",
  header: "made-up-header-value-that-is-long-enough-to-be-found-anywhere",
};

test("a secret sent in a request never reaches the log: not a password, a cookie, a token, a query string, an email or an answer", async (t) => {
  const s = await apiServer();
  t.after(s.close);
  const json = { "content-type": "application/json" };
  const cookie = `${SESSION_COOKIE}=${SENT.cookie}; other=${SENT.cookie}`;

  // A refused sign-in, with every kind of secret around it.
  await fetch(`${s.url}/api/login?token=${SENT.query}`, {
    method: "POST",
    headers: { ...json, cookie, authorization: `Bearer ${SENT.bearer}`, "x-api-key": SENT.header },
    body: JSON.stringify({ email: "ana@example.com", password: SENT.password }),
  });
  // A sign in: its answer sets the session cookie.
  const signedIn = await fetch(`${s.url}/api/login`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ email: "ana@example.com", password: s.seeded.password }),
  });
  const session = signedIn.headers.get("set-cookie")!.split(";")[0]!;
  // A workspace write whose answer holds a new computer token.
  const made = await fetch(`${s.url}/api/workspaces/1/computers?secret=${SENT.query}`, {
    method: "POST",
    headers: { ...json, cookie: session },
    body: JSON.stringify({ name: "Laptop" }),
  });
  const computerToken = ((await made.json()) as { token: string }).token;
  // The daemon with that token, and with a token that is not valid.
  await fetch(`${s.url}/api/daemon/runs/take`, { method: "POST", headers: { authorization: `Bearer ${computerToken}` } });
  await fetch(`${s.url}/api/daemon/runs/take?token=${SENT.query}`, { method: "POST", headers: { authorization: `Bearer ${SENT.bearer}` } });
  // A body that is not JSON, holding a password.
  await fetch(`${s.url}/api/login`, { method: "POST", headers: json, body: `{"password":"${SENT.password}"` });
  // Sign out.
  await fetch(`${s.url}/api/logout`, { method: "POST", headers: { cookie: session } });
  await s.settled();

  const never = [...Object.values(SENT), s.seeded.password, session.split("=")[1]!, computerToken, "@example.com", "secret-"];
  for (const text of s.log.texts) for (const secret of never) assert.ok(!text.includes(secret), `${secret} in ${text}`);
  assert.ok(s.log.texts.length >= 8);
});

test("the MCP servers of an agent over HTTP: the owner adds, lists and removes; the token is in no answer and no line", async (t) => {
  // A long made-up token, and a vault whose sealed form does not hold it.
  const token = "made-up-mcp-token-that-is-long-enough-to-be-found-anywhere";
  const vault: Vault = { seal: (text) => Buffer.from(text).toString("base64"), open: (sealed) => Buffer.from(sealed, "base64").toString() };
  const s = await apiServer(undefined, undefined, vault);
  t.after(s.close);
  const json = { "content-type": "application/json" };
  const login = await fetch(`${s.url}/api/login`, { method: "POST", headers: json, body: JSON.stringify({ email: "ana@example.com", password: s.seeded.password }) });
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const servers = `${s.url}/api/workspaces/1/agents/2/mcp-servers`;
  const add = (body: unknown) => fetch(servers, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify(body) });
  const texts: string[] = [];

  const added = await add({ name: "tracker", url: "https://tracker.example.com/mcp", token });
  assert.equal(added.status, 201);
  texts.push(await added.text());
  const { id } = JSON.parse(texts[0]!) as { id: number };
  assert.deepEqual(JSON.parse(texts[0]!), { id, name: "tracker", url: "https://tracker.example.com/mcp", token: true, createdAt: "2026-01-01T00:00:00.000Z" });
  // Refused, with the token in the body: the words of the rule, and not the token.
  const refused = await add({ name: "docs", url: "https://mcp.example.com/mcp", token: `Bearer ${token}` });
  assert.equal(refused.status, 400);
  texts.push(await refused.text());
  assert.deepEqual(JSON.parse(texts[1]!), { error: BAD_SERVER_TOKEN });
  const listed = await fetch(servers, { headers: { cookie } });
  texts.push(await listed.text());
  assert.equal((JSON.parse(texts[2]!) as unknown[]).length, 1);
  // Only a run reads it.
  assert.equal((await s.app.runMcpServers(2))[0]!.authorization, `Bearer ${token}`);
  assert.equal((await fetch(`${servers}/${id}`, { method: "DELETE", headers: { cookie } })).status, 204);
  assert.equal((await fetch(`${servers}/${id}`, { method: "DELETE", headers: { cookie } })).status, 404);
  await s.settled();

  for (const text of [...texts, ...s.log.texts]) assert.ok(!text.includes(token), text);
  assert.ok(s.log.texts.some((text) => text.includes(BAD_SERVER_TOKEN.slice(0, 20))));
});

test("an agent's engine over HTTP: alone it settles no run; a start alone keeps it; an unknown engine or an empty change is refused", async (t) => {
  const s = await apiServer();
  t.after(s.close);
  const json = { "content-type": "application/json" };
  const login = await fetch(`${s.url}/api/login`, { method: "POST", headers: json, body: JSON.stringify({ email: "ana@example.com", password: s.seeded.password }) });
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const agents = `${s.url}/api/workspaces/1/agents`;
  const patch = (body: unknown) => fetch(`${agents}/2`, { method: "PATCH", headers: { ...json, cookie }, body: JSON.stringify(body) });
  const bot = async () => ((await (await fetch(agents, { headers: { cookie } })).json()) as { id: number; start: string; engine: string }[])[0];

  assert.deepEqual(await bot(), { id: 2, name: "Bot", start: "computer", engine: "claude", tokens: 0 });
  assert.equal((await patch({ engine: "codex" })).status, 204);
  assert.deepEqual(s.startChanged, []);
  assert.deepEqual(await bot(), { id: 2, name: "Bot", start: "computer", engine: "codex", tokens: 0 });
  // An older page sends the start only: the engine stays, and the runs are settled again.
  assert.equal((await patch({ start: "hand" })).status, 204);
  assert.deepEqual(s.startChanged, [[2]]);
  assert.deepEqual(await bot(), { id: 2, name: "Bot", start: "hand", engine: "codex", tokens: 0 });

  for (const body of [{ engine: "gemini" }, { engine: null }, {}, { start: "cloud" }, { start: "cloud", engine: "claude" }]) {
    assert.equal((await patch(body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(s.startChanged, [[2]]);
  assert.deepEqual(await bot(), { id: 2, name: "Bot", start: "hand", engine: "codex", tokens: 0 });

  const create = (body: unknown) => fetch(agents, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify(body) });
  const made = await create({ name: "Coder", engine: "codex" });
  assert.equal(made.status, 201);
  assert.deepEqual(await made.json(), { id: 3, name: "Coder", start: "computer", engine: "codex", tokens: 0 });
  assert.equal((await create({ name: "Other", engine: "gemini" })).status, 400);
});

test("the lines of /api: route patterns, the caller's ids, the reason of a refusal, quiet reads and takes, and one request id per request", async (t) => {
  const s = await apiServer();
  t.after(s.close);
  const json = { "content-type": "application/json" };
  const login = await fetch(`${s.url}/api/login`, {
    method: "POST",
    headers: { ...json, "x-request-id": "login-1" },
    body: JSON.stringify({ email: "ana@example.com", password: s.seeded.password }),
  });
  const session = login.headers.get("set-cookie")!.split(";")[0]!;
  await fetch(`${s.url}/api/workspaces/1/members`, { headers: { cookie: session } }); // a read: quiet
  await fetch(`${s.url}/api/me`, { headers: { cookie: session } }); // a read: quiet
  const made = await fetch(`${s.url}/api/workspaces/1/computers`, { method: "POST", headers: { ...json, cookie: session }, body: '{"name":"Laptop"}' });
  const { token, computer } = (await made.json()) as { token: string; computer: { id: number } };
  await fetch(`${s.url}/api/daemon/runs/take`, { method: "POST", headers: { authorization: `Bearer ${token}` } }); // no run: quiet
  await fetch(`${s.url}/api/daemon/runs/7/fail`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
  await fetch(`${s.url}/api/daemon/runs/7/fail`, { method: "POST" }); // no token: 401
  await fetch(`${s.url}/api/workspaces/2/members`, { headers: { cookie: session } }); // not a member: 404
  await fetch(`${s.url}/api/workspaces/1/people`, { method: "POST", headers: { ...json, cookie: session }, body: "{}" }); // 400
  await fetch(`${s.url}/api/nothing/here`, { method: "POST" });
  await s.settled();

  const lines = s.log.lines.map(({ ts, durationMs, ...rest }) => rest);
  const requestIds = lines.map((line) => line.requestId);
  assert.deepEqual(
    lines.map(({ requestId, ...rest }) => rest),
    [
      { level: "info", msg: "Signed in", userId: 1 },
      { level: "info", msg: "Request", method: "POST", route: "/api/login", status: 204 },
      { level: "info", msg: "Request", workspaceId: 1, userId: 1, method: "POST", route: "/api/workspaces/:w/computers", status: 201 },
      { level: "info", msg: "Request", workspaceId: 1, userId: 1, computerId: computer.id, method: "POST", route: "/api/daemon/runs/:id/fail", status: 200 },
      { level: "info", msg: "Request", method: "POST", route: "/api/daemon/runs/:id/fail", status: 401, reason: "A valid computer token is required." },
      { level: "info", msg: "Request", method: "GET", route: "/api/workspaces/:w/members", status: 404, reason: "Not found." },
      { level: "info", msg: "Request", workspaceId: 1, userId: 1, method: "POST", route: "/api/workspaces/:w/people", status: 400, reason: "Give a name, an email and a first password." },
      { level: "info", msg: "Request", method: "POST", status: 404, reason: "Not found." },
    ],
  );
  assert.equal(requestIds[0], "login-1");
  assert.equal(requestIds[1], "login-1");
  assert.equal(new Set(requestIds.slice(1)).size, 7);
  for (const text of s.log.texts) assert.doesNotMatch(text, ALERT);
});

// Google sign-in over HTTP: the ID tokens Google signed are the ones the test names.

const WEB = "https://app.example.com";
const CLIENT = "client-1.apps.googleusercontent.com";
const ID_TOKEN = "made-up-id-token-that-is-long-enough-to-be-found-anywhere";

/** Google's port in memory: ID_TOKEN is Bea's, with the nonce of the cookie secret the test gives. */
function google(cookieSecret: () => string): GoogleIdTokens {
  return {
    async claims(idToken) {
      if (idToken !== ID_TOKEN) return null;
      const exp = new Date("2026-01-01T01:00:00Z").getTime() / 1000;
      return { iss: "accounts.google.com", aud: CLIENT, sub: "g-1", exp, nonce: `hash(${cookieSecret()})`, email: "bea@gmail.com", email_verified: true, name: "Bea" };
    },
  };
}

test("GET /api/sign-in gives the Google client id and this browser's nonce, sets its cookie once, and is never cached", async (t) => {
  const s = await apiServer(google(() => ""));
  t.after(s.close);
  const first = await fetch(`${s.url}/api/sign-in`);
  assert.equal(first.headers.get("cache-control"), "no-store");
  const cookie = first.headers.get("set-cookie")!;
  assert.match(cookie, new RegExp(`^${GOOGLE_COOKIE}=[^;]+; HttpOnly; SameSite=Lax; Path=/api/sign-in; Max-Age=3600$`));
  const secret = cookie.split(";")[0]!.split("=")[1]!;
  assert.deepEqual(await first.json(), {
    signUp: false,
    passwordLinkMinutes: 60,
    passwordLinkWaitSeconds: 60,
    google: { clientId: CLIENT, nonce: `hash(${secret})` },
    github: false,
    localEdition: false,
  });

  // A browser that has the cookie keeps its nonce: a read does not change it under the button.
  const again = await fetch(`${s.url}/api/sign-in`, { headers: { cookie: `${GOOGLE_COOKIE}=${secret}` } });
  assert.equal(again.headers.get("set-cookie"), null);
  assert.equal(((await again.json()) as { google: { nonce: string } }).google.nonce, `hash(${secret})`);
});

test("GET /api/sign-in says whether the server is the local edition, whose password link is in its log", async (t) => {
  for (const localEdition of [false, true]) {
    const s = await apiServer(undefined, undefined, null, localEdition);
    t.after(s.close);
    const answer = (await (await fetch(`${s.url}/api/sign-in`)).json()) as { localEdition: boolean; signUp: boolean; google: unknown };
    assert.deepEqual([answer.localEdition, answer.signUp, answer.google], [localEdition, false, null]);
  }
});

test("with no Google client id, GET /api/sign-in says google null, sets no cookie, and the Google route does not exist", async (t) => {
  const s = await apiServer();
  t.after(s.close);
  const answer = await fetch(`${s.url}/api/sign-in`);
  assert.equal(((await answer.json()) as { google: unknown }).google, null);
  assert.equal(answer.headers.get("set-cookie"), null);
  const post = await fetch(`${s.url}/api/sign-in/google`, { method: "POST", headers: { "content-type": "application/json", origin: WEB }, body: "{}" });
  assert.equal(post.status, 404);
});

test("POST /api/sign-in/google signs Bea in once, in the browser of the nonce, from the ACE web only", async (t) => {
  const browser = { secret: "" };
  const s = await apiServer(google(() => browser.secret));
  t.after(s.close);
  browser.secret = (await fetch(`${s.url}/api/sign-in`)).headers.get("set-cookie")!.split(";")[0]!.split("=")[1]!;
  const cookie = `${GOOGLE_COOKIE}=${browser.secret}`;
  const post = (headers: Record<string, string>, body: string) => fetch(`${s.url}/api/sign-in/google`, { method: "POST", headers, body });
  const json = { "content-type": "application/json", origin: WEB, cookie };
  const credential = JSON.stringify({ credential: ID_TOKEN });
  const answer = async (response: Response) => ({ status: response.status, body: await response.json().catch(() => null) });

  assert.deepEqual(await answer(await post({ ...json, "content-type": "text/plain" }, credential)), { status: 415, body: { error: "Send a JSON body." } });
  assert.deepEqual(await answer(await post(json, "{}")), { status: 400, body: { error: "Give the Google credential." } });
  assert.deepEqual(await answer(await post({ ...json, origin: "https://other.example.com" }, credential)), {
    status: 403,
    body: { error: "Google sign-in works only from the ACE web." },
  });
  const { origin: _, ...noOrigin } = json;
  assert.equal((await post(noOrigin, credential)).status, 403);
  assert.deepEqual(await answer(await post({ ...json, cookie: "" }, credential)), { status: 403, body: { error: "This Google sign-in has expired. Try again." } });
  assert.deepEqual(await answer(await post({ ...json, cookie: `${GOOGLE_COOKIE}=another-browser` }, credential)), {
    status: 403,
    body: { error: "This Google sign-in has expired. Try again." },
  });
  assert.deepEqual(await answer(await post(json, JSON.stringify({ credential: "forged" }))), { status: 403, body: { error: "Google's answer could not be checked." } });

  const signedIn = await post(json, credential);
  assert.equal(signedIn.status, 204);
  assert.equal(signedIn.headers.get("cache-control"), "no-store");
  const [session, used] = signedIn.headers.getSetCookie();
  assert.match(session!, new RegExp(`^${SESSION_COOKIE}=[^;]+; HttpOnly; SameSite=Lax; Path=/api; Max-Age=2592000$`));
  assert.equal(used, `${GOOGLE_COOKIE}=; HttpOnly; SameSite=Lax; Path=/api/sign-in; Max-Age=0`);

  const me = await fetch(`${s.url}/api/me`, { headers: { cookie: session!.split(";")[0]! } });
  assert.deepEqual(await me.json(), {
    writableStarts: ["computer", "hand"],
    user: { id: 3, name: "Bea", email: "bea@gmail.com", hasPassword: false },
    workspaces: [{ id: 2, name: "Bea's workspace", slug: "bea-s-workspace", role: "owner" }],
    signupDemo: { workspaceId: 2, projectId: 2 },
  });
  await s.settled();
  for (const text of s.log.texts) assert.ok(!text.includes(ID_TOKEN) && !text.includes(browser.secret) && !text.includes("@gmail.com"), text);
});

test("GET /api/me says that a human with a password has one", async (t) => {
  const s = await apiServer();
  t.after(s.close);
  const login = await fetch(`${s.url}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "ana@example.com", password: s.seeded.password }),
  });
  const me = await fetch(`${s.url}/api/me`, { headers: { cookie: login.headers.get("set-cookie")!.split(";")[0]! } });
  assert.equal(((await me.json()) as { user: { hasPassword: boolean } }).user.hasPassword, true);
});

// GitHub sign-in over HTTP: code-1 is Cid's, any other code is one GitHub refuses.

const githubSide: GitHubSignIn = {
  authorizeUrl: (state) => `https://github.com/login/oauth/authorize?client_id=app&state=${state}`,
  person: async (code) => (code === "code-1" ? { id: 99, login: "cid-gh", name: "Cid", emails: [{ email: "cid@example.com", primary: true, verified: true }] } : "refused"),
  linkedHumans: async () => [],
};

test("GitHub sign-in: the trip sets its cookie, the return signs Cid in once, and the cookie goes whatever the answer", async (t) => {
  const s = await apiServer(undefined, githubSide);
  t.after(s.close);
  assert.equal(((await (await fetch(`${s.url}/api/sign-in`)).json()) as { github: boolean }).github, true);

  const started = await fetch(`${s.url}/api/sign-in/github`, { method: "POST" });
  assert.equal(started.status, 200);
  const cookie = started.headers.get("set-cookie")!;
  assert.match(cookie, new RegExp(`^${SIGN_IN_COOKIE}=[^;]+; HttpOnly; SameSite=Lax; Path=/api/sign-in; Max-Age=600$`));
  const secret = cookie.split(";")[0]!.split("=")[1]!;
  const { url } = (await started.json()) as { url: string };
  const state = new URL(url).searchParams.get("state")!;
  assert.equal(state, `sign-in.${secret}`);

  const back = (code: string, headers: Record<string, string> = {}) =>
    fetch(`${s.url}/api/sign-in/github/callback`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: `${SIGN_IN_COOKIE}=${secret}`, ...headers },
      body: JSON.stringify({ code, state }),
    });
  const gone = `${SIGN_IN_COOKIE}=; HttpOnly; SameSite=Lax; Path=/api/sign-in; Max-Age=0`;

  const refused = await back("used-code");
  assert.deepEqual([refused.status, await refused.json(), refused.headers.get("set-cookie")], [403, { error: "GitHub did not accept this sign-in. Try again." }, gone]);
  const elsewhere = await back("code-1", { cookie: `${SIGN_IN_COOKIE}=another-browser` });
  assert.deepEqual([elsewhere.status, await elsewhere.json()], [403, { error: "This GitHub sign-in has expired. Try again." }]);
  const notJson = await fetch(`${s.url}/api/sign-in/github/callback`, { method: "POST", body: JSON.stringify({ code: "code-1", state }) });
  assert.equal(notJson.status, 415);

  const signedIn = await back("code-1");
  assert.equal(signedIn.status, 204);
  const [session, used] = signedIn.headers.getSetCookie();
  assert.match(session!, new RegExp(`^${SESSION_COOKIE}=`));
  assert.equal(used, gone);
  const me = await fetch(`${s.url}/api/me`, { headers: { cookie: session!.split(";")[0]! } });
  assert.deepEqual(((await me.json()) as { user: unknown }).user, { id: 3, name: "Cid", email: "cid@example.com", hasPassword: false });
});

test("with no GitHub App, GET /api/sign-in says github false and both GitHub routes do not exist", async (t) => {
  const s = await apiServer();
  t.after(s.close);
  assert.equal(((await (await fetch(`${s.url}/api/sign-in`)).json()) as { github: boolean }).github, false);
  assert.equal((await fetch(`${s.url}/api/sign-in/github`, { method: "POST" })).status, 404);
  const back = await fetch(`${s.url}/api/sign-in/github/callback`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(back.status, 404);
});
