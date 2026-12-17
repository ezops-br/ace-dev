import assert from "node:assert/strict";
import { test } from "node:test";
import type { Applied, Migration } from "../domain/migration.js";
import type { SchemaStore } from "./ports.js";
import { schema } from "./schema.js";

const file = (name: string, sql = "ok"): Migration => ({ name, checksum: `sum of ${sql}`, sql });

/** A store in memory. A migration whose SQL is "broken" fails and records nothing. */
function memoryStore(rows: Applied[] | null = null, answers = true): SchemaStore & { rows: Applied[] | null } {
  const store = {
    rows,
    async applied() {
      if (!answers) throw new Error("no answer");
      return store.rows;
    },
    async alone<T>(work: Parameters<SchemaStore["alone"]>[0]) {
      const rows = (store.rows ??= []);
      return (await work({
        applied: async () => rows,
        async apply({ name, checksum, sql }) {
          if (sql === "broken") throw new Error("syntax error");
          rows.push({ name, checksum });
        },
      })) as T;
    },
  };
  return store;
}

test("migrate runs every migration in order on an empty database, and a second run changes nothing", async () => {
  const store = memoryStore();
  const app = schema([file("0002_b.sql"), file("0001_a.sql")], store);
  assert.deepEqual(await app.migrate(), { applied: ["0001_a.sql", "0002_b.sql"], changed: [], failed: null });
  assert.deepEqual(await app.migrate(), { applied: [], changed: [], failed: null });
  assert.deepEqual(store.rows?.map(({ name }) => name), ["0001_a.sql", "0002_b.sql"]);
});

test("a migration that fails records nothing and stops the run; the next good run goes on", async () => {
  const store = memoryStore();
  const broken = schema([file("0001_a.sql"), file("0002_b.sql", "broken"), file("0003_c.sql")], store);
  assert.deepEqual(await broken.migrate(), {
    applied: ["0001_a.sql"],
    changed: [],
    failed: { name: "0002_b.sql", reason: "syntax error" },
  });
  assert.deepEqual(store.rows?.map(({ name }) => name), ["0001_a.sql"]);

  const fixed = schema([file("0001_a.sql"), file("0002_b.sql"), file("0003_c.sql")], store);
  assert.deepEqual(await fixed.migrate(), { applied: ["0002_b.sql", "0003_c.sql"], changed: [], failed: null });
});

test("when an applied file changed, nothing runs", async () => {
  const store = memoryStore([{ name: "0001_a.sql", checksum: "sum of ok" }]);
  const app = schema([file("0001_a.sql", "edited"), file("0002_b.sql")], store);
  assert.deepEqual(await app.migrate(), { applied: [], changed: ["0001_a.sql"], failed: null });
  assert.equal(store.rows?.length, 1);
});

test("the state is ready only when every migration ran", async () => {
  const files = [file("0001_a.sql"), file("0002_b.sql")];
  assert.equal(await schema(files, memoryStore()).state(), "behind");
  assert.equal(await schema(files, memoryStore([{ name: "0001_a.sql", checksum: "sum of ok" }])).state(), "behind");
  const store = memoryStore();
  await schema(files, store).migrate();
  assert.equal(await schema(files, store).state(), "ready");
});

test("the state is down when the database does not answer", async () => {
  assert.equal(await schema([file("0001_a.sql")], memoryStore(null, false)).state(), "down");
});
