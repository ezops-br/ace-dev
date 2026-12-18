import type { Pool } from "pg";
import type { KnowledgeStore } from "../application/ports.js";
import { KnowledgeNameTaken, type KnowledgeEntry, type KnowledgeName, type KnowledgeRun } from "../domain/knowledge.js";

export async function insertKnowledgeIfAbsent(
  db: Pick<Pool, "query">,
  projectId: number,
  { kind, name, markdown }: KnowledgeEntry,
): Promise<KnowledgeEntry | null> {
  const { rows } = await db.query<KnowledgeEntry>(
    `INSERT INTO project_knowledge (project_id, kind, name, markdown) VALUES ($1, $2, $3, $4)
     ON CONFLICT (project_id, kind, name) DO NOTHING RETURNING kind, name, markdown`,
    [projectId, kind, name, markdown],
  );
  return rows[0] ?? null;
}

export function postgresKnowledgeStore(pool: Pool): KnowledgeStore {
  return {
    async list(projectId, kind) {
      const { rows } = await pool.query<KnowledgeName>(
        `SELECT kind, name FROM project_knowledge
         WHERE project_id = $1 AND ($2::text IS NULL OR kind = $2)
         ORDER BY kind, name COLLATE "C"`,
        [projectId, kind ?? null],
      );
      return rows;
    },
    async read(projectId, { kind, name }) {
      const { rows } = await pool.query<KnowledgeEntry>(
        "SELECT kind, name, markdown FROM project_knowledge WHERE project_id = $1 AND kind = $2 AND name = $3",
        [projectId, kind, name],
      );
      return rows[0] ?? null;
    },
    async insert(projectId, entry) {
      const saved = await insertKnowledgeIfAbsent(pool, projectId, entry);
      if (!saved) throw new KnowledgeNameTaken();
      return saved;
    },
    async update(projectId, oldName, { kind, name, markdown }) {
      try {
        const { rows } = await pool.query<KnowledgeEntry>(
          `UPDATE project_knowledge SET name = $4, markdown = $5
           WHERE project_id = $1 AND kind = $2 AND name = $3 RETURNING kind, name, markdown`,
          [projectId, kind, oldName, name, markdown],
        );
        return rows[0] ?? null;
      } catch (error) {
        if ((error as { code?: string }).code === "23505") throw new KnowledgeNameTaken();
        throw error;
      }
    },
    async findRun(runId) {
      const { rows } = await pool.query<KnowledgeRun>(
        `SELECT r.agent_id AS "agentId", r.state, c.project_id AS "projectId"
         FROM runs r JOIN cards c ON c.id = r.card_id WHERE r.id = $1`,
        [runId],
      );
      return rows[0] ?? null;
    },
  };
}
