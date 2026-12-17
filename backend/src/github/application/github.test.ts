import assert from "node:assert/strict";
import { test } from "node:test";
import type { Caller } from "../../identity/domain/caller.js";
import { Elsewhere, GitHubDown, NotAllowed } from "../domain/access.js";
import { type Account } from "../domain/author.js";
import { PR_READ_PERMISSIONS } from "../domain/pull.js";
import type { ReviewAnswer } from "../domain/review.js";
import { NotYours, type State } from "../domain/state.js";
import { github } from "./github.js";
import type { GitHubApp, GitHubStore, Installation, States } from "./ports.js";

const NOW = new Date("2026-11-14T10:00:00.000Z");
const ana: Caller = { userId: 1, name: "Ana", kind: "human", workspaceId: 1, role: "owner", runId: null, computerName: null, computerId: null };
const bo: Caller = { ...ana, userId: 2, name: "Bo", role: "member" };
const anaIn2: Caller = { ...ana, workspaceId: 2 };
const ANA = { id: 583231, login: "ana" };
const TOKEN = "test-only";

function memoryStore(): GitHubStore & { workspaceOf(id: number): number | undefined } {
  const installations = new Map<number, Installation & { workspaceId: number }>();
  const accounts = new Map<number, Account>();
  return {
    workspaceOf: (id) => installations.get(id)?.workspaceId,
    async link(workspaceId, { id, account }) {
      const had = installations.get(id);
      if (had) return had.workspaceId === workspaceId ? "here" : "elsewhere";
      installations.set(id, { id, account, workspaceId, connectedAt: NOW });
      return "added";
    },
    async list(workspaceId) {
      return [...installations.values()].filter((one) => one.workspaceId === workspaceId).map(({ id, account, connectedAt }) => ({ id, account, connectedAt }));
    },
    async unlink(workspaceId, id) {
      return installations.get(id)?.workspaceId === workspaceId && installations.delete(id);
    },
    async setAccount(userId, user) {
      accounts.set(userId, { githubUserId: user.id, login: user.login });
    },
    async account(userId) {
      return accounts.get(userId) ?? null;
    },
    async unlinkAccount(userId) {
      accounts.delete(userId);
    },
    async linkedTo(githubUserId) {
      return [...accounts].filter(([, account]) => account.githubUserId === githubUserId).map(([userId]) => userId);
    },
  };
}

/** Signs by writing the state after "signed:". Any other text does not read. The real signature is the adapter's test. */
const states: States = {
  sign: (state) => `signed:${JSON.stringify(state)}`,
  read: (text) => (text.startsWith("signed:") ? JSON.parse(text.slice("signed:".length)) : null),
};
const changed = (text: string, change: Partial<State>) => states.sign({ ...states.read(text)!, ...change });

/**
 * A GitHub with the installations 10 (acme) and 20 (tools). Ana can write to acme/api and
 * acme/web, and only read tools/cli. The PRs: acme/api #1 open, #3 merged, #4 closed, acme/web #2
 * a draft, tools/cli #5 open. `down` makes every App call fail with that status; `pullDown` makes
 * the read of that one PR fail. `lookups` and `reads` count the installation lookups and the PR reads.
 */
function setup() {
  const store = memoryStore();
  const gh = {
    codes: new Map([["code-ana", { user: ANA, installations: [{ id: 10, account: "acme" }, { id: 20, account: "tools" }] }]]),
    repos: new Map([["acme/api", 10], ["acme/web", 10], ["tools/cli", 20]]),
    pulls: new Map<string, { state: string; draft: boolean; merged: boolean; mergeSha?: string; mergeable?: boolean | null; base?: string }>([
      ["acme/api#1", { state: "open", draft: false, merged: false, mergeable: true, base: "dev" }],
      ["acme/api#3", { state: "closed", draft: false, merged: true, mergeable: null, base: "dev" }],
      ["acme/api#4", { state: "closed", draft: false, merged: false, mergeable: null, base: "dev" }],
      ["acme/web#2", { state: "open", draft: true, merged: false, mergeable: false, base: "main" }],
      ["tools/cli#5", { state: "open", draft: false, merged: false, mergeable: true, base: "dev" }],
    ]),
    reviews: new Map<string, ReviewAnswer[]>([
      ["acme/api#1", [{ login: "ana", state: "APPROVED" }]],
      ["acme/web#2", [{ login: "bo", state: "CHANGES_REQUESTED" }]],
      ["tools/cli#5", []],
    ]),
    reviewReads: [] as string[],
    reviewsDown: null as string | null,
    actions: true,
    workflowReads: [] as { repo: string; sha: string }[],
    gone: false,
    down: undefined as number | null | undefined,
    pullDown: null as string | null,
    tokens: [] as unknown[],
    lookups: [] as string[],
    reads: [] as string[],
  };
  const up = () => {
    if (gh.down !== undefined) throw new GitHubDown(gh.down);
  };
  const app: GitHubApp = {
    latestDeployment: async () => null,
    authorizeUrl: (state) => `https://github.example/authorize?state=${state}`,
    installUrl: () => "https://github.example/apps/ace/installations/new",
    whoAuthorized: async (code) => gh.codes.get(code) ?? null,
    whoSignsIn: async (code) => (up(), code === "code-ana" ? { id: ANA.id, login: "ana", name: "Ana", emails: [] } : null),
    installationOf: async repo => {
      up();
      gh.lookups.push(repo);
      const id = gh.repos.get(repo);
      return id ? { id, actions: gh.actions } : null;
    },
    workflows: async (_token, repo, sha) => {
      gh.workflowReads.push({ repo, sha });
      return [];
    },
    async token(installationId, names, permissions) {
      up();
      gh.tokens.push({ installationId, names, permissions });
      return gh.gone ? null : TOKEN;
    },
    async pull(token, repo, number) {
      up();
      assert.equal(token, TOKEN);
      const key = `${repo}#${number}`;
      if (gh.pullDown === key) throw new GitHubDown(403);
      gh.reads.push(key);
      return gh.pulls.get(key) ?? null;
    },
    async reviews(token, repo, number) {
      up();
      assert.equal(token, TOKEN);
      const key = `${repo}#${number}`;
      if (gh.reviewsDown === key) throw new GitHubDown(502);
      gh.reviewReads.push(key);
      return gh.reviews.get(key) ?? [];
    },
  };
  const clock = { now: NOW };
  const cases = github(app, states, store, () => clock.now);
  /** A sign-in through GitHub's page: the state from authorize, then the callback with the code. */
  async function signIn(caller: Caller, purpose: "connect" | "link", code = "code-ana") {
    const { url } = await cases.authorize(caller, purpose);
    return cases.callback(caller, { code, state: new URL(url).searchParams.get("state")! });
  }
  return { cases, app, store, gh, clock, signIn };
}

test("with no link and no installation, every member sees the App and the install address", async () => {
  const { cases } = setup();
  assert.deepEqual(await cases.status(bo), {
    available: true,
    installUrl: "https://github.example/apps/ace/installations/new",
    installations: [],
    me: null,
  });
});

test("only an owner asks to connect; anyone asks to link", async () => {
  const { cases } = setup();
  await assert.rejects(cases.authorize(bo, "connect"), NotAllowed);
  const state = states.read(new URL((await cases.authorize(bo, "link")).url).searchParams.get("state")!);
  assert.deepEqual(state, { workspaceId: 1, userId: 2, purpose: "link", expiresAt: NOW.getTime() + 600_000, choices: [] });
});

test("link: the human's GitHub id and login are saved, with the commit author me", async () => {
  const { cases, signIn } = setup();
  assert.deepEqual(await signIn(bo, "link"), { purpose: "link", me: { login: "ana" } });
  assert.deepEqual((await cases.status(bo)).me, { login: "ana" });
});

test("connect: the owner is linked, sees the installations and picks one; picking again is fine", async () => {
  const { cases, signIn } = setup();
  const signedIn = await signIn(ana, "connect");
  assert.ok(signedIn.purpose === "connect");
  assert.deepEqual(signedIn.me, { login: "ana" });
  assert.deepEqual(signedIn.choices, [
    { id: 10, account: "acme", here: false },
    { id: 20, account: "tools", here: false },
  ]);
  assert.equal(await cases.pick(ana, { installationId: 10, pick: signedIn.pick }), "added");
  assert.deepEqual((await cases.status(bo)).installations, [{ id: 10, account: "acme", connectedAt: NOW }]);
  assert.equal(await cases.pick(ana, { installationId: 10, pick: signedIn.pick }), "here");

  const again = await signIn(ana, "connect");
  assert.ok(again.purpose === "connect");
  assert.deepEqual(again.choices.map(({ here }) => here), [true, false]);
});

test("an installation of another workspace is refused and stays where it is", async () => {
  const { cases, store, signIn } = setup();
  const first = await signIn(ana, "connect");
  assert.ok(first.purpose === "connect");
  await cases.pick(ana, { installationId: 10, pick: first.pick });

  const second = await signIn(anaIn2, "connect");
  assert.ok(second.purpose === "connect");
  // Not "here": it is linked to workspace 1, and the web must not learn which.
  assert.deepEqual(second.choices.map(({ here }) => here), [false, false]);
  await assert.rejects(cases.pick(anaIn2, { installationId: 10, pick: second.pick }), Elsewhere);
  assert.equal(store.workspaceOf(10), 1);
  assert.equal(await cases.pick(anaIn2, { installationId: 20, pick: second.pick }), "added");
});

test("a pick must be one GitHub showed, by an owner, with a pick state of the caller", async () => {
  const { cases, signIn } = setup();
  const signedIn = await signIn(ana, "connect");
  assert.ok(signedIn.purpose === "connect");
  await assert.rejects(cases.pick(ana, { installationId: 30, pick: signedIn.pick }), NotYours);
  await assert.rejects(cases.pick(bo, { installationId: 10, pick: signedIn.pick }), NotAllowed);
  await assert.rejects(cases.pick(anaIn2, { installationId: 10, pick: signedIn.pick }), NotYours);
  const { url } = await cases.authorize(ana, "connect");
  await assert.rejects(cases.pick(ana, { installationId: 10, pick: new URL(url).searchParams.get("state")! }), NotYours);
});

test("the callback refuses a state that is changed, expired, for another human or workspace, or a pick state", async () => {
  const { cases, clock } = setup();
  const state = new URL((await cases.authorize(ana, "link")).url).searchParams.get("state")!;
  const refused = (caller: Caller, text: string) => assert.rejects(cases.callback(caller, { code: "code-ana", state: text }), NotYours);
  await refused(ana, state.replace("signed:", "forged:"));
  await refused(bo, state);
  await refused(anaIn2, state);
  await refused(ana, changed(state, { purpose: "pick" }));
  clock.now = new Date(NOW.getTime() + 10 * 60 * 1000);
  await refused(ana, state);
  assert.equal((await cases.status(ana)).me, null);
});

test("a code GitHub refuses saves nothing", async () => {
  const { cases, signIn } = setup();
  await assert.rejects(signIn(bo, "link", "used-code"), NotYours);
  assert.equal((await cases.status(bo)).me, null);
});

test("only an owner disconnects, and only an installation of the workspace", async () => {
  const { cases, signIn } = setup();
  const signedIn = await signIn(ana, "connect");
  assert.ok(signedIn.purpose === "connect");
  await cases.pick(ana, { installationId: 10, pick: signedIn.pick });
  await assert.rejects(cases.disconnect(bo, 10), NotAllowed);
  assert.equal(await cases.disconnect(anaIn2, 10), false);
  assert.equal(await cases.disconnect(ana, 10), true);
  assert.equal(await cases.disconnect(ana, 10), false);
  assert.deepEqual((await cases.status(ana)).installations, []);
});

test("a human can unlink their GitHub account and link it again", async () => {
  const { cases, signIn } = setup();
  await signIn(bo, "link");
  await cases.unlinkMe(bo);
  assert.equal((await cases.status(bo)).me, null);
  assert.deepEqual(await signIn(bo, "link"), { purpose: "link", me: { login: "ana" } });
});

/** Ana linked, and the workspace connected to these installations. */
async function ready(installations: number[]) {
  const context = setup();
  const signedIn = await context.signIn(ana, "connect");
  assert.ok(signedIn.purpose === "connect");
  for (const installationId of installations) await context.cases.pick(ana, { installationId, pick: signedIn.pick });
  return context;
}

const PR = (repo: string, number: number) => `https://github.com/${repo}/pull/${number}`;

test("PR states: one read-only token per installation, one read per PR, a PR matched by its parts", async () => {
  const { cases, gh } = await ready([10]);
  const sameAsFirst = "https://github.com/Acme/API/pull/1/";
  const urls = [PR("acme/api", 1), PR("acme/web", 2), PR("acme/api", 3), PR("acme/api", 4), sameAsFirst];
  assert.deepEqual(await cases.prStates(1, urls), {
    [PR("acme/api", 1)]: "open",
    [PR("acme/web", 2)]: "draft",
    [PR("acme/api", 3)]: "merged",
    [PR("acme/api", 4)]: "closed",
    [sameAsFirst]: "open",
  });
  assert.deepEqual(gh.lookups, ["acme/api", "acme/web"]);
  assert.deepEqual(gh.tokens, [{ installationId: 10, names: ["api", "web"], permissions: PR_READ_PERMISSIONS }]);
  assert.deepEqual(gh.reads, ["acme/api#1", "acme/web#2", "acme/api#3", "acme/api#4"]);
});

test("PR states: only through an installation linked to the workspace; anything else is unknown", async () => {
  const { cases, gh } = await ready([10]);
  const urls = [
    PR("acme/api", 9), // no such PR
    PR("tools/cli", 5), // installed on tools, which is not connected to workspace 1
    PR("octocat/hello-world", 1), // not installed
    "https://gitlab.com/acme/api/-/merge_requests/1",
    "https://github.com/acme/api/issues/1",
  ];
  assert.deepEqual(await cases.prStates(1, urls), Object.fromEntries(urls.map((url) => [url, "unknown"])));
  assert.deepEqual(gh.reads, ["acme/api#9"]);
  // Workspace 2 has no installation: GitHub is not asked at all.
  gh.lookups.length = 0;
  assert.deepEqual(await cases.prStates(2, [PR("acme/api", 1)]), { [PR("acme/api", 1)]: "unknown" });
  assert.deepEqual(gh.lookups, []);
  // The installation is gone on GitHub: no token, so nothing is read.
  gh.gone = true;
  gh.reads.length = 0;
  assert.deepEqual(await cases.prStates(1, [PR("acme/api", 1)]), { [PR("acme/api", 1)]: "unknown" });
  assert.deepEqual(gh.reads, []);
});

test("PR states: when GitHub does not answer, the PRs not read yet are unanswered", async () => {
  const { cases, gh } = await ready([10, 20]);
  gh.down = 503;
  assert.deepEqual(await cases.prStates(1, [PR("acme/api", 1), PR("tools/cli", 5)]), {
    [PR("acme/api", 1)]: "unanswered",
    [PR("tools/cli", 5)]: "unanswered",
  });
  // One read fails: the reads of that installation stop there; another installation still reads.
  gh.down = undefined;
  gh.pullDown = "acme/api#3";
  assert.deepEqual(await cases.prStates(1, [PR("acme/api", 1), PR("acme/api", 3), PR("acme/web", 2), PR("tools/cli", 5)]), {
    [PR("acme/api", 1)]: "open",
    [PR("acme/api", 3)]: "unanswered",
    [PR("acme/web", 2)]: "unanswered",
    [PR("tools/cli", 5)]: "open",
  });
});

test("sign-in: who GitHub says the person is, a refused code, and GitHub out of reach", async () => {
  const { cases, gh } = setup();
  assert.deepEqual(await cases.signIn.person("code-ana"), { id: ANA.id, login: "ana", name: "Ana", emails: [] });
  assert.equal(await cases.signIn.person("used"), "refused");
  gh.down = 502;
  assert.equal(await cases.signIn.person("code-ana"), "unreachable");
});

test("sign-in: the humans who linked a GitHub account", async () => {
  const { cases, signIn } = setup();
  await signIn(ana, "link");
  await signIn(bo, "link");
  assert.deepEqual(await cases.signIn.linkedHumans(ANA.id), [1, 2]);
  assert.deepEqual(await cases.signIn.linkedHumans(12345), []);
});

test("merge workflows use only this workspace's installation, live merged state and merge SHA", async () => {
  const { cases, store, gh } = setup();
  const merged = "https://github.com/acme/api/pull/3";
  const alias = merged.toUpperCase() + "/";
  const open = "https://github.com/acme/api/pull/1";
  const foreign = "https://github.com/tools/cli/pull/5";
  const urls = [merged, alias, open, foreign];
  assert.equal((await cases.mergeRuns(1, urls)).state, "no_installation");
  assert.deepEqual(gh.lookups, []);
  await store.link(1, { id: 10, account: "acme" });
  await store.link(2, { id: 20, account: "tools" });
  gh.pulls.get("acme/api#3")!.mergeSha = "a".repeat(40);
  gh.pulls.get("acme/api#1")!.mergeSha = "b".repeat(40);
  const result = await cases.mergeRuns(1, urls);
  assert.equal(result.state, "ready");
  assert.deepEqual(result.byUrl[alias], { state: "merged", mergeSha: "a".repeat(40), workflows: [] });
  assert.deepEqual(result.byUrl[merged], result.byUrl[alias]);
  assert.deepEqual(result.byUrl[open], { state: "open" });
  assert.match(result.byUrl[foreign]!.note!, /No GitHub installation of this workspace/);
  assert.deepEqual(gh.reads, ["acme/api#3", "acme/api#1"]);
  assert.deepEqual(gh.workflowReads, [{ repo: "acme/api", sha: "a".repeat(40) }]);
  assert.deepEqual(gh.tokens, [{ installationId: 10, names: ["api"], permissions: { pull_requests: "read", actions: "read" } }]);

  gh.actions = false;
  const pending = await cases.mergeRuns(1, urls);
  assert.match(pending.byUrl[merged]!.note!, /acme must accept ACE's new permission/);
  assert.deepEqual(pending.byUrl[open], { state: "open" });
  assert.deepEqual(gh.tokens.at(-1), { installationId: 10, names: ["api"], permissions: PR_READ_PERMISSIONS });
  assert.equal(gh.workflowReads.length, 1);
  gh.actions = true;
  delete gh.pulls.get("acme/api#3")!.mergeSha;
  assert.equal((await cases.mergeRuns(1, [merged, open])).byUrl[merged]?.temporary, true);
  assert.equal(gh.workflowReads.length, 1);
  gh.down = 503;
  assert.equal((await cases.mergeRuns(1, [merged])).state, "temporarily_unavailable");
});

test("approval can change before token issue; recheck the installation before falling back", async () => {
  const { cases, app, store, gh } = setup();
  await store.link(1, { id: 10, account: "acme" });
  const url = "https://github.com/acme/api/pull/3";
  const mint = app.token;
  app.token = async (id, names, permissions) => {
    if ("actions" in permissions) {
      gh.actions = false;
      throw new GitHubDown(422);
    }
    return mint(id, names, permissions);
  };
  const result = await cases.mergeRuns(1, [url]);
  assert.equal(result.byUrl[url]?.state, "merged");
  assert.match(result.byUrl[url]!.note!, /must accept/);
  assert.deepEqual(gh.lookups, ["acme/api", "acme/api"]);
  assert.deepEqual(gh.tokens, [{ installationId: 10, names: ["api"], permissions: PR_READ_PERMISSIONS }]);
  assert.deepEqual(gh.workflowReads, []);
});

test("a limited request stops further reads in the batch and preserves earlier results", async () => {
  const { cases, app, store, gh } = setup();
  await store.link(1, { id: 10, account: "acme" });
  const urls = [1, 3, 4].map(n => "https://github.com/acme/api/pull/" + n);
  const read = app.pull;
  app.pull = (token, repo, number) => {
    if (number === 3) throw new GitHubDown(403, 75000);
    return read(token, repo, number);
  };
  const result = await cases.mergeRuns(1, urls);
  assert.equal(result.state, "ready");
  assert.equal(result.retryAfterMs, 75000);
  assert.deepEqual(result.byUrl[urls[0]], { state: "open" });
  assert.equal(result.byUrl[urls[2]].temporary, true);
  assert.deepEqual(gh.reads, ["acme/api#1"]);
  assert.equal((await cases.mergeRuns(1, urls.slice(1))).state, "rate_limited");
});

test("review state and conflicts: live open PRs only, one read-only token per repository, an alias reads once", async () => {
  const { cases, store, gh } = setup();
  const open = "https://github.com/acme/api/pull/1";
  const alias = open.toUpperCase() + "/";
  const draft = "https://github.com/acme/web/pull/2";
  const merged = "https://github.com/acme/api/pull/3";
  const closed = "https://github.com/acme/api/pull/4";
  const foreign = "https://github.com/tools/cli/pull/5";
  const urls = [open, alias, draft, merged, closed, foreign];
  assert.deepEqual(await cases.prReviews(1, urls), { state: "no_installation", byUrl: {} });
  assert.deepEqual(gh.lookups, []);
  await store.link(1, { id: 10, account: "acme" });
  await store.link(2, { id: 20, account: "tools" });
  const result = await cases.prReviews(1, urls);
  assert.equal(result.state, "ready");
  assert.deepEqual(result.byUrl[alias], { review: "approved", conflicts: "none", base: "dev" });
  assert.deepEqual(result.byUrl[open], result.byUrl[alias]);
  assert.deepEqual(result.byUrl[draft], { review: "changes_requested", conflicts: "conflicts", base: "main" });
  // A merged or closed PR, and one no linked installation reaches, has no review line.
  for (const url of [merged, closed, foreign]) assert.equal(result.byUrl[url], undefined, url);
  // Every PR is read for its state; only the open ones are read for their reviews.
  assert.deepEqual(gh.reads, ["acme/api#1", "acme/api#3", "acme/api#4", "acme/web#2"]);
  assert.deepEqual(gh.reviewReads, ["acme/api#1", "acme/web#2"]);
  assert.deepEqual(gh.tokens, [
    { installationId: 10, names: ["api"], permissions: PR_READ_PERMISSIONS },
    { installationId: 10, names: ["web"], permissions: PR_READ_PERMISSIONS },
  ]);
  assert.deepEqual(gh.lookups, ["acme/api", "acme/web", "tools/cli"]);
});

test("review state: a PR GitHub still checks shows checking; no review is waiting", async () => {
  const { cases, store, gh } = await ready([10]);
  gh.pulls.get("acme/api#1")!.mergeable = null;
  gh.reviews.set("acme/api#1", []);
  const result = await cases.prReviews(1, ["https://github.com/acme/api/pull/1"]);
  assert.deepEqual(result.byUrl["https://github.com/acme/api/pull/1"], { review: "waiting", conflicts: "checking", base: "dev" });
});

test("review state: a failure on one PR keeps the others, and a batch with no answer says why", async () => {
  const { cases, app, store, gh } = await ready([10]);
  const one = "https://github.com/acme/api/pull/1";
  const two = "https://github.com/acme/web/pull/2";
  gh.reviewsDown = "acme/api#1";
  const partial = await cases.prReviews(1, [one, two]);
  assert.equal(partial.state, "ready");
  assert.equal(partial.byUrl[one], undefined);
  assert.deepEqual(partial.byUrl[two], { review: "changes_requested", conflicts: "conflicts", base: "main" });
  gh.reviewsDown = null;

  // A limit on the second PR stops the batch: the first answer stays, the rest stay out, and the reason comes with it.
  const read = app.pull;
  app.pull = (token, repo, number) => {
    if (number === 2) throw new GitHubDown(403, 75_000);
    return read(token, repo, number);
  };
  const limited = await cases.prReviews(1, [one, two]);
  assert.equal(limited.state, "ready");
  assert.equal(limited.retryAfterMs, 75_000);
  assert.deepEqual(limited.byUrl[one], { review: "approved", conflicts: "none", base: "dev" });
  assert.equal(limited.byUrl[two], undefined);
  assert.deepEqual(await cases.prReviews(1, [two]), { state: "rate_limited", byUrl: {}, retryAfterMs: 75_000 });
  app.pull = read;

  gh.down = 503;
  assert.deepEqual(await cases.prReviews(1, [one]), { state: "temporarily_unavailable", byUrl: {} });
});

test("review state: only a linked installation reaches a PR; a workspace with none asks GitHub nothing", async () => {
  const { cases, store, gh } = await ready([10]);
  const foreign = "https://github.com/tools/cli/pull/5";
  assert.deepEqual(await cases.prReviews(1, [foreign]), { state: "ready", byUrl: {} });
  assert.deepEqual(gh.lookups, ["tools/cli"]);
  assert.deepEqual(gh.tokens, []);
  assert.deepEqual(await cases.prReviews(1, ["https://gitlab.com/acme/api/-/merge_requests/1"]), { state: "ready", byUrl: {} });
  // Linked installation, but GitHub no longer gives a token: nothing is read.
  gh.gone = true;
  assert.deepEqual(await cases.prReviews(1, ["https://github.com/acme/api/pull/1"]), { state: "ready", byUrl: {} });
  assert.deepEqual(gh.reads, []);
  assert.equal((await store.list(1)).length, 1);
});

test("steps 27 and 29 still read an answer that has only their old fields", async () => {
  const { cases, gh } = await ready([10]);
  // GitHub answers these calls without the two review fields; what steps 27 and 29 read is unchanged.
  for (const pull of gh.pulls.values()) {
    delete pull.base;
    delete pull.mergeable;
  }
  gh.pulls.get("acme/api#3")!.mergeSha = "a".repeat(40);
  const urls = [PR("acme/api", 1), PR("acme/web", 2), PR("acme/api", 3), PR("acme/api", 4)];
  assert.deepEqual(await cases.prStates(1, urls), {
    [PR("acme/api", 1)]: "open",
    [PR("acme/web", 2)]: "draft",
    [PR("acme/api", 3)]: "merged",
    [PR("acme/api", 4)]: "closed",
  });
  const work = await cases.mergeRuns(1, [PR("acme/api", 3), PR("acme/api", 1)]);
  assert.equal(work.state, "ready");
  // Assert only the values this regression owns: the internal model may legitimately carry more
  // (step 30 adds its merge commit, for example).
  assert.equal(work.byUrl[PR("acme/api", 3)]?.state, "merged");
  assert.deepEqual(work.byUrl[PR("acme/api", 3)]?.workflows, []);
  assert.equal(work.byUrl[PR("acme/api", 1)]?.state, "open");
  assert.equal(work.byUrl[PR("acme/api", 1)]?.workflows, undefined);
  // The review line has no facts to draw, so every PR is left out and nothing is reported as a failure.
  const review = await cases.prReviews(1, urls);
  assert.equal(review.state, "ready");
  assert.deepEqual(review.byUrl, {});
});

test("review: a PR whose answer lacks the review fields gets no line, and its siblings keep theirs", async () => {
  const { cases, gh } = await ready([10]);
  const one = PR("acme/api", 1);
  const two = PR("acme/web", 2);
  delete gh.pulls.get("acme/web#2")!.base;
  const result = await cases.prReviews(1, [one, two]);
  assert.equal(result.state, "ready");
  assert.deepEqual(result.byUrl[one], { review: "approved", conflicts: "none", base: "dev" });
  assert.equal(result.byUrl[two], undefined);
  // No review read is spent on the PR that can not show a line.
  assert.deepEqual(gh.reviewReads, ["acme/api#1"]);
});
