import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import type { ProjectResult } from "../domain/result.js";
import { planningServer, postgresTest } from "./testing/planning-server.js";

/** The provider fixtures and the server's GitHub App, with `key` as the App's private key. */
const providers = (key: string) => ({
  NODE_OPTIONS: "--import ./test-support/result-providers.mjs",
  GITHUB_APP_SLUG: "local",
  GITHUB_APP_CLIENT_ID: "local",
  GITHUB_APP_CLIENT_SECRET: "fixture",
  GITHUB_APP_PRIVATE_KEY: key,
});

const newKey = () =>
  generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ format: "pem", type: "pkcs8" })
    .toString();

test(
  "project results use authorized provider reads and keep discussions and card creation separate",
  postgresTest,
  async (t) => {
    const fixture = await planningServer(t, providers(newKey()));
    const { db, request, expect, w, other, peer, mario, outsider, counts } = fixture;
    const createProject = async (name: string) =>
      (await expect<{ id: number }>(201, request("POST", "/projects", { name }))).id;
    const project = await createProject("Source"),
      wrong = await createProject("Wrong project");
    await db.query("INSERT INTO project_repos(project_id,repo) VALUES ($1,'acme/app')", [project]);
    await db.query(
      "INSERT INTO github_installations(installation_id,workspace_id,account_login) VALUES(72,$1,'acme')",
      [w],
    );
    const base = "/projects/" + project + "/results",
      url = "https://github.com/acme/app/pull/7";
    const load = () => expect<ProjectResult>(200, request("POST", base + "/pull-request", { url }));
    const pr = await load();
    assert.equal(pr.title, "Repair the invoice filter");
    assert.equal(pr.facts.Review, "changes requested");
    assert.equal(pr.facts.Conflicts, "conflicts");
    assert.equal(pr.facts.Revision, "7".repeat(40));
    assert.equal((await load()).id, pr.id);
    const path = base + "/" + pr.id;
    await expect(404, request("GET", "/projects/" + wrong + "/results/" + pr.id));
    await expect(400, request("POST", "/projects/" + wrong + "/results/pull-request", { url }));
    await expect(404, request("GET", path, undefined, outsider.cookie, other));
    await expect(404, request("GET", path, undefined, outsider.cookie));
    const discuss = (cookie: string) => expect<{ id: number }>(200, request("POST", path + "/discussion", {}, cookie));
    const [a, retry, b] = await Promise.all([discuss(mario.cookie), discuss(mario.cookie), discuss(peer.cookie)]);
    assert.equal(a.id, retry.id);
    assert.notEqual(a.id, b.id);
    const room = await expect<{ result: { context: string }; turns: unknown[] }>(
      200,
      request("GET", "/conversations/" + a.id),
    );
    assert.deepEqual(room.turns, []);
    await expect(400, request("POST", "/conversations/" + a.id + "/plan", { projectId: project, brief: "Draft" }));
    assert.match(room.result.context, /changes requested/);
    await expect(404, request("GET", "/conversations/" + a.id, undefined, peer.cookie));
    assert.equal((await db.query("SELECT count(*)::int AS n FROM planning_requests")).rows[0].n, 0);
    assert.deepEqual(await counts(), { cards: 0, runs: 0 });
    const deploy = (repo: string, root = base) => request("POST", root + "/deployment", { repo });
    await db.query(
      "INSERT INTO project_repos(project_id,repo) VALUES ($1,'acme/empty'),($1,'acme/denied'),($1,'acme/pending')",
      [project],
    );
    const release = (await expect<{ result: ProjectResult }>(200, deploy("acme/app"))).result;
    assert.deepEqual(
      [release.kind, release.facts.Environment, release.facts.Ref, release.status],
      ["deployment", "staging", "v1.2", "success"],
    );
    assert.equal(release.url, "https://api.github.com/repos/acme/app/deployments/88");
    assert.deepEqual(await expect(200, deploy("acme/empty")), { result: null });
    await expect(400, deploy("acme/denied"));
    const pending = await expect<{ result: ProjectResult }>(200, deploy("acme/pending"));
    assert.equal(pending.result.status, "No status reported");
    await expect(400, deploy("acme/app", "/projects/" + wrong + "/results"));
    await expect(
      404,
      request("POST", "/projects/" + wrong + "/results/" + release.id + "/card", {
        title: "Wrong project",
        description: "",
      }),
    );
    await expect(404, request("POST", "/projects/" + wrong + "/results/" + release.id + "/discussion", {}));
    assert.deepEqual(await counts(), { cards: 0, runs: 0 });
    const create = () =>
      expect<{ id: number }>(200, request("POST", path + "/card", { title: "Fix invoice filter", description: url }));
    // Hold the result row until both requests wait for it, so the second one always waits for the
    // card of the first one.
    const hold = await db.connect();
    let both: Promise<[{ id: number }, { id: number }]>;
    try {
      await hold.query("BEGIN");
      await hold.query("SELECT 1 FROM project_results WHERE id=$1 FOR UPDATE", [pr.id]);
      both = Promise.all([create(), create()]);
      for (let tries = 0, waiting = 0; waiting < 2; tries++) {
        assert.ok(tries < 250, "the two card requests never waited for the result row");
        await new Promise((resolve) => setTimeout(resolve, 20));
        waiting = (
          await db.query(
            `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FOR UPDATE OF r%'`,
          )
        ).rows[0].n;
      }
    } finally {
      await hold.query("COMMIT");
      hold.release();
    }
    const [card, again] = await both;
    assert.equal(card.id, again.id);
    assert.deepEqual((await db.query("SELECT url FROM card_prs WHERE card_id=$1", [card.id])).rows, [{ url }]);
    assert.deepEqual(await counts(), { cards: 1, runs: 0 });
    assert.deepEqual((await db.query("SELECT status,assignee_id FROM cards WHERE id=$1", [card.id])).rows[0], {
      status: "todo",
      assignee_id: null,
    });
    await fixture.restart();
    assert.equal((await expect<ProjectResult>(200, request("GET", path, undefined, peer.cookie))).cardId, card.id);
    await expect(204, request("DELETE", "/cards/" + card.id));
    assert.equal((await expect<ProjectResult>(200, request("GET", path))).cardDeleted, true);
    await expect(400, request("POST", path + "/card", { title: "Replay", description: "" }));
    assert.deepEqual(await counts(), { cards: 0, runs: 0 });
  },
);
