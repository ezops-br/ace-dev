// Each case owns a fresh schema. ACE_PRE_G3_BACKEND also exercises upgrade and rollback with the original binary.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { cryptoSecrets } from "../../identity/adapters/crypto-secrets.js";
import { postgresIdentityStore } from "../../identity/adapters/postgres-identity-store.js";
import { identity } from "../../identity/application/identity.js";
import type { IdentityStore, Mailer } from "../../identity/application/ports.js";
import { signUp } from "../../identity/application/sign-up.js";
import { providerSignIn } from "../../identity/application/sign-in.js";
import { apiHandler } from "../../identity/entrypoints/http.js";
import { memoryLog } from "../../log/domain/memory-log.js";
import { loggedRequests } from "../../log/entrypoints/http.js";

const port = Number(process.env.ACE_FIRST_LOGIN_PORT ?? 3153);
const url = `http://127.0.0.1:${port}`;
const database = process.env.ACE_TEST_DATABASE_URL;
const postgres = { skip: !database && "Supply a disposable PostgreSQL URL." };
const backend = resolve(import.meta.dirname, "../../..");
const password = "fixture-password";
const ownerEmail = "owner@example.invalid";
const now = () => new Date();

async function fixture(t: TestContext, source = backend) {
  const address = new URL(database!);
  const admin = new Pool({ connectionString: address.href });
  const schema = "first_login_" + randomUUID().replaceAll("-", "");
  await admin.query("CREATE SCHEMA " + schema);
  address.searchParams.set("options", "-c search_path=" + schema);
  const pool = new Pool({ connectionString: address.href });
  t.after(async () => {
    await pool.end();
    try { await admin.query("DROP SCHEMA " + schema + " CASCADE"); }
    finally { await admin.end(); }
  });
  const env = { PATH: process.env.PATH, DATABASE_URL: address.href, PORT: String(port) };
  function migrate(cwd: string) {
    return execFileSync(process.execPath, ["--import", "tsx", "src/migrate.ts"], { cwd, env, encoding: "utf8" });
  }
  migrate(source);
  assert.match(migrate(source), /No migration to apply/);
  const store = postgresIdentityStore(pool);
  const log = memoryLog();
  const app = identity(store, cryptoSecrets, now, null, log);
  const owner = await app.seed({ workspace: "Team", human: { name: "Owner", email: ownerEmail }, agent: "Local agent" });
  assert.ok(owner);
  assert.equal((await pool.query("SELECT 1 FROM default_agents")).rowCount, 1);

  async function running<T>(cwd: string, exercise: () => Promise<T>) {
    const server = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], { cwd, env, stdio: ["ignore", "pipe", "ignore"] });
    const closed = once(server, "close");
    // Wait for this child's listen event. An occupied port must not direct requests to another app.
    const listening = new Promise<void>((ready, reject) => {
      let output = "";
      server.stdout.on("data", (chunk) => {
        output += chunk.toString();
        if (output.includes("The server listens")) {
          server.stdout.removeAllListeners("data");
          ready();
        }
      });
      server.once("close", () => reject(new Error("Fixture server exited before listening")));
    });
    const timer = new AbortController();
    try {
      await Promise.race([listening, delay(20000, undefined, { signal: timer.signal }).then(() => { throw Error("Fixture server startup timed out"); })]);
      assert.equal((await fetch(url + "/ready")).status, 200);
      return await exercise();
    } finally {
      timer.abort();
      server.kill();
      await closed;
    }
  }
  return { pool, store, owner, migrate, running };
}

async function withIdentity<T>(store: IdentityStore, mail: Mailer, exercise: () => Promise<T>) {
  const log = memoryLog();
  const app = identity(store, cryptoSecrets, now, null, log);
  const accounts = signUp(store, cryptoSecrets, mail, now, true, log);
  const social = providerSignIn(store, cryptoSecrets, now, true, null, null, log);
  const api = apiHandler(app, accounts, social, url, [], [], async () => {}, async () => {}, log);
  const server = createServer(loggedRequests(log, api));
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  try {
    return await exercise();
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
}

async function request(path: string, cookie = "", body?: object) {
  return fetch(url + "/api" + path, {
    method: body ? "POST" : "GET", headers: { cookie, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function session(response: Response) {
  assert.equal(response.status, 204);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  return cookie;
}

type Me = {
  user: { id: number; hasPassword: boolean };
  workspaces: { id: number; name: string; slug: string; role: string }[];
  signupDemo?: { projectId: number; workspaceId: number };
};

async function enter(email: string, pass = password) {
  const cookie = await session(await request("/login", "", { email, password: pass }));
  const response = await request("/me", cookie);
  assert.equal(response.status, 200);
  return { cookie, me: await response.json() as Me };
}

async function invite(team: number, cookie: string, name: string) {
  const email = name + "@example.invalid";
  const response = await request(`/workspaces/${team}/people`, cookie, { name, email, password });
  assert.equal(response.status, 201);
  const { person, created } = await response.json();
  assert.equal(created, true);
  return { id: person.id as number, email };
}

function teamOnly(me: Me, id: number, team: number) {
  assert.equal(me.user.id, id);
  assert.equal("signupDemo" in me, false);
  assert.deepEqual(me.workspaces, [{ id: team, name: "Team", slug: "team", role: "member" }]);
}

async function counts(pool: Pool) {
  return (await pool.query(`SELECT (SELECT count(*)::int FROM workspaces) AS workspaces,
    (SELECT count(*)::int FROM signup_demos) AS demos, (SELECT count(*)::int FROM projects) AS projects,
    (SELECT count(*)::int FROM cards) AS cards`)).rows[0];
}

test("a fresh invite enters only the team on both password logins", postgres, async (t) => {
  const f = await fixture(t);
  const { person, owner, team } = await f.running(backend, async () => {
    const owner = await enter(ownerEmail, f.owner.password);
    const team = owner.me.workspaces[0].id;
    const person = await invite(team, owner.cookie, "fresh");
    assert.deepEqual(await counts(f.pool), { workspaces: 1, demos: 0, projects: 0, cards: 0 });
    for (let i = 0; i < 2; i++) teamOnly((await enter(person.email)).me, person.id, team);
    assert.deepEqual(await counts(f.pool), { workspaces: 1, demos: 0, projects: 0, cards: 0 });
    return { person, owner, team };
  });

  // A confirmed person removed from their only team gets an empty workspace only on link use.
  let secret: string | undefined;
  await withIdentity(f.store, { sendPasswordLink: async (_, value) => { secret = value; } }, async () => {
    const removed = await fetch(`${url}/api/workspaces/${team}/people/${person.id}`, {
      method: "DELETE", headers: { cookie: owner.cookie },
    });
    assert.equal(removed.status, 204);
    assert.deepEqual((await enter(person.email)).me.workspaces, []);
    assert.equal((await request("/password-link", "", { email: person.email })).status, 204);
    assert.ok(secret);
    const use = () => request("/password-link/use", "", { secret, password });
    const cookie = await session(await use());
    assert.equal((await (await use()).json()).code, "link_used");
    const response = await request("/me", cookie);
    assert.equal(response.status, 200);
    const me = await response.json() as Me;
    assert.equal(me.user.id, person.id);
    assert.deepEqual(me.workspaces.map(w => w.role), ["owner"]);
    assert.deepEqual(await counts(f.pool), { workspaces: 2, demos: 0, projects: 0, cards: 0 });
  });
});

test("an upgrade preserves pending and completed receipts and access to historical cards", postgres, async (t) => {
  const old = process.env.ACE_PRE_G3_BACKEND;
  const f = await fixture(t, old);
  const prepare = async () => {
    const owner = await enter(ownerEmail, f.owner.password);
    const team = owner.me.workspaces[0].id;
    const pending = await invite(team, owner.cookie, "pending");
    const completed = await invite(team, owner.cookie, "completed");
    const { me } = await enter(completed.email);
    assert.ok(me.signupDemo);
    const { projectId: project, workspaceId: workspace } = me.signupDemo;
    const choice = await request(`/workspaces/${team}/default-agent`, owner.cookie);
    assert.equal(choice.status, 200);
    const defaultAgent = await choice.json();
    assert.ok(defaultAgent.defaultAgentId);
    return { team, pending, completed, project, workspace, memberships: me.workspaces, defaultAgent };
  };
  // CI needs only the historical receipt contract. A test writer supplies an ordinary project and card.
  // The two-binary run instead creates the complete eleven-card board with the original writer.
  const historicalStore = postgresIdentityStore(f.pool, async (client, workspaceId) => {
    const { rows: [project] } = await client.query("INSERT INTO projects (workspace_id,name) VALUES ($1,'Historical board') RETURNING id", [workspaceId]);
    const { rows: [card] } = await client.query("INSERT INTO cards (project_id,title,status) VALUES ($1,'Existing card','todo') RETURNING id", [project.id]);
    return { projectId: project.id, version: 1, cardIds: { first: card.id } };
  });
  const { team, pending, completed, project, workspace, memberships, defaultAgent } = old
    ? await f.running(old, prepare)
    : await withIdentity(historicalStore, { sendPasswordLink: async () => {} }, prepare);
  const receipts = async () => (await f.pool.query("SELECT * FROM signup_demos ORDER BY user_id")).rows;
  const before = await receipts();
  assert.equal(before.length, 2);
  assert.deepEqual(before[0], { user_id: pending.id, template_version: null, project_id: null, card_ids: {} });
  assert.equal(before[1].user_id, completed.id);
  assert.equal(before[1].project_id, project);
  const historical = (await f.pool.query("SELECT id,title FROM cards WHERE project_id=$1 ORDER BY id", [project])).rows;
  assert.equal(historical.length, old ? 11 : 1);
  const totals = await counts(f.pool);
  f.migrate(backend);
  const fresh = await f.running(backend, async () => {
    const both = await Promise.all([enter(pending.email), enter(pending.email)]);
    assert.ok(both[0].cookie !== both[1].cookie);
    for (const { me } of [...both, await enter(pending.email)]) teamOnly(me, pending.id, team);
    const { cookie, me } = await enter(completed.email);
    assert.equal(me.user.id, completed.id);
    assert.equal("signupDemo" in me, false);
    assert.deepEqual(me.workspaces, memberships);
    const owner = await enter(ownerEmail, f.owner.password);
    const choice = await request(`/workspaces/${team}/default-agent`, owner.cookie);
    assert.equal(choice.status, 200);
    assert.deepEqual(await choice.json(), defaultAgent);
    const path = `/workspaces/${workspace}/projects/${project}`;
    const cards = await request(path + "/cards", cookie);
    assert.equal(cards.status, 200);
    const shown = (await cards.json() as { id: number; title: string }[]).map(({ id, title }) => ({ id, title }));
    assert.deepEqual(shown.sort((a, b) => a.id - b.id), historical);
    assert.equal((await request(path + "/signup-demo", cookie)).status, 404);
    assert.equal((await request(path + "/cards", both[0].cookie)).status, 404);
    return invite(team, owner.cookie, "postcut");
  });
  assert.deepEqual(await receipts(), before);
  assert.deepEqual(await counts(f.pool), totals);
  if (old) {
    assert.match(f.migrate(old), /No migration to apply/);
    await f.running(old, async () => {
      teamOnly((await enter(fresh.email)).me, fresh.id, team);
      const reopened = (await enter(pending.email)).me.signupDemo;
      assert.ok(reopened);
      assert.deepEqual((await enter(pending.email)).me.signupDemo, reopened);
      const saved = await receipts();
      assert.equal(saved.length, 2);
      assert.deepEqual(saved[1], before[1]);
      assert.equal(saved[0].project_id, reopened.projectId);
      assert.deepEqual(await counts(f.pool), { workspaces: 3, demos: 2, projects: 2, cards: 22 });
      const back = await enter(completed.email);
      const cards = await request(`/workspaces/${workspace}/projects/${project}/cards`, back.cookie);
      assert.equal(cards.status, 200);
      const shown = (await cards.json() as { id: number; title: string }[]).map(({ id, title }) => ({ id, title }));
      assert.deepEqual(shown.sort((a, b) => a.id - b.id), historical);
      const owner = await enter(ownerEmail, f.owner.password);
      const choice = await request(`/workspaces/${team}/default-agent`, owner.cookie);
      assert.equal(choice.status, 200);
      assert.deepEqual(await choice.json(), defaultAgent);
    });
  }
});

test("an initially unconfirmed account uses its link once and enters one empty workspace", postgres, async (t) => {
  const f = await fixture(t);
  let secret: string | undefined;
  await withIdentity(f.store, { sendPasswordLink: async (_, value) => { secret = value; } }, async () => {
    const email = "unconfirmed@example.invalid";
    assert.equal((await request("/sign-up", "", { name: "New", email })).status, 204);
    const { rows: [user] } = await f.pool.query("SELECT id,password_hash IS NULL AS unconfirmed FROM users WHERE email=$1", [email]);
    assert.equal(user.unconfirmed, true);
    assert.equal((await f.pool.query("SELECT 1 FROM workspace_members WHERE user_id=$1", [user.id])).rowCount, 0);
    assert.deepEqual(await counts(f.pool), { workspaces: 1, demos: 0, projects: 0, cards: 0 });
    assert.ok(secret);
    const use = () => request("/password-link/use", "", { secret, password });
    const cookie = await session(await use());
    const reused = await use();
    assert.equal(reused.status, 400);
    assert.equal((await reused.json()).code, "link_used");
    assert.equal(reused.headers.has("set-cookie"), false);
    const response = await request("/me", cookie);
    assert.equal(response.status, 200);
    const me = await response.json() as Me;
    assert.equal(me.user.id, user.id);
    assert.equal(me.user.hasPassword, true);
    assert.equal("signupDemo" in me, false);
    assert.equal(me.workspaces.length, 1);
    assert.equal(me.workspaces[0].role, "owner");
    assert.equal(me.workspaces[0].slug, "new-s-workspace");
    assert.deepEqual(await counts(f.pool), { workspaces: 2, demos: 0, projects: 0, cards: 0 });
  });
});
