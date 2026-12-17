import type { Schema } from "../application/schema.js";

/** Runs the migrations and returns the text to print. `ok` is false when the command must fail. */
export async function migrateCommand(schema: Schema): Promise<{ text: string; ok: boolean }> {
  const { applied, changed, failed } = await schema.migrate();
  const lines = applied.map((name) => `Applied ${name}`);
  if (changed.length > 0) {
    lines.push(
      `Nothing was applied: ${changed.join(", ")} ran on this database and the file is different now.`,
      "Never edit a migration that ran. Put the file back and add a new one.",
    );
  } else if (failed) {
    lines.push(`${failed.name} failed and changed nothing: ${failed.reason}`);
  } else if (applied.length === 0) {
    lines.push("No migration to apply. The schema is up to date.");
  }
  return { text: lines.join("\n"), ok: changed.length === 0 && failed === null };
}
