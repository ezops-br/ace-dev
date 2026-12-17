import { AsyncResource } from "node:async_hooks";
import { Pool } from "pg";
import type { Log } from "../log/domain/line.js";
import type { Route } from "../identity/entrypoints/http.js";
import { githubApp, readPrivateKey } from "./adapters/github-app.js";
import { hmacStates } from "./adapters/hmac-states.js";
import { postgresGitHubStore } from "./adapters/postgres-github-store.js";
import { type GitHub, github } from "./application/github.js";
import { type AppSettings, KEY_NOT_PEM, settingsProblem } from "./domain/settings.js";
import { githubRoutes } from "./entrypoints/http.js";

/** The folder of the numbered SQL files that make the tables of this package. The tables exist with no App too. */
export const githubMigrations = new URL("./adapters/migrations/", import.meta.url);

/**
 * GitHub for this server, from the four App settings. `problem` when the server must not start:
 * only some settings are set, or the private key does not parse. With none set, the server has
 * no App: the routes say so and `codeHost` is null.
 */
export function githubOnPostgres(
  databaseUrl: string,
  settings: Partial<AppSettings>,
  log: Log,
):
  | { problem: string }
  | {
      routes: Route[];
      /** The state of PRs by address, and what a card page reads live, for kanban's port `CodeHost`. Null when the server has no App. */
      codeHost: Pick<GitHub, "prStates" | "mergeRuns" | "prReviews" | "pullReport" | "deploymentReport"> | null;
      /** GitHub's side of a sign-in (step 24). Null when the server has no App. */
      signIn: GitHub["signIn"] | null;
    } {
  const problem = settingsProblem(settings);
  if (problem !== null) return { problem };
  const { slug, clientId, clientSecret, privateKey } = settings;
  if (!slug || !clientId || !clientSecret || !privateKey) return { routes: githubRoutes(null), codeHost: null, signIn: null };
  const key = readPrivateKey(privateKey);
  if (key === null) return { problem: KEY_NOT_PEM };

  const pool = new Pool({ connectionString: databaseUrl });
  // A database that goes away must not stop the process. The handler is bound to the start, where
  // no request runs: a connection opened during a request keeps that request's context, and the
  // request's id must not go on this line.
  pool.on("error", AsyncResource.bind((error: Error) => log.error("The database connection failed", error)));
  const app = github(githubApp({ slug, clientId, clientSecret, key }, log), hmacStates(clientSecret), postgresGitHubStore(pool), () => new Date());
  return { routes: githubRoutes(app), codeHost: { deploymentReport:app.deploymentReport, pullReport: app.pullReport, prStates: app.prStates, mergeRuns: app.mergeRuns, prReviews: app.prReviews }, signIn: app.signIn };
}
