import assert from "node:assert/strict";
import { test } from "node:test";
import type { Project } from "../domain/project.js";
import { planningServer, postgresTest } from "./testing/planning-server.js";

test("current and historical project keys only resolve links to their own cards for workspace members", postgresTest, async (t) => {
  const { db, expect, mario, other, outsider, peer, request, w } = await planningServer(t);
  const create = (name: string, workspace = w) =>
    expect<Project>(201, request("POST", "/projects", { name }, mario.cookie, workspace));
  const [one, two] = await Promise.all([create("Product team"), create("Product team")]);
  const elsewhere = await create("Product team", other);
  assert.notEqual(one.key, two.key);
  assert.ok([one.key, two.key].includes(elsewhere.key));
  const card = await expect<{ id: number }>(201, request("POST", `/projects/${one.id}/cards`, { title: "Saved card" }));
  const patch = (project: Project, changes: object, cookie = peer.cookie) =>
    request("PATCH", `/projects/${project.id}`, changes, cookie);
  const resolve = (query: string, cookie = peer.cookie, workspace = w) =>
    request("GET", `/project-link?${query}`, undefined, cookie, workspace);

  assert.equal((await expect<Project>(200, patch(one, { name: "Renamed project" }))).key, one.key);
  assert.equal((await expect<Project>(200, patch(one, { key: "next" }))).key, "NEXT");
  const expected = { projectId: one.id, key: "NEXT", cardId: card.id };
  const oldCard = `${one.key}-${String(card.id).padStart(3, "0")}`;
  assert.deepEqual(await expect(200, resolve(`key=${one.key.toLowerCase()}&cardRef=${oldCard.toLowerCase()}`)), expected);
  assert.deepEqual(await expect(200, resolve(`key=NEXT&cardRef=${oldCard}`)), expected);
  assert.deepEqual(await expect(200, resolve(`cardId=${card.id}`)), expected);
  assert.deepEqual(await expect(200, resolve(`projectId=${one.id}`)), { projectId: one.id, key: "NEXT" });
  await expect(404, resolve(`key=${two.key}&cardRef=${two.key}-${card.id}`));
  await expect(404, resolve(`key=NEXT&cardRef=${two.key}-${card.id}`));
  await expect(404, resolve(`cardId=${card.id}`, mario.cookie, other));
  await expect(404, resolve(`cardId=${card.id}`, outsider.cookie));
  await expect(401, resolve(`cardId=${card.id}`, ""));
  await expect(409, patch(two, { key: one.key, name: "Would overwrite" }));
  await expect(409, patch(one, { key: one.key }));
  assert.equal((await expect<Project[]>(200, request("GET", "/projects"))).find((project) => project.id === two.id)?.name, two.name);

  await db.query("DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2", [w, peer.user]);
  await expect(404, resolve(`cardId=${card.id}`));
});
