import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { draftScope, type GuestPlanLink, type Plan } from "../domain/planning.js";
import { planningServer, postgresTest, turn } from "./testing/planning-server.js";

test("a creator can issue and revoke a frozen seven-day guest link", postgresTest, async (t) => {
  const fixture = await planningServer(t);
  const { request, expect, peer, outsider, db } = fixture;
  const project = await expect<{ id: number }>(201, request("POST", "/projects", { name: "Sharing" }));
  const rooms = `/projects/${project.id}/plans`;
  const first = await expect<Plan>(201, request("POST", rooms, { ...turn("Agreed brief"), shareScope: true }));
  const room = rooms + "/" + first.id;
  const manage = room + "/guest-link";
  const build = { key: randomUUID(), title: "Build", description: "Implement the change" };
  const phase = { id: randomUUID(), label: "Delivery" };
  const scope = { ...draftScope(first), title: "Review scope", phases: [phase], tasks: [
    build, { key: randomUUID(), title: "Verify", description: "Run acceptance", phaseId: phase.id, dependsOn: [build.key] },
  ] };
  const reviewed = await expect<Plan>(200, request("PATCH", room, { revision: first.revision, ...scope }));
  await expect(200, request("POST", room + "/turns", { ...turn("PRIVATE_COMMENT"), kind: "chat" }));
  const create = () => request("POST", manage, { revision: reviewed.revision });
  await expect(403, request("POST", manage, { revision: reviewed.revision }, peer.cookie));
  await expect(404, request("GET", manage, undefined, outsider.cookie));
  await expect(401, request("GET", manage, undefined, ""));
  const [a, b] = await Promise.all([expect<GuestPlanLink>(200, create()), expect<GuestPlanLink>(200, create())]);
  assert.deepEqual(a, b);
  assert.ok(Math.abs(new Date(a.expiresAt).getTime() - Date.now() - 7 * 86400_000) < 10_000);
  assert.deepEqual(await expect(200, request("GET", manage)), a);
  await expect(403, request("GET", manage, undefined, peer.cookie));
  await expect(403, request("DELETE", manage, { token: a.token }, peer.cookie));
  const guest = (token: string, method = "GET") => fetch(fixture.url + "/api/guest/plan", {
    method, headers: { authorization: "Bearer " + token },
  });
  const snapshot = { ...draftScope(reviewed), revision: reviewed.revision, brief: reviewed.brief };
  assert.deepEqual(await expect(200, guest(a.token)), snapshot);
  await expect(404, guest(randomUUID()));
  await expect(404, guest(a.token, "POST"));
  const edited = await expect<Plan>(200, request("PATCH", room, { ...scope, revision: reviewed.revision, title: "Next draft" }));
  await fixture.restart();
  assert.deepEqual(await expect(200, guest(a.token)), snapshot);
  await expect(409, create());
  await expect(409, request("POST", manage, { revision: edited.revision }));
  await expect(204, request("DELETE", manage, { token: a.token }));
  await expect(404, guest(a.token));
  const newLink = await expect<GuestPlanLink>(200, request("POST", manage, { revision: edited.revision }));
  await expect(204, request("DELETE", manage, { token: a.token }));
  assert.equal((await expect<{ title: string }>(200, guest(newLink.token))).title, "Next draft");
  await db.query("UPDATE planning_guest_links SET expires_at = now() WHERE plan_id=$1", [first.id]);
  await expect(404, guest(newLink.token));
  assert.equal(await expect(200, request("GET", manage)), null);
  const replacement = await expect<GuestPlanLink>(200, request("POST", manage, { revision: edited.revision }));
  assert.notEqual(replacement.token, newLink.token);
  assert.deepEqual(await fixture.counts(), { cards: 0, runs: 0 });
});
