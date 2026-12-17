import assert from "node:assert/strict";
import { test } from "node:test";
import { Forbidden, Invalid, NotFound } from "../domain/errors.js";
import type { Actor } from "../domain/permission.js";
import { memoryProjectStore } from "./memory-stores.js";
import { projects } from "./projects.js";

const owner: Actor = { userId: 1, kind: "human", role: "owner" };
const member: Actor = { userId: 2, kind: "human", role: "member" };
const agent: Actor = { userId: 3, kind: "agent", role: "member" };

test("create returns the project in the caller workspace, with no repository", async () => {
  assert.deepEqual(await projects(memoryProjectStore()).create(7, owner, "P"), {
    id: 1,
    workspaceId: 7,
    name: "P",
    key: "PXX",
    description: "",
    repos: [],
  });
});

test("create keeps the description, trimmed; a description that is too long is refused and nothing is saved", async () => {
  const uc = projects(memoryProjectStore());
  assert.equal((await uc.create(7, owner, "P", "  The billing board. ")).description, "The billing board.");
  await assert.rejects(uc.create(7, owner, "Q", "x".repeat(501)), Invalid);
  assert.deepEqual((await uc.list(7)).map((p) => p.name), ["P"]);
});

const reposRefusal = new Forbidden("Only an owner of the workspace can choose the repositories of a project.");

test("an owner replaces the repositories of a project; list shows them", async () => {
  const uc = projects(memoryProjectStore());
  const { id } = await uc.create(7, owner, "P");
  const saved = await uc.setRepos(7, owner, id, ["acme/web", "https://github.com/Acme/API.git"]);
  assert.deepEqual(saved, { id, workspaceId: 7, name: "P", key: "PXX", description: "", repos: ["acme/api", "acme/web"] });
  assert.deepEqual((await uc.setRepos(7, owner, id, ["acme/web"])).repos, ["acme/web"]);
  assert.deepEqual((await uc.list(7))[0]!.repos, ["acme/web"]);
  assert.deepEqual((await uc.setRepos(7, owner, id, [])).repos, []);
});

test("a repository can be in two projects of one workspace", async () => {
  const uc = projects(memoryProjectStore());
  const one = await uc.create(7, owner, "A");
  const two = await uc.create(7, owner, "B");
  await uc.setRepos(7, owner, one.id, ["acme/api"]);
  await uc.setRepos(7, owner, two.id, ["acme/api"]);
  assert.deepEqual((await uc.list(7)).map((p) => p.repos), [["acme/api"], ["acme/api"]]);
});

test("a member and an agent may not choose the repositories, and a bad list is refused; nothing is saved", async () => {
  const uc = projects(memoryProjectStore());
  const { id } = await uc.create(7, owner, "P");
  await uc.setRepos(7, owner, id, ["acme/api"]);
  await assert.rejects(uc.setRepos(7, member, id, ["acme/web"]), reposRefusal);
  await assert.rejects(uc.setRepos(7, agent, id, ["acme/web"]), reposRefusal);
  await assert.rejects(uc.setRepos(7, owner, id, ["acme"]), new Invalid("acme is not a repository: write it as owner/name."));
  await assert.rejects(
    uc.setRepos(7, owner, id, ["acme/api", "tools/api"]),
    new Invalid("Two repositories of one project need different names: acme/api and tools/api."),
  );
  assert.deepEqual((await uc.list(7))[0]!.repos, ["acme/api"]);
});

test("the wall comes first: the repositories of a project of another workspace look missing", async () => {
  const uc = projects(memoryProjectStore());
  const { id } = await uc.create(7, owner, "P");
  await assert.rejects(uc.setRepos(8, owner, id, ["acme/api"]), new NotFound(`Project ${id} not found.`));
  await assert.rejects(uc.setRepos(8, member, id, ["acme/api"]), new NotFound(`Project ${id} not found.`));
  await assert.rejects(uc.setRepos(7, owner, 99, ["acme/api"]), new NotFound("Project 99 not found."));
  assert.deepEqual((await uc.list(7))[0]!.repos, []);
});

test("create rejects an empty or blank name", async () => {
  const uc = projects(memoryProjectStore());
  await assert.rejects(uc.create(7, owner, ""), /Name must not be empty/);
  await assert.rejects(uc.create(7, owner, "  "), /Name must not be empty/);
  assert.deepEqual(await uc.list(7), []);
});

test("the wall: list returns only the projects of the caller workspace", async () => {
  const uc = projects(memoryProjectStore());
  await uc.create(7, owner, "A");
  await uc.create(8, owner, "B");
  await uc.create(7, owner, "C");
  assert.deepEqual((await uc.list(7)).map((p) => p.name), ["A", "C"]);
  assert.deepEqual((await uc.list(8)).map((p) => p.name), ["B"]);
  assert.deepEqual(await uc.list(9), []);
});

test("a human, owner or member, may create a project; an agent may not; every caller may list", async () => {
  const uc = projects(memoryProjectStore());
  await uc.create(7, owner, "A");
  await uc.create(7, member, "B");
  await assert.rejects(uc.create(7, agent, "C"), new Forbidden("Only a human can create a project."));
  assert.deepEqual((await uc.list(7)).map((p) => p.name), ["A", "B"]);
});

test("a human changes the description of a project; an agent may not; a bad text changes nothing", async () => {
  const uc = projects(memoryProjectStore());
  const { id } = await uc.create(7, owner, "P", "First");
  assert.equal((await uc.setDescription(7, member, id, "  Second  ")).description, "Second");
  assert.equal((await uc.setDescription(7, owner, id, "")).description, "");
  await uc.setDescription(7, owner, id, "Kept");
  const refusal = new Forbidden("Only a human can change the description of a project.");
  await assert.rejects(uc.setDescription(7, agent, id, "Nope"), refusal);
  await assert.rejects(uc.setDescription(7, owner, id, "x".repeat(501)), Invalid);
  assert.equal((await uc.list(7))[0]!.description, "Kept");
});

test("the wall: a project of another workspace is not found when its description is changed", async () => {
  const uc = projects(memoryProjectStore());
  const { id } = await uc.create(7, owner, "P");
  await assert.rejects(uc.setDescription(8, owner, id, "Mine now"), NotFound);
  await assert.rejects(uc.setDescription(7, owner, 99, "Nothing"), NotFound);
  assert.equal((await uc.list(7))[0]!.description, "");
});
