import type { Client, Pool } from "pg";
import type { SchemaStore } from "../application/ports.js";
import type { Applied } from "../domain/migration.js";

// The advisory lock every runner of one database takes. Any fixed number works.
const LOCK = 4203519;

const APPLIED = "SELECT name, checksum FROM migrations";

/**
 * `probe` answers the question "which migrations ran" and must have a short time limit.
 * `connect` gives a new connection with no time limit, for a run of the migrations.
 */
export function postgresSchemaStore(probe: Pool, connect: () => Client): SchemaStore {
  return {
    async applied() {
      try {
        return (await probe.query<Applied>(APPLIED)).rows;
      } catch (error) {
        // 42P01: the table does not exist. No migration ever ran here.
        if ((error as { code?: string }).code === "42P01") return null;
        throw error;
      }
    },

    async alone(work) {
      const client = connect();
      await client.connect();
      try {
        // The lock belongs to this connection: it ends with it, whatever happens.
        await client.query("SELECT pg_advisory_lock($1)", [LOCK]);
        await client.query(
          `CREATE TABLE IF NOT EXISTS migrations (
             name       text PRIMARY KEY,
             checksum   text NOT NULL,
             applied_at timestamptz NOT NULL DEFAULT now()
           )`,
        );
        return await work({
          applied: async () => (await client.query<Applied>(APPLIED)).rows,
          async apply({ name, checksum, sql }) {
            await client.query("BEGIN");
            try {
              await client.query(sql);
              await client.query("INSERT INTO migrations (name, checksum) VALUES ($1, $2)", [name, checksum]);
              await client.query("COMMIT");
            } catch (error) {
              await client.query("ROLLBACK");
              throw error;
            }
          },
        });
      } finally {
        await client.end();
      }
    },
  };
}
