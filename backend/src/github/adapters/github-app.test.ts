import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { afterEach, test } from "node:test";
import { GitHubDown } from "../domain/access.js";
import { PR_READ_PERMISSIONS } from "../domain/pull.js";
import { appJwt, githubApp, readPrivateKey } from "./github-app.js";
import { memoryLog } from "../../log/domain/memory-log.js";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PKCS1 = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const PKCS8 = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

test("an RSA key in PEM form reads, in both forms GitHub and openssl write", () => {
  assert.equal(readPrivateKey(PKCS1)?.asymmetricKeyType, "rsa");
  assert.equal(readPrivateKey(PKCS8)?.asymmetricKeyType, "rsa");
});

test("a key that lost its line breaks, has them as \\n text, is not RSA or is not a key does not read", () => {
  assert.equal(readPrivateKey(PKCS1.replaceAll("\n", "")), null);
  assert.equal(readPrivateKey(PKCS1.replaceAll("\n", " ")), null);
  assert.equal(readPrivateKey(PKCS1.replaceAll("\n", "\\n")), null);
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  assert.equal(readPrivateKey(ec), null);
  assert.equal(readPrivateKey("not a key"), null);
});

test("the App's JWT is RS256, from the Client ID, valid from 60 seconds back for 9 minutes", () => {
  const now = new Date("2026-11-14T10:00:00.000Z");
  const [header, payload, signature] = appJwt("Iv23client", privateKey, now).split(".");
  const json = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  assert.deepEqual(json(header!), { alg: "RS256", typ: "JWT" });
  const seconds = now.getTime() / 1000;
  assert.deepEqual(json(payload!), { iat: seconds - 60, exp: seconds + 540, iss: "Iv23client" });
  assert.equal(verify("sha256", Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature!, "base64url")), true);
});

// The calls to GitHub, against a fetch that answers from a table. No call leaves this process.

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Sent = { url: string; method: string; headers: Record<string, string>; body: unknown };

/** Answers "METHOD url" from the table; a call not in it gets no answer at all. */
function gitHub(answers: Record<string, { status: number; body?: unknown; headers?: Record<string, string> }>): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const method = init.method ?? "GET";
    sent.push({ url, method, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const answer = answers[`${method} ${url}`];
    if (!answer) throw new TypeError("fetch failed");
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status, headers: answer.headers });
  }) as typeof fetch;
  return sent;
}

const app = githubApp({ slug: "ace-test", clientId: "Iv23client", clientSecret: "client-secret", key: privateKey }, memoryLog());

test("the sign-in and install addresses", () => {
  assert.equal(app.authorizeUrl("1.abc.def"), "https://github.com/login/oauth/authorize?client_id=Iv23client&state=1.abc.def");
  assert.equal(app.installUrl(), "https://github.com/apps/ace-test/installations/new");
});

test("a sign-in trades the code, asks who the human is and what they can see, and returns no token", async () => {
  const sent = gitHub({
    "POST https://github.com/login/oauth/access_token": { status: 200, body: { access_token: "ghu_user", refresh_token: "ghr_refresh" } },
    "GET https://api.github.com/user": { status: 200, body: { id: 583231, login: "ana", name: "Ana" } },
    "GET https://api.github.com/user/installations?per_page=100": {
      status: 200,
      body: { total_count: 1, installations: [{ id: 181792944, account: { login: "acme", id: 5 }, app_id: 1 }] },
    },
  });
  const who = await app.whoAuthorized("the-code");
  assert.deepEqual(who, { user: { id: 583231, login: "ana" }, installations: [{ id: 181792944, account: "acme" }] });
  assert.doesNotMatch(JSON.stringify(who), /gh[ur]_/);
  assert.deepEqual(sent[0]!.body, { client_id: "Iv23client", client_secret: "client-secret", code: "the-code" });
  assert.equal(sent[0]!.headers.accept, "application/json");
  assert.equal(sent[1]!.headers.authorization, "Bearer ghu_user");
  assert.equal(sent[2]!.headers.authorization, "Bearer ghu_user");
});

test("a code GitHub refuses gives null; a refused client is the server's fault", async () => {
  gitHub({ "POST https://github.com/login/oauth/access_token": { status: 200, body: { error: "bad_verification_code" } } });
  assert.equal(await app.whoAuthorized("used"), null);
  gitHub({ "POST https://github.com/login/oauth/access_token": { status: 200, body: { error: "incorrect_client_credentials" } } });
  await assert.rejects(app.whoAuthorized("x"), /GitHub refused the sign-in: incorrect_client_credentials/);
});

test("the installation of a repository is asked with the App's JWT; 404 is none", async () => {
  const sent = gitHub({
    "GET https://api.github.com/repos/acme/api/installation": { status: 200, body: { id: 181792944 } },
    "GET https://api.github.com/repos/octocat/hello-world/installation": { status: 404 },
    "GET https://api.github.com/repos/acme/down/installation": { status: 500 },
  });
  assert.deepEqual(await app.installationOf("acme/api"), { id: 181792944, actions: false });
  assert.equal(await app.installationOf("octocat/hello-world"), null);
  await assert.rejects(app.installationOf("acme/down"), (error) => error instanceof GitHubDown && error.status === 500);
  assert.match(sent[0]!.headers.authorization!, /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
});

test("a read token asks only to read pull requests; a PR is read with it, and 404 is a PR it does not reach", async () => {
  const sent = gitHub({
    "POST https://api.github.com/app/installations/10/access_tokens": { status: 201, body: { token: "made-up-read-token" } },
    "GET https://api.github.com/repos/acme/api/pulls/1": { status: 200, body: { number: 1, state: "open", draft: true, merged_at: null } },
    "GET https://api.github.com/repos/acme/api/pulls/2": { status: 200, body: { number: 2, state: "closed", draft: false, merged_at: "2026-11-23T12:00:00Z" } },
    "GET https://api.github.com/repos/acme/api/pulls/3": { status: 200, body: { number: 3, state: "closed", draft: false, merged_at: null } },
    "GET https://api.github.com/repos/acme/api/pulls/9": { status: 404 },
    "GET https://api.github.com/repos/acme/api/pulls/10": { status: 403 },
  });
  assert.equal(await app.token(10, ["api"], PR_READ_PERMISSIONS), "made-up-read-token");
  assert.deepEqual(sent[0]!.body, { repositories: ["api"], permissions: { pull_requests: "read" } });
  assert.deepEqual(await app.pull("made-up-read-token", "acme/api", 1), { state: "open", draft: true, merged: false });
  assert.deepEqual(await app.pull("made-up-read-token", "acme/api", 2), { state: "closed", draft: false, merged: true });
  assert.deepEqual(await app.pull("made-up-read-token", "acme/api", 3), { state: "closed", draft: false, merged: false });
  assert.equal(await app.pull("made-up-read-token", "acme/api", 9), null);
  await assert.rejects(app.pull("made-up-read-token", "acme/api", 10), (error) => error instanceof GitHubDown && error.status === 403);
  assert.equal(sent[1]!.headers.authorization, "Bearer made-up-read-token");
});

test("the review fields are optional: an old answer still gives the PR state, and a missing or unusable pair is left out", async () => {
  const root = "GET https://api.github.com/repos/acme/api/pulls/7";
  const old = { state: "open", draft: false, merged_at: null };
  const read = async (body: unknown) => {
    gitHub({ [root]: { status: 200, body } });
    return app.pull("test", "acme/api", 7);
  };
  // Steps 27 and 29 keep the answer they always had.
  assert.deepEqual(await read(old), { state: "open", draft: false, merged: false });
  // A usable pair is carried for step 31; null is GitHub still computing the conflicts.
  for (const mergeable of [true, false, null] as const) {
    assert.deepEqual(await read({ ...old, mergeable, base: { ref: "dev" } }), {
      state: "open", draft: false, merged: false, mergeable, base: "dev",
    });
  }
  for (const body of [
    { ...old, mergeable: true }, // no base branch
    { ...old, base: { ref: "dev" } }, // no mergeable
    { ...old, mergeable: "yes", base: { ref: "dev" } }, // an unusable mergeable
    { ...old, mergeable: true, base: {} }, // an unusable base
  ]) {
    assert.deepEqual(await read(body), { state: "open", draft: false, merged: false });
  }
});

test("reviews are read page by page; an unknown word, no person or no list is no answer", async () => {
  const root = "GET https://api.github.com/repos/acme/api/pulls/7/reviews?per_page=100&page=";
  const approved = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({ id: from + i, user: { login: "ana" }, state: "APPROVED" }));
  gitHub({
    [root + 1]: { status: 200, body: approved(1, 100) },
    [root + 2]: { status: 200, body: [...approved(101, 2), { id: 200, user: { login: "bo" }, state: "CHANGES_REQUESTED" }] },
  });
  const reviews = await app.reviews("test", "acme/api", 7);
  assert.equal(reviews.length, 103);
  assert.deepEqual(reviews.at(-1), { login: "bo", state: "CHANGES_REQUESTED" });
  for (const body of [
    [{ id: 1, user: { login: "ana" }, state: "WHATEVER" }],
    [{ id: 1, user: null, state: "APPROVED" }],
    { not: "a list" },
  ]) {
    gitHub({ [root + 1]: { status: 200, body } });
    await assert.rejects(app.reviews("test", "acme/api", 7), GitHubDown);
  }
  gitHub({ [root + 1]: { status: 403, headers: { "retry-after": "90" } } });
  await assert.rejects(app.reviews("test", "acme/api", 7), (error) => error instanceof GitHubDown && error.retryAfterMs === 90_000);
});

test("no answer at all is GitHub down with no status", async () => {
  gitHub({});
  await assert.rejects(app.installationOf("acme/api"), (error) => error instanceof GitHubDown && error.status === null);
});

test("each call writes one line: what was asked with no query string, its status, and never a token, a code or the secret", async () => {
  gitHub({
    "POST https://github.com/login/oauth/access_token": { status: 200, body: { access_token: "ghu_made-up-user-token" } },
    "GET https://api.github.com/user": { status: 200, body: { id: 583231, login: "ana", name: "Ana" } },
    "GET https://api.github.com/user/installations?per_page=100": { status: 502 },
  });
  const log = memoryLog();
  const logged = githubApp({ slug: "ace-test", clientId: "Iv23client", clientSecret: "made-up-client-secret", key: privateKey }, log);
  await assert.rejects(logged.whoAuthorized("made-up-code"), GitHubDown);
  gitHub({});
  await assert.rejects(logged.installationOf("acme/api"), GitHubDown);
  gitHub({
    "POST https://api.github.com/app/installations/10/access_tokens": { status: 201, body: { token: "made-up-read-token" } },
    "GET https://api.github.com/repos/acme/api/pulls/1": { status: 200, body: { state: "open", draft: false, merged_at: null } },
  });
  await logged.pull((await logged.token(10, ["api"], PR_READ_PERMISSIONS))!, "acme/api", 1);

  assert.deepEqual(
    log.lines.map(({ level, asked, status }) => ({ level, asked, status })),
    [
      { level: "info", asked: "POST /login/oauth/access_token", status: 200 },
      { level: "info", asked: "GET /user", status: 200 },
      { level: "error", asked: "GET /user/installations", status: 502 },
      { level: "error", asked: "GET /repos/acme/api/installation", status: undefined },
      { level: "info", asked: "POST /app/installations/10/access_tokens", status: 201 },
      { level: "info", asked: "GET /repos/acme/api/pulls/1", status: 200 },
    ],
  );
  for (const text of log.texts) {
    for (const secret of ["ghu_", "made-up-code", "made-up-client-secret", "made-up-read-token", "per_page", "Bearer"]) assert.ok(!text.includes(secret), text);
  }
});

test("a sign-in: who the human is and their emails, with the user token only, never kept", async () => {
  const sent = gitHub({
    "POST https://github.com/login/oauth/access_token": { status: 200, body: { access_token: "ghu_user" } },
    "GET https://api.github.com/user": { status: 200, body: { id: 583231, login: "ana", name: "Ana Silva" } },
    "GET https://api.github.com/user/emails?per_page=100": { status: 200, body: [{ email: "ana@example.com", primary: true, verified: true, visibility: null }] },
  });
  const who = await app.whoSignsIn("the-code");
  assert.deepEqual(who, { id: 583231, login: "ana", name: "Ana Silva", emails: [{ email: "ana@example.com", primary: true, verified: true }] });
  assert.doesNotMatch(JSON.stringify(who), /gh[ur]_/);
  assert.equal(sent[2]!.headers.authorization, "Bearer ghu_user");
});

test("a sign-in with no Email addresses permission has no emails; a refused code gives null", async () => {
  gitHub({
    "POST https://github.com/login/oauth/access_token": { status: 200, body: { access_token: "ghu_user" } },
    "GET https://api.github.com/user": { status: 200, body: { id: 583231, login: "ana", name: null } },
    "GET https://api.github.com/user/emails?per_page=100": { status: 403, body: { message: "Resource not accessible by integration" } },
  });
  assert.deepEqual(await app.whoSignsIn("the-code"), { id: 583231, login: "ana", name: null, emails: [] });
  gitHub({ "POST https://github.com/login/oauth/access_token": { status: 200, body: { error: "bad_verification_code" } } });
  assert.equal(await app.whoSignsIn("used"), null);
});

test("read the exact merge commit, including page two; keep each run id and validate its link and SHA", async () => {
  const sha = "a".repeat(40);
  const root = "GET https://api.github.com/repos/acme/api";
  const path = root + "/actions/runs?head_sha=" + sha + "&per_page=100&page=";
  const run = (id: number) => ({
    id, name: "CI", head_sha: sha, status: "completed", conclusion: "success", html_url: "https://github.com/acme/api/actions/runs/" + id,
  });
  const sent = gitHub({
    [root + "/pulls/10"]: { status: 200, body: { state: "closed", merged_at: "2026-11-20T12:00:00Z", merge_commit_sha: sha, head: { sha: "b".repeat(40) } } },
    [path + 1]: { status: 200, body: { total_count: 101, workflow_runs: Array.from({ length: 100 }, (_, i) => run(i + 1)) } },
    [path + 2]: { status: 200, body: { total_count: 101, workflow_runs: [run(101)] } },
  });
  const pr = await app.pull("test", "acme/api", 10);
  assert.equal(pr?.mergeSha, sha);
  const runs = await app.workflows("test", "acme/api", pr!.mergeSha!);
  assert.equal(runs.length, 101);
  assert.deepEqual(runs[100], { id: 101, name: "CI", result: "passed", url: run(101).html_url });
  assert.equal(sent.length, 3);
  for (const fields of [{ head_sha: "b".repeat(40) }, { html_url: "https://example.org/" }]) {
    gitHub({ [path + 1]: { status: 200, body: { total_count: 1, workflow_runs: [{ ...run(1), ...fields }] } } });
    await assert.rejects(app.workflows("test", "acme/api", sha), GitHubDown);
  }
  // Keep known siblings and their links even when GitHub returns a conclusion outside the four results.
  gitHub({ [path + 1]: { status: 200, body: { total_count: 2, workflow_runs: [run(1), { ...run(2), conclusion: "neutral" }] } } });
  assert.deepEqual((await app.workflows("test", "acme/api", sha)).map(run => run.result), ["passed", null]);
  for (const count of [1,1001]) {
    gitHub({ [path + 1]: { status: 200, body: { total_count: count, workflow_runs: [] } } });
    await assert.rejects(app.workflows("test", "acme/api", sha), GitHubDown);
  }
  gitHub({ [path + 1]: { status: 403, headers: { "retry-after": "90" } } });
  await assert.rejects(app.workflows("test", "acme/api", sha), error => error instanceof GitHubDown && error.retryAfterMs === 90_000);
});
