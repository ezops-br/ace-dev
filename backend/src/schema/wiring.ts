import { AsyncResource } from "node:async_hooks";
import type { ServerResponse } from "node:http";
import { Client, Pool } from "pg";
import type { Log } from "../log/domain/line.js";
import { migrationFiles } from "./adapters/migration-files.js";
import { postgresSchemaStore } from "./adapters/postgres-schema-store.js";
import { schema } from "./application/schema.js";
import { migrateCommand } from "./entrypoints/cli.js";
import { ready, startRefusal } from "./entrypoints/server.js";

// How long the database may take to answer "which migrations ran".
const PROBE_MS = 2000;

/** `folders` hold the numbered SQL files of the packages. */
export async function schemaOnPostgres(
  databaseUrl: string,
  folders: URL[],
  log: Log,
): Promise<{
  /** Applies the pending migrations and returns the text to print. `ok` is false when the command must fail. */
  migrate(): Promise<{ text: string; ok: boolean }>;
  /** Why the server can not start on this database, or null when it can. */
  startRefusal(): Promise<string | null>;
  /** Answers GET /ready. */
  ready(res: ServerResponse): Promise<void>;
  close(): Promise<void>;
}> {
  const probe = new Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: PROBE_MS,
    query_timeout: PROBE_MS,
  });
  // A database that goes away must not stop the process. The handler is bound to the start, where
  // no request runs: a connection opened during a request keeps that request's context, and the
  // request's id must not go on this line.
  probe.on("error", AsyncResource.bind((error: Error) => log.error("The database connection failed", error)));
  const app = schema(
    await migrationFiles(folders),
    postgresSchemaStore(probe, () => new Client({ connectionString: databaseUrl })),
  );
  return {
    migrate: () => migrateCommand(app),
    startRefusal: () => startRefusal(app),
    ready: (res) => ready(app, res),
    close: () => probe.end(),
  };
}
