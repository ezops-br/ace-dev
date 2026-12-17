import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Pool } from "pg";
import { postgresCommentStore } from "./postgres-comment-store.js";

const databaseUrl = process.env.ACE_TEST_DATABASE_URL;
const migration = (path: string) => readFile(new URL(path, import.meta.url), "utf8");

test("0036 tags old failures without an excerpt and keeps the last genuine worker result", { skip: !databaseUrl }, async (t) => {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  t.after(() => pool.end());
  const schema = `collaboration_${randomUUID().replaceAll("-", "")}`;
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
    await db.query(await migration("../../identity/adapters/migrations/0001_identity.sql"));
    await db.query(await migration("./migrations/0002_kanban.sql"));
    await db.query(`
      INSERT INTO workspaces (name) VALUES ('Team');
      INSERT INTO users (name, kind) VALUES ('Ana', 'human'), ('Worker', 'agent'), ('Other agent', 'agent');
      INSERT INTO projects (workspace_id, name) VALUES (1, 'Project');
      INSERT INTO cards (project_id, title, status, assignee_id) VALUES
        (1, 'Reviewed work', 'review', 2), (1, 'Completed run', 'done', 2), (1, 'Older comment', 'todo', 2);
      INSERT INTO runs (card_id, agent_id, state, created_at) VALUES
        (1, 2, 'failed', now()), (2, 2, 'completed', now()), (3, 2, 'failed', now() + interval '1 day');
    `);
    const stopped = "Run failed: The agent stopped without moving the card.";
    const unknown = "Run failed: The terminal of the agent ended while I was checking the result.";
    const result = "Implemented the empty state and verified it with the acceptance check.";
    const generated = [
      stopped,
      "Run failed: The terminal of the agent ended.",
      "Run failed: The terminal of the agent ended (exit code 1).",
      "Run failed: The terminal of the agent ended (fixture-private-hc-reason, exit code 1).",
      "Run failed: The daemon was stopped.",
    ];
    const before = [
      { card: 1, author: 3, body: stopped },
      { card: 1, author: 2, body: unknown },
      { card: 1, author: 2, body: result },
      ...generated.map((body) => ({ card: 1, author: 2, body })),
      { card: 1, author: 1, body: stopped },
      { card: 2, author: 2, body: stopped },
      { card: 3, author: 2, body: stopped },
    ];
    for (const { card, author, body } of before) {
      await db.query(
        `INSERT INTO comments (card_id, author_id, author_name, author_kind, body)
         SELECT $1, id, name, kind, $3 FROM users WHERE id = $2`,
        [card, author, body],
      );
    }

    await db.query(await migration("./migrations/0036_card_collaboration.sql"));

    const store = postgresCommentStore(db);
    const thread = await store.list(1);
    assert.equal(thread.findLast((comment) => comment.author.kind === "agent" && !comment.isRunFailure)?.body, result);
    const failures = thread.filter((comment) => comment.isRunFailure);
    assert.deepEqual(
      failures.map((comment) => comment.body),
      generated.map(() => "Run failed: The agent run ended without completing the work."),
    );
    assert.deepEqual(
      thread.filter((comment) => !comment.isRunFailure).map((comment) => comment.body),
      [stopped, unknown, result, stopped],
    );
    const workerEvidence = await db.query<{ body: string }>(
      `SELECT e.body FROM cards c JOIN comments e ON e.card_id = c.id AND e.author_id = c.assignee_id
       WHERE c.id = 1 AND e.author_kind = 'agent' AND NOT e.is_run_failure ORDER BY e.id DESC LIMIT 1`,
    );
    assert.equal(workerEvidence.rows[0]?.body, result);
    for (const cardId of [2, 3]) {
      const [comment] = await store.list(cardId);
      assert.equal(comment?.body, stopped);
      assert.equal(comment?.isRunFailure, undefined);
    }
  } finally {
    await db.query("ROLLBACK");
    db.release();
  }
});
