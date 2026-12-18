import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { installerAsset } from "./daemon/entrypoints/install.js";
import { githubMigrations, githubOnPostgres } from "./github/wiring.js";
import { accountSettings, identityMigrations, identityOnPostgres } from "./identity/wiring.js";
import { kanbanMigrations, kanbanOnPostgres } from "./kanban/wiring.js";
import { logOnStdout } from "./log/wiring.js";
import { mcpOverHttp } from "./mcp/wiring.js";
import { schemaOnPostgres } from "./schema/wiring.js";

// What this edition is. The public edition has no ACE agent that a workspace manages: a new card
// starts with the agent its human chose, or with nobody. It is local: the server and the web are on
// this computer, there is no sign up, no Google and no email, and the password link goes to the log.
const managedAgent = false;
const localEdition = true;

// Every line the server writes goes through this log: one JSON object per line (src/log).
const { log, requests } = logOnStdout();

/** A setting or the database says the server must not start: one error line, and the process ends. */
function doNotStart(problem: string): never {
  log.error("The server does not start", problem);
  process.exit(1);
}

// A fault nothing caught ends the process, as Node does, but as one line of the log.
process.on("uncaughtException", (error) => {
  log.error("The server stops on a fault nothing caught", error);
  process.exit(1);
});

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) doNotStart("DATABASE_URL is required.");

// One server for all. It answers 503 until every package is ready. A test that starts this process
// with IPC and PORT=0 gets a free loopback port now, so the addresses below can name it.
let handle: RequestListener = (_req, res) => res.writeHead(503).end();
const server = createServer((req, res) => handle(req, res));
const testPort = Boolean(process.send) && process.env.PORT === "0";
if (testPort) await once(server.listen(0, "127.0.0.1"), "listening");
const port = testPort ? (server.address() as AddressInfo).port : Number(process.env.PORT ?? 3000);
const testOrigin = testPort ? `http://127.0.0.1:${port}` : undefined;

// The address a daemon must use to reach this server, on a dev's computer or in a cloud sandbox.
const aceUrl = (process.env.ACE_URL ?? testOrigin ?? `http://127.0.0.1:${port}`).replace(/\/+$/, "");

// The server's GitHub App: all four settings, or none. The key is checked now, never printed.
const github = githubOnPostgres(databaseUrl, {
  slug: process.env.GITHUB_APP_SLUG,
  clientId: process.env.GITHUB_APP_CLIENT_ID,
  clientSecret: process.env.GITHUB_APP_CLIENT_SECRET,
  privateKey: process.env.GITHUB_APP_PRIVATE_KEY,
}, log);
if ("problem" in github) doNotStart(github.problem);

// The local edition takes only addresses of this computer, and writes each email to the log.
const accounts = accountSettings({ aceUrl, webUrl: process.env.ACE_WEB_URL ?? testOrigin, localEdition });
if ("problem" in accounts) doNotStart(accounts.problem);

// The server never makes tables: `npm run db:migrate` does. It starts only on a migrated database.
const schema = await schemaOnPostgres(databaseUrl, [identityMigrations, kanbanMigrations, githubMigrations], log);
const refusal = await schema.startRefusal();
if (refusal) doNotStart(refusal);

const cloudRuns = null;
const identity = identityOnPostgres(
  databaseUrl, log, process.env.ACE_SECRET_KEY, managedAgent, cloudRuns !== null,
);
const kanban = kanbanOnPostgres(
  databaseUrl,
  { list: identity.members },
  { list: identity.ownedAgents },
  { create: identity.runToken, revoke: identity.endRunTokens },
  { read: identity.runMcpServers },
  { save: identity.reportEngines },
  {
    webUrl: accounts.webUrl,
    managedAgent,
    subscriptionPlanning: process.env.ACE_DISABLE_SUBSCRIPTION_PLANNING !== "1",
  },
  cloudRuns,
  github.codeHost,
  log,
);
const mcp = mcpOverHttp(kanban.tools, kanban.instructions, identity.authenticate);
// When identity removes a human or an agent from a workspace, kanban unassigns the cards of those
// who left. When an agent changes how it starts, kanban settles the runs of its cards again.
const api = identity.api(aceUrl, accounts, [...kanban.routes, ...github.routes], kanban.daemonRoutes, kanban.unassign, kanban.resettle, github.signIn);

// Each package answers its own paths. /health and /ready are for the load
// balancer: no sign-in, no body. /health says the process is up and asks the database nothing.
handle = requests(async (req, res) => {
  if (req.url === "/health") {
    log.note({ route: "/health" });
    res.writeHead(200).end();
    return;
  }
  if (req.url === "/ready") {
    log.note({ route: "/ready" });
    await schema.ready(res);
    return;
  }
  if (req.url === "/mcp") {
    log.note({ route: "/mcp" });
    await mcp(req, res);
    return;
  }
  if (req.url === "/api/guest/plan") {
    log.note({ route: "/api/guest/plan" });
    await kanban.guestPlan(req, res);
    return;
  }
  if (req.url?.startsWith("/api/install/") && await installerAsset(req, res)) {
    log.note({ route: req.url });
    return;
  }
  if (req.url?.startsWith("/api/")) {
    await api(req, res);
    return;
  }
  res.writeHead(404).end();
});
const listening = () => log.info("The server listens: MCP at /mcp, API at /api, health at /health and /ready", { port });
if (testPort) {
  listening();
  process.send!({ port });
} else server.listen(port, listening);
