import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import type { Migration } from "../domain/migration.js";

/** Every .sql file of these folders, with the checksum of its bytes. */
export async function migrationFiles(folders: URL[]): Promise<Migration[]> {
  const migrations: Migration[] = [];
  for (const folder of folders) {
    for (const name of await readdir(folder)) {
      if (!name.endsWith(".sql")) continue;
      const bytes = await readFile(new URL(name, folder));
      migrations.push({
        name,
        checksum: createHash("sha256").update(bytes).digest("hex"),
        sql: bytes.toString("utf8"),
      });
    }
  }
  return migrations;
}
