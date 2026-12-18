import { type Migration, current, ordered, plan } from "../domain/migration.js";
import type { SchemaStore } from "./ports.js";

/**
 * What a run of the migrations did. `applied` ran and are recorded. `changed` are applied files
 * that were edited: then nothing ran. `failed` is the one that stopped the run: it changed nothing
 * and the ones after it did not run.
 */
export type Migrated = {
  applied: string[];
  changed: string[];
  failed: { name: string; reason: string } | null;
};

/** `ready`: the schema is the one this code expects. `behind`: it is not. `down`: the database does not answer. */
export type SchemaState = "ready" | "behind" | "down";

export type Schema = ReturnType<typeof schema>;

export function schema(files: Migration[], store: SchemaStore) {
  const migrations = ordered(files);
  return {
    migrate: (): Promise<Migrated> =>
      store.alone(async (writes) => {
        const { pending, changed } = plan(migrations, await writes.applied());
        const applied: string[] = [];
        if (changed.length > 0) return { applied, changed, failed: null };
        for (const migration of pending) {
          try {
            await writes.apply(migration);
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            return { applied, changed, failed: { name: migration.name, reason } };
          }
          applied.push(migration.name);
        }
        return { applied, changed, failed: null };
      }),

    async state(): Promise<SchemaState> {
      let applied;
      try {
        applied = await store.applied();
      } catch {
        return "down";
      }
      return applied !== null && current(migrations, applied) ? "ready" : "behind";
    },
  };
}
