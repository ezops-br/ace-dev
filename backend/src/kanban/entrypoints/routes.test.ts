import assert from "node:assert/strict";
import { test } from "node:test";
import type { Caller } from "../../identity/domain/caller.js";
import type { Comments } from "../application/comments.js";
import type { Projects } from "../application/projects.js";
import type { PrChecks } from "../application/prs.js";
import type { Runs } from "../application/runs.js";
import { Forbidden, NotFound } from "../domain/errors.js";
import { PERMISSIONS } from "../domain/permission.js";
import { kanbanRoutes } from "./routes.js";

// No human is refused today, so no browser reaches the 403. A stub use case says no instead.
const refusal = PERMISSIONS.deleteCard.refusal;
const routes = kanbanRoutes(
  {
    remove: async () => Promise.reject(new Forbidden(refusal)),
    read: async () => Promise.reject(new NotFound("Card 1 not found.")),
  } as unknown as Runs,
  {} as Projects,
  {} as Comments,
  {} as PrChecks,
);
const caller: Caller = { userId: 1, name: "Bot", kind: "agent", workspaceId: 7, role: "member", runId: null, computerName: null, computerId: null };
const call = (method: string) =>
  routes
    .find((route) => route.method === method && route.path === "/cards/:id")!
    .handler({ params: { id: "1" }, query: {}, body: undefined }, caller);

test("a forbidden action is 403 with the sentence, and not the 404 of a missing id", async () => {
  assert.deepEqual(await call("DELETE"), { status: 403, body: { error: refusal } });
  assert.deepEqual(await call("GET"), { status: 404, body: { error: "Card 1 not found." } });
});

test("the repositories and the PRs: each route passes the caller's workspace and its input to one use case", async () => {
  const seen: unknown[] = [];
  const found = kanbanRoutes(
    {
      addPr: async (ws: number, _actor: Caller, id: number, url: string) => (seen.push(["addPr", ws, id, url]), "card"),
      removePr: async (ws: number, _actor: Caller, id: number, pr: number) => (seen.push(["removePr", ws, id, pr]), "card"),
    } as unknown as Runs,
    { setRepos: async (ws: number, _actor: Caller, p: number, repos: string[]) => (seen.push(["setRepos", ws, p, repos]), "project") } as unknown as Projects,
    {} as Comments,
    {} as PrChecks,
  );
  const ask = (method: string, path: string, params: Record<string, string>, body?: unknown) =>
    found.find((route) => route.method === method && route.path === path)!.handler({ params, query: {}, body }, caller);
  assert.deepEqual(await ask("PUT", "/projects/:p/repos", { p: "2" }, { repos: ["acme/api"] }), { status: 200, body: "project" });
  assert.deepEqual(await ask("POST", "/cards/:id/prs", { id: "1" }, { url: "https://x/pull/1" }), { status: 200, body: "card" });
  assert.deepEqual(await ask("DELETE", "/cards/:id/prs/:pr", { id: "1", pr: "5" }), { status: 200, body: "card" });
  assert.deepEqual(seen, [
    ["setRepos", 7, 2, ["acme/api"]],
    ["addPr", 7, 1, "https://x/pull/1"],
    ["removePr", 7, 1, 5],
  ]);
  assert.equal((await ask("PUT", "/projects/:p/repos", { p: "2" }, { repos: "acme/api" })).status, 400);
  assert.equal((await ask("POST", "/cards/:id/prs", { id: "1" }, {})).status, 400);
  assert.equal((await ask("DELETE", "/cards/:id/prs/:pr", { id: "1", pr: "x" })).status, 400);
});

test("an answer names the text it answers and gives one choice or a text", async () => {
  const seen: unknown[] = [];
  const answer = kanbanRoutes(
    { answer: async (ws: number, _actor: Caller, id: number, to: string, given: unknown) => (seen.push([ws, id, to, given]), "card") } as unknown as Runs,
    {} as Projects,
    {} as Comments,
    {} as PrChecks,
  ).find((route) => route.path === "/cards/:id/answer")!;
  const post = (body: unknown) => answer.handler({ params: { id: "1" }, query: {}, body }, caller);
  assert.deepEqual(await post({ to: "q", choice: 1 }), { status: 200, body: "card" });
  assert.deepEqual(await post({ to: "q", text: "blue" }), { status: 200, body: "card" });
  assert.deepEqual(seen, [[7, 1, "q", { choice: 1 }], [7, 1, "q", { text: "blue" }]]);
  assert.equal((await post({ to: "q" })).status, 400);
  assert.equal((await post({ choice: 1 })).status, 400);
});

test("the two PR checks pass the caller's workspace to one use case each, and are quiet when they read nothing", async () => {
  const seen: unknown[] = [];
  const read = { count: 2 };
  const found = kanbanRoutes(
    {} as Runs,
    {} as Projects,
    {} as Comments,
    {
      project: async (ws: number, p: number) => (seen.push(["project", ws, p]), read.count),
      card: async (ws: number, id: number) => (seen.push(["card", ws, id]), read.count),
    } as PrChecks,
  );
  const post = (path: string, params: Record<string, string>) =>
    found.find((route) => route.method === "POST" && route.path === path)!.handler({ params, query: {}, body: undefined }, caller);
  assert.deepEqual(await post("/projects/:p/prs/check", { p: "2" }), { status: 200, body: { checked: 2 }, quiet: false });
  assert.deepEqual(await post("/cards/:id/prs/check", { id: "1" }), { status: 200, body: { checked: 2 }, quiet: false });
  read.count = 0;
  assert.deepEqual(await post("/cards/:id/prs/check", { id: "1" }), { status: 200, body: { checked: 0 }, quiet: true });
  assert.deepEqual(seen, [["project", 7, 2], ["card", 7, 1], ["card", 7, 1]]);
  assert.equal((await post("/cards/:id/prs/check", { id: "x" })).status, 400);
});

test("the review read passes the caller's workspace and card to one use case", async () => {
  const seen: unknown[] = [];
  const panel = { state: "ready", groups: [{ id: 4, url: "https://github.com/acme/api/pull/1", review: "approved", conflicts: "none", base: "dev" }] };
  const found = kanbanRoutes(
    {} as Runs,
    {} as Projects,
    {} as Comments,
    { review: async (ws: number, id: number) => (seen.push(["review", ws, id]), panel) } as unknown as PrChecks,
  );
  const route = found.find((one) => one.method === "GET" && one.path === "/cards/:id/prs/review")!;
  const get = (params: Record<string, string>) => route.handler({ params, query: {}, body: undefined }, caller);
  assert.deepEqual(await get({ id: "1" }), { status: 200, body: panel });
  assert.deepEqual(seen, [["review", 7, 1]]);
  assert.equal((await get({ id: "x" })).status, 400);
});

test("a new project passes its name and its description, when it has one, to the use case", async () => {
  const seen: unknown[] = [];
  const found = kanbanRoutes(
    {} as Runs,
    { create: async (ws: number, _actor: Caller, name: string, description?: string) => (seen.push([ws, name, description]), "project") } as unknown as Projects,
    {} as Comments,
    {} as PrChecks,
  );
  const post = (body: unknown) =>
    found.find((route) => route.method === "POST" && route.path === "/projects")!.handler({ params: {}, query: {}, body }, caller);
  assert.deepEqual(await post({ name: "P", description: "The billing board." }), { status: 201, body: "project" });
  assert.deepEqual(await post({ name: "Q" }), { status: 201, body: "project" });
  assert.deepEqual(seen, [[7, "P", "The billing board."], [7, "Q", undefined]]);
  assert.equal((await post({ name: "R", description: 5 })).status, 400);
});

test("the description of a project is replaced by one use case with the caller's workspace", async () => {
  const seen: unknown[] = [];
  const found = kanbanRoutes(
    {} as Runs,
    { setDescription: async (ws: number, _actor: Caller, p: number, text: string) => (seen.push([ws, p, text]), "project") } as unknown as Projects,
    {} as Comments,
    {} as PrChecks,
  );
  const put = (params: Record<string, string>, body: unknown) =>
    found.find((route) => route.method === "PUT" && route.path === "/projects/:p/description")!.handler({ params, query: {}, body }, caller);
  assert.deepEqual(await put({ p: "2" }, { description: "About P" }), { status: 200, body: "project" });
  assert.deepEqual(seen, [[7, 2, "About P"]]);
  assert.equal((await put({ p: "2" }, {})).status, 400);
  assert.equal((await put({ p: "2" }, { description: 5 })).status, 400);
});
