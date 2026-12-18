import type { EngineReport } from "./domain/engine.js";
import { AsyncResource } from "node:async_hooks";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Pool } from "pg";
import type { Log } from "../log/domain/line.js";
import { cryptoSecrets, cryptoVault } from "./adapters/crypto-secrets.js";
import { googleIdTokens, readGoogleKeys } from "./adapters/google-id-tokens.js";
import { logTransport } from "./adapters/log-mailer.js";
import { postgresIdentityStore } from "./adapters/postgres-identity-store.js";
import { identity } from "./application/identity.js";
import type { GitHubSignIn, Mailer } from "./application/ports.js";
import { providerSignIn } from "./application/sign-in.js";
import { signUp } from "./application/sign-up.js";
import type { Caller } from "./domain/caller.js";
import type { RunMcpServer } from "./domain/mcp-server.js";
import type { AccountSettings } from "./domain/settings.js";
import type { Member } from "./domain/user.js";
import { type Left, type Route, type StartChanged, apiHandler, callerIds } from "./entrypoints/http.js";
import { passwordEmail } from "./entrypoints/password-email.js";
import { seedCommand } from "./entrypoints/seed.js";
import { tokenCommand } from "./entrypoints/token.js";

/** Sign up, the emails and Google sign-in, from plain values, or why the server can not start with them. */
export { type AccountSettings, accountSettings } from "./domain/settings.js";

/** The email of the password link, written to the log. */
function mailerFor({ webUrl }: AccountSettings, log: Log): Mailer {
  const transport = logTransport(log);
  return { sendPasswordLink: (to, secret) => transport.send(passwordEmail(webUrl, to, secret)) };
}

/** The folder of the numbered SQL files that make the tables of this package. */
export const identityMigrations = new URL("./adapters/migrations/", import.meta.url);

export function identityOnPostgres(
  databaseUrl: string,
  log: Log,
  secretKey?: string,
  managedAgent = false,
  hostedRuns = false,
): {
  /** The caller of a token on the MCP tools, whose ids go on the lines of the request. A computer token is refused. */
  authenticate(token: string): Promise<Caller | null>;
  members(workspaceId: number): Promise<Member[]>;
  ownedAgents(ownerId: number, workspaceId: number): Promise<Member[]>;
  runToken(runId: number, userId: number, workspaceId: number): Promise<string>;
  endRunTokens(runIds: number[]): Promise<void>;
  /** The MCP servers of an agent, with the Authorization value in clear text, for its runs. */
  runMcpServers(agentId: number): Promise<RunMcpServer[]>;
  /** Keeps the engine report a computer's daemon sent with its take (application/identity.ts). */
  reportEngines(computerId: number, report: EngineReport | null): Promise<void>;
  /**
   * The handler for /api. Workspace routes sit behind the session, daemon routes behind a computer
   * token. `aceUrl` is the address a daemon must use to reach this server. `accounts` are the
   * settings of sign up, of the emails, of Google sign-in and of the local edition. `left` is told who left a workspace
   * and `startChanged` which agents changed how they start, so the package that owns the routes can
   * settle what it holds for them. `github` is GitHub's side of a sign-in, null with no GitHub App.
   */
  api(
    aceUrl: string,
    accounts: AccountSettings,
    workspaceRoutes: Route[],
    daemonRoutes: Route[],
    left: Left,
    startChanged: StartChanged,
    github: GitHubSignIn | null,
  ): (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  seed(): Promise<string>;
  /** Adds a computer for a human and returns the text to print. */
  token(args: string[]): Promise<string>;
  close(): Promise<void>;
} {
  const pool = new Pool({ connectionString: databaseUrl });
  // A database that goes away must not stop the process. The handler is bound to the start, where
  // no request runs: a connection opened during a request keeps that request's context, and the
  // request's id must not go on this line.
  pool.on("error", AsyncResource.bind((error: Error) => log.error("The database connection failed", error)));
  const store = postgresIdentityStore(pool, undefined, managedAgent);
  const now = () => new Date();
  const app = identity(store, cryptoSecrets, now, secretKey ? cryptoVault(secretKey) : null, log, hostedRuns);
  // Google's keys are read when the first ID token comes, and kept by this one adapter.
  const googleTokens = googleIdTokens(readGoogleKeys(log), now);
  return {
    async authenticate(token) {
      const caller = await app.authenticate(token, "mcp");
      if (caller) log.note(callerIds(caller));
      return caller;
    },
    members: app.members,
    ownedAgents: app.ownedAgents,
    runToken: app.runToken,
    endRunTokens: app.endRunTokens,
    runMcpServers: app.runMcpServers,
    reportEngines: app.reportEngines,
    api: (aceUrl, accounts, workspaceRoutes, daemonRoutes, left, startChanged, github) =>
      apiHandler(
        app,
        signUp(store, cryptoSecrets, mailerFor(accounts, log), now, accounts.signUpOpen, log),
        providerSignIn(
          store,
          cryptoSecrets,
          now,
          accounts.signUpOpen,
          accounts.google && { clientId: accounts.google.clientId, webUrl: accounts.webUrl, tokens: googleTokens },
          github,
          log,
        ),
        aceUrl,
        workspaceRoutes,
        daemonRoutes,
        left,
        startChanged,
        log,
        accounts.localEdition === true,
      ),
    seed: () => seedCommand(app),
    token: (args) => tokenCommand(app, args),
    close: () => pool.end(),
  };
}
