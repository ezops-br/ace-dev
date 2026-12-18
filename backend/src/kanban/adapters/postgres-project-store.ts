import type { Pool } from "pg";
import type { ProjectStore } from "../application/ports.js";
import { type Project, type ProjectLink, ProjectKeyConflict } from "../domain/project.js";

// COLLATE "C": the order of the bytes, the same on every database.
const COLUMNS = `p.id, p.workspace_id AS "workspaceId", p.name, p.description, k.key,
  ARRAY(SELECT r.repo FROM project_repos r WHERE r.project_id = p.id ORDER BY r.repo COLLATE "C") AS repos`;
const PROJECTS = "projects p JOIN project_link_keys k ON k.project_id = p.id AND k.current";

export function postgresProjectStore(pool: Pool): ProjectStore {
  const find = async (id: number) => {
    const { rows } = await pool.query<Project>(`SELECT ${COLUMNS} FROM ${PROJECTS} WHERE p.id = $1`, [id]);
    return rows[0] ?? null;
  };

  return {
    async insert(project) {
      const { rows } = await pool.query<{ id: number }>(
        "INSERT INTO projects (workspace_id, name, description) VALUES ($1, $2, $3) RETURNING id",
        [project.workspaceId, project.name, project.description],
      );
      return (await find(rows[0]!.id))!;
    },

    find,

    async list(workspaceId) {
      const { rows } = await pool.query<Project>(
        `SELECT ${COLUMNS} FROM ${PROJECTS} WHERE p.workspace_id = $1 ORDER BY p.id`,
        [workspaceId],
      );
      return rows;
    },

    async resolveLink(workspaceId, { projectId, key, cardId, cardKey }) {
      const { rows } = await pool.query<ProjectLink>(
        `SELECT p.id AS "projectId", k.key FROM ${PROJECTS}
         WHERE p.workspace_id = $1
           AND ($2::integer IS NULL OR p.id = $2)
           AND ($3::text IS NULL OR EXISTS (
             SELECT 1 FROM project_link_keys a WHERE a.workspace_id = $1 AND a.key = $3 AND a.project_id = p.id
           ))
           AND ($4::integer IS NULL OR EXISTS (SELECT 1 FROM cards c WHERE c.id = $4 AND c.project_id = p.id))
           AND ($5::text IS NULL OR EXISTS (
             SELECT 1 FROM project_link_keys a WHERE a.workspace_id = $1 AND a.key = $5 AND a.project_id = p.id
           ))`,
        [workspaceId, projectId, key, cardId, cardKey],
      );
      return rows[0] ?? null;
    },

    async setDetails(projectId, details) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // Read the key after acquiring the lock so the next edit sees the committed key.
        await client.query("SELECT id FROM projects WHERE id = $1 FOR UPDATE", [projectId]);
        const { rows: [project] } = await client.query<Project>(
          `SELECT ${COLUMNS} FROM ${PROJECTS} WHERE p.id = $1`, [projectId],
        );
        if (project && details.key !== undefined && details.key !== project.key) {
          await client.query("UPDATE project_link_keys SET current = false WHERE project_id = $1 AND current", [projectId]);
          const { rowCount } = await client.query(
            `INSERT INTO project_link_keys (workspace_id, project_id, key, current)
             VALUES ($1, $2, $3, true) ON CONFLICT (workspace_id, key) DO NOTHING`,
            [project.workspaceId, projectId, details.key],
          );
          if (!rowCount) throw new ProjectKeyConflict();
        }
        if (project) {
          await client.query(
            "UPDATE projects SET name = coalesce($2, name), description = coalesce($3, description) WHERE id = $1",
            [projectId, details.name, details.description],
          );
        }
        await client.query("COMMIT");
        return project ? { ...project, ...details } : null;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },

    async setDescription(projectId, description) {
      await pool.query("UPDATE projects SET description = $2 WHERE id = $1", [projectId, description]);
    },

    async setRepos(projectId, repos) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // The lock makes two saves of one project wait for each other.
        await client.query("SELECT 1 FROM projects WHERE id = $1 FOR UPDATE", [projectId]);
        await client.query("DELETE FROM project_repos WHERE project_id = $1", [projectId]);
        await client.query("INSERT INTO project_repos (project_id, repo) SELECT $1, unnest($2::text[])", [projectId, repos]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
