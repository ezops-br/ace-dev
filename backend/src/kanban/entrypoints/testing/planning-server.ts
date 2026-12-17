import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import { Client, Pool } from "pg";

// Supply a local PostgreSQL 16+ maintenance connection; CI supplies its disposable service.
// All migrations and writes run inside a fresh database owned by this test.
const database = process.env.ACE_TEST_DATABASE_URL;
const run = promisify(execFile);
export const turn = (text: string) => ({ text, clientRequestId: randomUUID(), agentId: null, computerId: null });

/** How a server child closed, or null when it still ran after the given milliseconds. */
export type Closing = (ms: number) => Promise<{ code: number | null; signal: NodeJS.Signals | null } | null>;

async function startServer(databaseUrl: string, webOrigin?: string, providerEnv: NodeJS.ProcessEnv = {}, observe?: (closing: Closing) => void) {
  // The server picks its own loopback port and sends it once it is listening; ACE_URL and
  // ACE_WEB_URL default to that address. No port is reserved here and handed over.
  const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    env: {
      PATH: process.env.PATH, DATABASE_URL: databaseUrl, PORT: "0", ...(webOrigin ? { ACE_WEB_URL: webOrigin } : {}), ...providerEnv,
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let output = "";
  const record = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-16000);
  };
  child.stdout!.on("data", record);
  child.stderr!.on("data", record);
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once("close", (code, signal) => resolve({ code, signal })));
  const closing: Closing = (ms) => Promise.race([closed, delay(ms, null, { ref: false })]);
  observe?.(closing);
  const stop = async () => {
    child.kill();
    if (await closing(5000)) return;
    child.kill("SIGKILL");
    await closed;
  };
  const deadline = AbortSignal.timeout(30000);
  try {
    const port = await new Promise<number>((resolve, reject) => {
      child.once("message", (message: { port?: unknown }) =>
        typeof message.port === "number" ? resolve(message.port) : reject(new Error("Unexpected message from the test server.")));
      child.once("error", reject);
      child.once("exit", () => reject(new Error("The test server stopped. " + output)));
      deadline.addEventListener("abort", () => reject(new Error("The test server sent no port. " + output)));
    });
    const url = "http://127.0.0.1:" + port;
    while ((await fetch(url + "/ready", { signal: deadline }).catch(() => null))?.status !== 200) {
      if (child.exitCode !== null || child.signalCode !== null || deadline.aborted) throw new Error("Test server did not become ready. " + output);
      await delay(50);
    }
    return { url, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

export const postgresTest = { skip: !database && "Set ACE_TEST_DATABASE_URL to run the PostgreSQL checks." };

/** observe sees each server child this fixture starts, as it starts. */
export async function planningServer(t: TestContext, providerEnv: NodeJS.ProcessEnv = {}, observe?: (closing: Closing) => void) {
  const admin = new Client({ connectionString: database });
  await admin.connect();
  const name = (providerEnv.GITHUB_APP_SLUG ? "ace_four_results_" : "ace_planning_test_") + randomUUID().replaceAll("-", "");
  const address = new URL(database!);
  address.pathname = "/" + name;
  const db = new Pool({ connectionString: address.href });
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  const replicas: Awaited<ReturnType<typeof startServer>>[] = [];
  let created = false;
  t.after(async () => {
    await Promise.all(replicas.map(replica => replica.stop()));
    await server?.stop();
    await db.end();
    if (created) await admin.query("DROP DATABASE " + name);
    await admin.end();
  });
  await admin.query("CREATE DATABASE " + name);
  created = true;
  const migrate = () =>
    run(process.execPath, ["--import", "tsx", "src/migrate.ts"], { env: { PATH: process.env.PATH, DATABASE_URL: address.href } });
  assert.match((await migrate()).stdout, /Applied 0012_planning_mcp.sql/);
  assert.match((await migrate()).stdout, /No migration to apply/);
  server = await startServer(address.href, undefined, providerEnv, observe);
  const webOrigin = server.url;

  const makeWorkspace = async (title: string) =>
    (await db.query<{ id: number }>(
      "INSERT INTO workspaces(name) VALUES ($1) RETURNING id",
      [title],
    )).rows[0]!.id;
  const w = await makeWorkspace("Work");
  const other = await makeWorkspace("Other");
  async function human(label: string, workspaceId: number, role: "owner" | "member") {
    const user =
      (await db.query<{ id: number }>("INSERT INTO users(name,kind) VALUES ($1,'human') RETURNING id", [label])).rows[0]!.id;
    await db.query("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES ($1,$2,$3)", [workspaceId, user, role]);
    const secret = randomUUID();
    await db.query("INSERT INTO sessions(secret_hash,user_id,expires_at) VALUES ($1,$2,now()+interval '1 hour')", [
      createHash("sha256").update(secret).digest("hex"),
      user,
    ]);
    return { user, cookie: "ace_next_session=" + secret };
  }
  const mario = await human("Mario", w, "owner");
  const peer = await human("Teammate", w, "member");
  const outsider = await human("Another person", other, "owner");
  await db.query("INSERT INTO workspace_members VALUES ($1,$2,'member')", [other, mario.user]);

  function request(method: string, path: string, body?: unknown, cookie = mario.cookie, workspace = w) {
    return fetch(server!.url + "/api/workspaces/" + workspace + path, {
      method,
      headers: { cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function expect<T = unknown>(status: number, response: Promise<Response>): Promise<T> {
    const result = await response;
    assert.equal(result.headers.get("cache-control"), "no-store", result.url);
    const body = await result.text();
    assert.equal(result.status, status, result.url + " " + body);
    return body ? JSON.parse(body) as T : undefined as T;
  }
  const counts = async () =>
    (await db.query<{ cards: number; runs: number }>(
      "SELECT (SELECT count(*)::int FROM cards) AS cards, (SELECT count(*)::int FROM runs) AS runs",
    )).rows[0]!;
  return {
    db,
    w,
    other,
    mario,
    peer,
    outsider,
    request,
    expect,
    counts,
    get url() {
      return server!.url;
    },
    async replica() {
      const replica = await startServer(address.href, webOrigin, providerEnv, observe);
      replicas.push(replica);
      return replica.url;
    },
    async restart(env: NodeJS.ProcessEnv = {}) {
      await server!.stop();
      server = await startServer(address.href, webOrigin, { ...providerEnv, ...env }, observe);
    },
  };
}
