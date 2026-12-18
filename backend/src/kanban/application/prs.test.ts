import assert from "node:assert/strict";
import { test } from "node:test";
import { NotFound } from "../domain/errors.js";
import { type PrRead, prKey } from "../domain/pr.js";
import { memoryCardStore, memoryProjectStore } from "./memory-stores.js";
import type { CodeHost } from "./ports.js";
import { prChecks } from "./prs.js";

const WS = 1;
const OTHER_WS = 2;
const API_1 = "https://github.com/acme/api/pull/1";
const API_2 = "https://github.com/acme/api/pull/2";
const WEB_3 = "https://github.com/acme/web/pull/3";

/** A project with two cards: card 1 links API_1 and WEB_3, card 2 links API_2 and API_1 too. */
async function setup(host: "none" | "github" = "github") {
  const clock = { now: new Date("2026-11-23T12:00:00.000Z") };
  const projects = memoryProjectStore();
  const store = memoryCardStore(projects, clock);
  const { id: projectId } = await projects.insert({ workspaceId: WS, name: "P", description: "" });
  const one = await store.insert({ projectId, title: "A", description: "", status: "review" });
  const two = await store.insert({ projectId, title: "B", description: "", status: "done" });
  await store.addPr(one.id, API_1);
  await store.addPr(one.id, WEB_3);
  await store.addPr(two.id, API_2);
  await store.addPr(two.id, API_1);
  const github = {
    words: new Map<string, PrRead>([[API_1, "open"], [API_2, "merged"], [WEB_3, "draft"]]),
    reviews: new Map<string, { review: "approved" | "changes_requested" | "waiting"; conflicts: "none" | "conflicts" | "checking"; base: string }>(),
    reviewPanel: "ready" as "ready" | "no_installation" | "temporarily_unavailable" | "rate_limited",
    asked: [] as { workspaceId: number; urls: string[] }[],
  };
  const codeHost: CodeHost = {
    async mergeRuns(workspaceId, urls) {
      github.asked.push({ workspaceId, urls });
      return { state: "ready", byUrl: Object.fromEntries(urls.map(url => [url, { state: "merged", workflows: [] }])) };
    },
    async prReviews(workspaceId, urls) {
      github.asked.push({ workspaceId, urls });
      return {
        state: github.reviewPanel,
        byUrl: Object.fromEntries(urls.flatMap((url) => {
          const answer = github.reviews.get(url);
          return answer ? [[url, answer] as const] : [];
        })),
      };
    },
    async prStates(workspaceId, urls) {
      github.asked.push({ workspaceId, urls });
      // A real host matches the PR, not the text: the words here are kept by prKey.
      return Object.fromEntries(urls.map((url) => [url, github.words.get(prKey(url)) ?? "unknown"]));
    },
  };
  const checks = prChecks(store, projects, host === "github" ? codeHost : null);
  const words = async (cardId: number) => (await store.find(cardId))!.prs.map(({ url, state }) => [url, state]);
  const later = (seconds: number) => (clock.now = new Date(clock.now.getTime() + seconds * 1000));
  return { checks, github, words, later, projectId, one: one.id, two: two.id, projects, store };
}

test("the board's check reads each due PR of the project once and saves its word", async () => {
  const { checks, github, words, projectId, one, two } = await setup();
  // 4 rows, 3 PRs: one address asked once, though two cards link it.
  assert.equal(await checks.project(WS, projectId), 3);
  assert.deepEqual(github.asked, [{ workspaceId: WS, urls: [API_1, WEB_3, API_2] }]);
  assert.deepEqual(await words(one), [[API_1, "open"], [WEB_3, "draft"]]);
  assert.deepEqual(await words(two), [[API_2, "merged"], [API_1, "open"]]);
});

test("a PR is read at most once a minute, whoever asks: a second tab reads nothing", async () => {
  const { checks, github, words, later, projectId, one, two } = await setup();
  // Card one's check reads API_1 once, and card two's row of API_1 gets the word too.
  assert.equal(await checks.card(WS, one), 2);
  assert.deepEqual(await words(two), [[API_2, null], [API_1, "open"]]);
  assert.equal(await checks.card(WS, one), 0);
  // The board finds only the PR the card page did not read.
  assert.equal(await checks.project(WS, projectId), 1);
  assert.deepEqual(github.asked.map(({ urls }) => urls), [[API_1, WEB_3], [API_2]]);
  later(59);
  assert.equal(await checks.project(WS, projectId), 0);
  later(1);
  // A minute later the open and the draft PRs are read again; the merged one never is.
  assert.equal(await checks.project(WS, projectId), 2);
  assert.deepEqual(github.asked.at(-1)!.urls, [API_1, WEB_3]);
});

test("merged is final: never read again, and never overwritten", async () => {
  const { checks, github, words, later, projectId, two } = await setup();
  await checks.project(WS, projectId);
  github.words.set(API_2, "closed");
  later(3600);
  await checks.card(WS, two);
  assert.deepEqual(await words(two), [[API_2, "merged"], [API_1, "open"]]);
});

test("a PR the host does not reach loses its word; one it did not answer for keeps it", async () => {
  const { checks, github, words, later, one } = await setup();
  await checks.card(WS, one);
  github.words.set(API_1, "unknown");
  github.words.set(WEB_3, "unanswered");
  later(60);
  // No state came back, so the check says 0 and is quiet, but the words are saved.
  assert.equal(await checks.card(WS, one), 0);
  assert.deepEqual(await words(one), [[API_1, null], [WEB_3, "draft"]]);
  // The PR that was not answered waits a minute like the others: the host is not asked again.
  const asked = github.asked.length;
  await checks.card(WS, one);
  assert.equal(github.asked.length, asked);
});

test("a workspace that no installation reaches: the host is asked, no PR gets a state, and the check says 0", async () => {
  const { checks, github, words, projectId, one } = await setup();
  github.words.clear();
  assert.equal(await checks.project(WS, projectId), 0);
  assert.equal(github.asked.length, 1);
  assert.deepEqual(await words(one), [[API_1, null], [WEB_3, null]]);
  // The PRs were claimed all the same: a second tab asks the host nothing.
  assert.equal(await checks.project(WS, projectId), 0);
  assert.equal(github.asked.length, 1);
});

test("a server with no code host reads nothing and keeps the words as they are", async () => {
  const { checks, words, projectId, one } = await setup("none");
  assert.equal(await checks.project(WS, projectId), 0);
  assert.equal(await checks.card(WS, one), 0);
  assert.deepEqual(await words(one), [[API_1, null], [WEB_3, null]]);
});

test("the wall: a project or a card of another workspace is not found, and nothing is read", async () => {
  const { checks, github, projects, projectId, one } = await setup();
  const { id: elsewhere } = await projects.insert({ workspaceId: OTHER_WS, name: "Q", description: "" });
  await assert.rejects(checks.project(OTHER_WS, projectId), new NotFound(`Project ${projectId} not found.`));
  await assert.rejects(checks.card(OTHER_WS, one), new NotFound(`Card ${one} not found.`));
  await assert.rejects(checks.project(WS, elsewhere), new NotFound(`Project ${elsewhere} not found.`));
  await assert.rejects(checks.card(WS, 99), new NotFound("Card 99 not found."));
  assert.deepEqual(github.asked, []);
});

test("one PR on three cards, with case and slash variants, in two projects: three checks in a row, one read", async () => {
  const { checks, github, words, later, projects, store } = await setup();
  const { id: other } = await projects.insert({ workspaceId: WS, name: "Other project", description: "" });
  const WEB_8 = "https://github.com/acme/web/pull/8";
  const WEB_8_SHOUTED = "https://GITHUB.COM/ACME/WEB/pull/8/";
  const cards = [];
  for (const [projectId, url] of [[other, WEB_8], [other, WEB_8], [other, WEB_8_SHOUTED]] as const) {
    const card = await store.insert({ projectId, title: "PR 8", description: "", status: "review" });
    await store.addPr(card.id, url);
    cards.push(card.id);
  }
  // The same PR in another workspace is never claimed nor given a word from this one.
  const { id: elsewhere } = await projects.insert({ workspaceId: OTHER_WS, name: "Q", description: "" });
  const outside = await store.insert({ projectId: elsewhere, title: "PR 8", description: "", status: "todo" });
  await store.addPr(outside.id, WEB_8);
  github.words.set(WEB_8, "open");

  // One PR on three rows: checked counts the PR once.
  assert.equal(await checks.card(WS, cards[0]!), 1);
  assert.equal(await checks.card(WS, cards[1]!), 0);
  assert.equal(await checks.card(WS, cards[2]!), 0);
  assert.deepEqual(github.asked.map(({ urls }) => urls.map(prKey)), [[prKey(WEB_8)]]);
  for (const id of cards) assert.equal((await words(id))[0]![1], "open");
  assert.deepEqual(await words(outside.id), [[WEB_8, null]]);

  // A minute later the three checks again: one read again, and every row gets the new word.
  github.words.set(WEB_8, "closed");
  later(60);
  assert.equal(await checks.card(WS, cards[2]!), 1);
  assert.equal(await checks.card(WS, cards[0]!), 0);
  assert.equal(await checks.card(WS, cards[1]!), 0);
  assert.deepEqual(github.asked.map(({ urls }) => urls.map(prKey)), [[prKey(WEB_8)], [prKey(WEB_8)]]);
  for (const id of cards) assert.equal((await words(id))[0]![1], "closed");
});

test("a new link to a PR already merged on another card takes Merged with no read, and is not counted", async () => {
  const { checks, github, words, projectId, store } = await setup();
  await checks.project(WS, projectId);
  const asked = github.asked.length;
  // API_2 is merged on card two. A new card links it, with another spelling.
  const card = await store.insert({ projectId, title: "Same PR", description: "", status: "todo" });
  await store.addPr(card.id, "https://GITHUB.COM/acme/api/pull/2/");
  assert.equal(await checks.card(WS, card.id), 0);
  assert.deepEqual(await words(card.id), [["https://GITHUB.COM/acme/api/pull/2/", "merged"]]);
  assert.equal(github.asked.length, asked);
});

test("a workflow read checks card visibility first and returns saved link order without updating the board", async () => {
  const { checks, store, projects, github, words, one, projectId } = await setup();
  const before = await words(one);
  await assert.rejects(checks.pipelines(OTHER_WS, one), NotFound);
  await assert.rejects(checks.pipelines(WS, 999), NotFound);
  const empty = await store.insert({ projectId, title: "No links", description: "", status: "todo" });
  assert.deepEqual(await checks.pipelines(WS, empty.id), { state: "ready", groups: [] });
  assert.deepEqual(github.asked, []);
  assert.deepEqual(await prChecks(store, projects, null).pipelines(WS, one), { state: "app_off", groups: [] });
  const result = await checks.pipelines(WS, one);
  assert.deepEqual(result.groups.map(group => group.url), [API_1, WEB_3]);
  assert.deepEqual(github.asked, [{ workspaceId: WS, urls: [API_1, WEB_3] }]);
  assert.deepEqual(await words(one), before);
});

test("a review read checks card visibility first and returns only the PRs the host answered, without saving a word", async () => {
  const { checks, store, projects, github, words, one, projectId } = await setup();
  const before = await words(one);
  await assert.rejects(checks.review(OTHER_WS, one), NotFound);
  await assert.rejects(checks.review(WS, 999), NotFound);
  const empty = await store.insert({ projectId, title: "No links", description: "", status: "todo" });
  assert.deepEqual(await checks.review(WS, empty.id), { state: "ready", groups: [] });
  assert.deepEqual(github.asked, []);
  assert.deepEqual(await prChecks(store, projects, null).review(WS, one), { state: "app_off", groups: [] });
  // One of the two open PRs was read; the other keeps the hint step 29 shows.
  github.reviews.set(API_1, { review: "approved", conflicts: "none", base: "dev" });
  const result = await checks.review(WS, one);
  assert.deepEqual(result, {
    state: "ready",
    groups: [{ id: (await store.find(one))!.prs[0]!.id, url: API_1, review: "approved", conflicts: "none", base: "dev" }],
  });
  assert.deepEqual(github.asked, [{ workspaceId: WS, urls: [API_1, WEB_3] }]);
  assert.deepEqual(await words(one), before);
});

test("a review read that GitHub could not answer keeps every group as it is, with the reason", async () => {
  const { checks, github, words, one } = await setup();
  const before = await words(one);
  for (const state of ["temporarily_unavailable", "rate_limited", "no_installation"] as const) {
    github.reviewPanel = state;
    assert.deepEqual(await checks.review(WS, one), { state, groups: [] });
  }
  assert.deepEqual(await words(one), before);
});

test("a review read skips a PR whose saved word is merged: it can not have an open review line", async () => {
  const { checks, store, github, two } = await setup();
  // Card two links API_2 (not read yet) and API_1. Make API_2 final, as an earlier check would.
  const rows = (await store.find(two))!.prs;
  await store.setPrStates([{ id: rows[0]!.id, state: "merged" }]);
  github.reviews.set(API_1, { review: "approved", conflicts: "none", base: "dev" });
  const result = await checks.review(WS, two);
  assert.deepEqual(result.groups.map(group => group.url), [API_1]);
  assert.deepEqual(github.asked, [{ workspaceId: WS, urls: [API_1] }]);
});
