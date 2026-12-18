import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Client } from "pg";

const database = process.env.ACE_TEST_DATABASE_URL;
const postgresTest = { skip: !database && "Set ACE_TEST_DATABASE_URL to run the PostgreSQL checks." };

test("0038 preserves the first version without sample data, keeps existing templates and rejects an unknown predecessor", postgresTest, async () => {
  const sql = await readFile(new URL("./migrations/0038_signup_schema.sql", import.meta.url), "utf8");
  const db = new Client({ connectionString: database });
  await db.connect();
  try {
    await db.query("BEGIN");
    const schema = "signup_" + randomUUID().replaceAll("-", "");
    await db.query(`CREATE SCHEMA ${schema}`);
    await db.query(`SET LOCAL search_path TO ${schema}`);
    await db.query("CREATE TABLE users (id integer PRIMARY KEY)");
    await db.query("CREATE TABLE projects (id integer PRIMARY KEY)");
    await db.query("CREATE TABLE migrations (name text PRIMARY KEY, checksum text NOT NULL)");
    await db.query(sql);
    const templates = () => db.query("SELECT version, content FROM signup_demo_templates ORDER BY version");
    assert.deepEqual((await templates()).rows, [{ version: 1, content: {} }]);

    await db.query("INSERT INTO signup_demo_templates (version, publisher, content) VALUES (2, 'test', '{\"retained\":true}')");
    await db.query("INSERT INTO migrations VALUES ('0038_signup_demo.sql', $1)", [
      "20e1378e3ee67272b18401bb09ea4d3e32df0ab5a78a94dd44380ed3379f7f00",
    ]);
    await db.query(sql);
    assert.deepEqual((await templates()).rows, [{ version: 1, content: {} }, { version: 2, content: { retained: true } }]);
    await db.query("UPDATE migrations SET checksum = 'unknown'");
    await assert.rejects(db.query(sql), /Unexpected checksum for 0038_signup_demo/);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});
