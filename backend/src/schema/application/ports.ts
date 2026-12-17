import type { Applied, Migration } from "../domain/migration.js";

export type SchemaStore = {
  /**
   * The migrations that ran, or null when the database has no record of migrations at all. It
   * fails when the database does not answer in a short time.
   */
  applied(): Promise<Applied[] | null>;
  /** Runs `work` while no other runner works on this database. A second runner waits for the first. */
  alone<T>(work: (writes: SchemaWrites) => Promise<T>): Promise<T>;
};

export type SchemaWrites = {
  applied(): Promise<Applied[]>;
  /** Runs the migration and records it: both or nothing. */
  apply(migration: Migration): Promise<void>;
};
