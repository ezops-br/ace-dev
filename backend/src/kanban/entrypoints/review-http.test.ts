import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { github } from "../../github/application/github.js";
import type { GitHubApp, GitHubStore } from "../../github/application/ports.js";
import { GitHubDown } from "../../github/domain/access.js";
import type { ReviewAnswer } from "../../github/domain/review.js";
import { countingSecrets, memoryIdentityStore } from "../../identity/adapters/memory-identity-store.js";
import { identity } from "../../identity/application/identity.js";
import { providerSignIn } from "../../identity/application/sign-in.js";
import { signUp } from "../../identity/application/sign-up.js";
import { apiHandler } from "../../identity/entrypoints/http.js";
import { memoryLog } from "../../log/domain/memory-log.js";
import { loggedRequests } from "../../log/entrypoints/http.js";
import { memoryCardStore, memoryProjectStore } from "../application/memory-stores.js";
import type { Comments } from "../application/comments.js";
import { prChecks } from "../application/prs.js";
import type { Projects } from "../application/projects.js";
import type { Runs } from "../application/runs.js";
import { kanbanRoutes } from "./routes.js";

// The real route stack over HTTP: a session from the real identity handler, the real kanban review
// use case and the real github use case, with a GitHub in memory (the controlled provider).

const WS = 1;
const API_1 = "https://github.com/acme/api/pull/1";
const WEB_2 = "https://github.com/acme/web/pull/2";
const API_3 = "https://github.com/acme/api/pull/3";
const REQUEST = (cardId: number) => `/api/workspaces/${WS}/cards/${cardId}/prs/review`;

type FakePull = { state: string; draft: boolean; merged: boolean; mergeable: boolean | null; base: string };

/** GitHub's answers, kept here: installations 10 (acme), the three PRs, reviews, failures and read counts. */
function fakeGitHub() {
  const gh = {
    repos: new Map([["acme/api", 10], ["acme/web", 10]]),
    pulls: new Map<string, FakePull>([
      ["acme/api#1", { state: "open", draft: false, merged: false, mergeable: true, base: "dev" }],
      ["acme/web#2", { state: "open", draft: true, merged: false, mergeable: false, base: "main" }],
      ["acme/api#3", { state: "closed", draft: false, merged: true, mergeable: null, base: "dev" }],
    ]),
    reviews: new Map<string, ReviewAnswer[]>([
      ["acme/api#1", [{ login: "ana", state: "APPROVED" }]],
      ["acme/web#2", [{ login: "bo", state: "CHANGES_REQUESTED" }, { login: "ana", state: "APPROVED" }]],
    ]),
    linked: true,
    gone: false,
    down: null as number | null,
    limited: null as number | null,
    reviewsDown: null as string | null,
    lookups: [] as string[],
    reads: [] as string[],
    reviewReads: [] as string[],
    tokens: [] as unknown[],
  };
  const up = () => {
    if (gh.down !== null) throw new GitHubDown(gh.down);
    if (gh.limited !== null) throw new GitHubDown(403, gh.limited);
  };
  const app: GitHubApp = {
    latestDeployment: async () => null,
    authorizeUrl: (state) => `https://github.example/authorize?state=${state}`,
    installUrl: () => "https://github.example/apps/ace/installations/new",
    whoAuthorized: async () => null,
    whoSignsIn: async () => null,
    installationOf: async (repo) => {
      up();
      gh.lookups.push(repo);
      const id = gh.repos.get(repo);
      return id ? { id, actions: false } : null;
    },
    workflows: async () => [],
    async token(installationId, names) {
      up();
      gh.tokens.push({ installationId, names });
      return gh.gone ? null : "made-up-read-token";
    },
    async pull(_token, repo, number) {
      up();
      const key = `${repo}#${number}`;
      gh.reads.push(key);
      return gh.pulls.get(key) ?? null;
    },
    async reviews(_token, repo, number) {
      up();
      const key = `${repo}#${number}`;
      if (gh.reviewsDown === key) throw new GitHubDown(502);
      gh.reviewReads.push(key);
      return gh.reviews.get(key) ?? [];
    },
  };
  const store: GitHubStore = {
    async link() {
      return "added";
    },
    async list() {
      return gh.linked ? [{ id: 10, account: "acme", connectedAt: new Date("2026-11-01T00:00:00Z") }] : [];
    },
    async unlink() {
      return false;
    },
    async setAccount() {},
    async account() {
      return null;
    },
    async unlinkAccount() {},
    async linkedTo() {
      return [];
    },
  };
  return { gh, app, store };
}

/** Signs by writing the state after "signed:". The signature itself is the real adapter's test. */
const states = {
  sign: (state: unknown) => `signed:${JSON.stringify(state)}`,
  read: (text: string) => (text.startsWith("signed:") ? JSON.parse(text.slice("signed:".length)) : null),
};

/** The real API over HTTP, a workspace with a card of three PRs, and a second workspace for the wall. */
async function fixture(t: { after: (work: () => Promise<void>) => void }) {
  const memory = memoryIdentityStore();
  const log = memoryLog();
  const now = () => new Date("2026-11-23T12:00:00.000Z");
  const cases = identity(memory.store, countingSecrets(), now, null, log);
  const ana = (await cases.seed({ workspace: "Product", human: { name: "Ana", email: "ana@example.com" }, agent: "Bot" }))!;
  const bo = (await cases.seed({ workspace: "Other", human: { name: "Bo", email: "bo@example.com" }, agent: "Other bot" }))!;
  // Bo joins Ana's workspace as a member: any member reads the same panel.
  const boUser = memory.members.find((member) => member.workspaceId === 2)!.userId;
  memory.members.push({ workspaceId: WS, userId: boUser, role: "member" as const });

  const projects = memoryProjectStore();
  const cards = memoryCardStore(projects, { now: now() });
  const { id: projectId } = await projects.insert({ workspaceId: WS, name: "API", description: "" });
  const card = await cards.insert({ projectId, title: "Read the pull request", description: "", status: "review" });
  for (const url of [API_1, WEB_2, API_3]) await cards.addPr(card.id, url);
  // A card of the second workspace, to ask through the first one.
  const { id: otherProjectId } = await projects.insert({ workspaceId: 2, name: "Other", description: "" });
  const otherCard = await cards.insert({ projectId: otherProjectId, title: "Elsewhere", description: "", status: "todo" });
  await cards.addPr(otherCard.id, "https://github.com/acme/api/pull/4");

  const fake = fakeGitHub();
  const codeHost = github(fake.app, states, fake.store, now);
  const prs = prChecks(cards, projects, codeHost);
  const routes = kanbanRoutes({} as Runs, {} as Projects, {} as Comments, prs);
  const handler = apiHandler(
    cases,
    signUp(memory.store, countingSecrets(), { sendPasswordLink: async () => {} }, now, false, log),
    providerSignIn(memory.store, countingSecrets(), now, false, null, null, log),
    "http://localhost:3000",
    routes,
    [],
    async () => {},
    async () => {},
    log,
  );
  const server = createServer(loggedRequests(log, handler));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  async function signIn(email: string, password: string): Promise<string> {
    const answer = await fetch(`${url}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(answer.status, 204, await answer.text());
    return answer.headers.get("set-cookie")!.split(";")[0]!;
  }
  const anaCookie = await signIn("ana@example.com", ana.password);
  const boCookie = await signIn("bo@example.com", bo.password);
  const review = (cardId: number, cookie: string = anaCookie, method = "GET") =>
    fetch(url + REQUEST(cardId), { method, headers: { cookie } });
  const cardPrIds = (await cards.find(card.id))!.prs.map(({ id }) => id);
  return { url, fake, cards, card, otherCard, codeHost, review, anaCookie, boCookie, cardPrIds };
}

test("a member opens a card: the live review and conflicts of its open PRs over real HTTP, nothing saved", async (t) => {
  const f = await fixture(t);
  const answer = await f.review(f.card.id);
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get("cache-control"), "no-store");
  assert.deepEqual(await answer.json(), {
    state: "ready",
    groups: [
      { id: f.cardPrIds[0], url: API_1, review: "approved", conflicts: "none", base: "dev" },
      { id: f.cardPrIds[1], url: WEB_2, review: "changes_requested", conflicts: "conflicts", base: "main" },
    ],
  });
  // One read of each PR for its state, and one more per open PR for its reviews, with the read-only token.
  assert.deepEqual(f.fake.gh.reads, ["acme/api#1", "acme/api#3", "acme/web#2"]);
  assert.deepEqual(f.fake.gh.reviewReads, ["acme/api#1", "acme/web#2"]);
  assert.deepEqual(f.fake.gh.lookups, ["acme/api", "acme/web"]);
  assert.deepEqual(f.fake.gh.tokens, [
    { installationId: 10, names: ["api"] },
    { installationId: 10, names: ["web"] },
  ]);
  // The tile's stored word is not written by a review read.
  assert.deepEqual((await f.cards.find(f.card.id))!.prs.map(({ state }) => state), [null, null, null]);
  // The route is a read: no POST answers it.
  assert.equal((await f.review(f.card.id, f.anaCookie, "POST")).status, 404);
});

test("any member sees the panel; another workspace, another card and no session are refused", async (t) => {
  const f = await fixture(t);
  const asMember = await f.review(f.card.id, f.boCookie);
  assert.equal(asMember.status, 200);
  assert.equal((await asMember.json()).groups.length, 2);

  // Ana is not a member of the second workspace: the same 404 as a workspace that does not exist.
  const otherWorkspace = await fetch(`${f.url}/api/workspaces/2/cards/${f.card.id}/prs/review`, { headers: { cookie: f.anaCookie } });
  assert.equal(otherWorkspace.status, 404);
  // Bo is a member of both, so this reaches the use case, which refuses a card of another project.
  const otherCard = await fetch(`${f.url}/api/workspaces/${WS}/cards/${f.otherCard.id}/prs/review`, { headers: { cookie: f.boCookie } });
  assert.equal(otherCard.status, 404);
  const missing = await fetch(`${f.url}/api/workspaces/${WS}/cards/999/prs/review`, { headers: { cookie: f.anaCookie } });
  assert.equal(missing.status, 404);
  const signedOut = await fetch(f.url + REQUEST(f.card.id));
  assert.equal(signedOut.status, 401);
});

test("with no installation, GitHub down or a limit, the answer says why and no line is invented", async (t) => {
  const f = await fixture(t);
  f.fake.gh.linked = false;
  assert.deepEqual(await (await f.review(f.card.id)).json(), { state: "no_installation", groups: [] });
  f.fake.gh.linked = true;

  f.fake.gh.down = 503;
  assert.deepEqual(await (await f.review(f.card.id)).json(), { state: "temporarily_unavailable", groups: [] });

  f.fake.gh.down = null;
  f.fake.gh.limited = 75_000;
  assert.deepEqual(await (await f.review(f.card.id)).json(), { state: "rate_limited", groups: [], retryAfterMs: 75_000 });
  f.fake.gh.limited = null;

  // A failure on one PR alone: the other open PR still shows its line, and the failed one keeps the hint.
  f.fake.gh.reviewsDown = "acme/api#1";
  assert.deepEqual((await (await f.review(f.card.id)).json()).groups, [
    { id: f.cardPrIds[1], url: WEB_2, review: "changes_requested", conflicts: "conflicts", base: "main" },
  ]);
});

test("a card of only merged or closed PRs asks for no review: the line exists only for open and draft PRs", async (t) => {
  const f = await fixture(t);
  f.fake.gh.pulls.get("acme/api#1")!.merged = true;
  f.fake.gh.pulls.get("acme/web#2")!.merged = true;
  const answer = await f.review(f.card.id);
  assert.deepEqual(await answer.json(), { state: "ready", groups: [] });
  assert.deepEqual(f.fake.gh.reads, ["acme/api#1", "acme/api#3", "acme/web#2"]);
  assert.deepEqual(f.fake.gh.reviewReads, []);
});

test("a PR whose saved state is merged is not read again: it can not have an open review line", async (t) => {
  const f = await fixture(t);
  await f.cards.setPrStates([{ id: f.cardPrIds[2]!, state: "merged" }]);
  const answer = await f.review(f.card.id);
  const body = await answer.json();
  assert.equal(body.state, "ready");
  assert.deepEqual(body.groups.map((group: { url: string }) => group.url), [API_1, WEB_2]);
  assert.deepEqual(f.fake.gh.reads, ["acme/api#1", "acme/web#2"]);
  assert.deepEqual(f.fake.gh.reviewReads, ["acme/api#1", "acme/web#2"]);
});
