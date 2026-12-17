import type { Pool, PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { Invalid, NotFound } from "../domain/errors.js";
import type { ProjectResult, ResultScope } from "../domain/result.js";
import type { ResultStore } from "../application/ports.js";
import { postgresCardStore } from "./postgres-card-store.js";

const columns = `r.id,r.project_id AS "projectId",r.kind,r.title,r.source,r.source_url AS url,
  r.status,r.facts,to_json(r.observed_at) AS "observedAt",r.card_id AS "cardId",
  (r.card_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.id=r.card_id AND c.project_id=r.project_id)) AS "cardDeleted"`;
const scoped = "FROM project_results r JOIN projects p ON p.id=r.project_id WHERE p.workspace_id=$1 AND p.id=$2";

async function find(db: Pool | PoolClient, s: ResultScope, id: number, locking = false) {
  const { rows } = await db.query<ProjectResult>(
    `SELECT ${columns} ${scoped} AND r.id=$3` + (locking ? " FOR UPDATE OF r" : ""),
    [s.workspaceId, s.projectId, id],
  );
  if (!rows[0]) throw new NotFound("Result not found.");
  return rows[0];
}

export function postgresResultStore(pool: Pool): ResultStore {
  async function transaction<T>(work: (db: PoolClient) => Promise<T>) {
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      const result = await work(db);
      await db.query("COMMIT");
      return result;
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
  }
  return {
    async list(s) {
      return (
        await pool.query<ProjectResult>(`SELECT ${columns} ${scoped} ORDER BY r.observed_at DESC,r.id DESC`, [
          s.workspaceId,
          s.projectId,
        ])
      ).rows;
    },
    read: (s, id) => find(pool, s, id),
    async save(s, data, repo) {
      return transaction(async (db) => {
        const project = await db.query("SELECT id FROM projects WHERE workspace_id=$1 AND id=$2 FOR SHARE", [
          s.workspaceId,
          s.projectId,
        ]);
        if (!project.rowCount) throw new NotFound("Project not found.");
        if (
          repo &&
          !(await db.query("SELECT 1 FROM project_repos WHERE project_id=$1 AND repo=$2", [s.projectId, repo])).rowCount
        )
          throw new Invalid("The repository is no longer linked to this project.");
        const { rows } = await db.query<{ id: number }>(
          `INSERT INTO project_results(project_id,kind,source_key,title,source,source_url,status,facts)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
          ON CONFLICT (project_id,kind,source_key) DO UPDATE SET title=excluded.title,source=excluded.source,
          status=excluded.status,facts=excluded.facts,source_url=excluded.source_url,observed_at=clock_timestamp() RETURNING id`,
          [s.projectId, data.kind, data.key, data.title, data.source, data.url, data.status, data.facts],
        );
        return find(db, s, rows[0]!.id);
      });
    },
    discuss(s, id, userId) {
      return transaction(async (db) => {
        const result = await find(db, s, id, true);
        const { rows } = await db.query<{ id: number }>(
          `INSERT INTO conversations(workspace_id,project_id,created_by,request_id,title,result_id)
          VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(result_id,created_by) DO UPDATE SET result_id=excluded.result_id RETURNING id`,
          [s.workspaceId, s.projectId, userId, randomUUID(), result.title, id],
        );
        return rows[0]!;
      });
    },
    card(s, id, title, description) {
      return transaction(async (db) => {
        await find(db, s, id, true);
        // A read that waited for the lock sees the new card_id but not the new card, so it would
        // call that card deleted. A second read, after the lock, sees both.
        const result = await find(db, s, id);
        if (result.cardDeleted) throw new Invalid("The card created from this result was deleted.");
        if (result.cardId !== null) return { id: result.cardId };
        const cards = postgresCardStore(db);
        const card = await cards.insert({ projectId: s.projectId, title, description, status: "todo" });
        if (result.kind === "pull_request" && result.url) await cards.addPr(card.id, result.url);
        await db.query("UPDATE project_results SET card_id=$1 WHERE id=$2", [card.id, id]);
        return { id: card.id };
      });
    },
  };
}
