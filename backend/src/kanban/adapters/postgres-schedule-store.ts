import type { Pool, PoolClient } from "pg";
import type { ScheduleStore } from "../application/ports.js";
import type { Schedule } from "../domain/schedule.js";
import { settleOnClient } from "./postgres-run-store.js";
import { postgresCardStore } from "./postgres-card-store.js";

const COLUMNS = `s.id, s.project_id AS "projectId", p.workspace_id AS "workspaceId", s.agent_id AS "agentId",
  s.title, s.brief, s.days, s.at, s.time_zone AS "timeZone", s.enabled, s.next_at AS "nextAt", s.problem,
  CASE WHEN c.id IS NOT NULL THEN json_build_object('id', c.id, 'status', c.status) END AS "lastCard"`;
const JOINS = "JOIN projects p ON p.id = s.project_id LEFT JOIN cards c ON c.id = s.last_card_id";
const READ = `SELECT ${COLUMNS} FROM schedules s ${JOINS}`;

export function postgresScheduleStore(pool: Pool): ScheduleStore {
  // Lock before the join: a waiting statement's original snapshot can predate the winner's card.
  const read = async (client: PoolClient, id: number) =>
    (await client.query<Schedule>(`${READ} WHERE s.id = $1`, [id])).rows[0] ?? null;
  async function lockRow(client: PoolClient, workspaceId: number, id: number) {
    const locked = await client.query(`SELECT s.id FROM schedules s JOIN projects p ON p.id = s.project_id
      WHERE s.id = $1 AND p.workspace_id = $2 FOR UPDATE OF s`, [id, workspaceId]);
    return locked.rowCount ? read(client, id) : null;
  }
  async function transaction<T>(client: PoolClient, work: () => Promise<T>) {
    await client.query("BEGIN");
    try {
      const result = await work();
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  // Discard on error: closing the session rolls back and releases all its locks, even on connection loss.
  async function connected<T>(work: (client: PoolClient) => Promise<T>) {
    const client = await pool.connect();
    try {
      const result = await work(client);
      client.release();
      return result;
    } catch (error) {
      client.release(true);
      throw error;
    }
  }
  const namespace = 0x53434844; // "SCHD", timer claims and owner edits
  return {
    async list(projectId) {
      return (await pool.query<Schedule>(`${READ} WHERE s.project_id = $1 ORDER BY s.id`, [projectId])).rows;
    },
    async insert(projectId, input, next) {
      const { rows } = await pool.query<Schedule>(
        `WITH s AS (
           INSERT INTO schedules(project_id, agent_id, title, brief, days, at, time_zone, next_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *
         ) SELECT ${COLUMNS} FROM s ${JOINS}`,
        [projectId, input.agentId, input.title, input.brief, input.days, input.at, input.timeZone, next],
      );
      return rows[0]!;
    },
    change(workspaceId, id, decide) {
      return connected(client => transaction(client, async () => {
        await client.query("SELECT pg_advisory_xact_lock($1, $2)", [namespace, id]);
        const row = await lockRow(client, workspaceId, id);
        if (!row) return null;
        const edit = await decide(row);
        if (edit === "delete") await client.query("DELETE FROM schedules WHERE id = $1", [id]);
        else if (edit) {
          await client.query(`UPDATE schedules SET title=$2, brief=$3, agent_id=$4, days=$5, at=$6,
            time_zone=$7, enabled=$8, next_at=$9, problem=NULL WHERE id=$1`,
            [id, edit.title, edit.brief, edit.agentId, edit.days, edit.at, edit.timeZone, edit.enabled, edit.nextAt]);
          return read(client, id);
        }
        return row;
      }));
    },
    async removeAgents(workspaceId, agentIds) {
      await pool.query(`DELETE FROM schedules s USING projects p WHERE p.id = s.project_id
        AND p.workspace_id = $1 AND s.agent_id = ANY($2::int[])`, [workspaceId, agentIds]);
    },
    async pauseAgent(workspaceId, agentId, reason) {
      return (await pool.query<Schedule>(
        `WITH s AS (UPDATE schedules s SET enabled = false, next_at = NULL, problem = $3 FROM projects p
           WHERE p.id = s.project_id AND p.workspace_id = $1 AND s.agent_id = $2 AND s.enabled RETURNING s.*)
         SELECT ${COLUMNS} FROM s ${JOINS}`, [workspaceId, agentId, reason],
      )).rows;
    },
    async due(now) {
      return (await pool.query<Schedule>(`${READ} WHERE s.enabled AND s.next_at <= $1 ORDER BY s.next_at, s.id`, [now])).rows;
    },
    fire(workspaceId, id, timer, decide) {
      return connected(async client => {
        if (timer) {
          const { rows } = await client.query("SELECT pg_try_advisory_lock($1, $2) AS won", [namespace, id]);
          if (!rows[0].won) return null;
        }
        try {
          let next: Date | undefined;
          if (timer) {
            const current = await read(client, id);
            if (current?.nextAt?.getTime() !== timer.due.getTime()) return null;
            next = timer.next(current);
            const claim = await client.query("UPDATE schedules SET next_at=$3 WHERE id=$1 AND enabled AND next_at=$2",
              [id, timer.due, next]);
            if (!claim.rowCount) return null;
          }
          return await transaction(client, async () => {
            const row = await lockRow(client, workspaceId, id);
            if (!row || (next && row.nextAt?.getTime() !== next.getTime())) return null;
            const { rows: [owner] } = await client.query("SELECT staff_active_human($1) AS allowed", [row.agentId]);
            const decision = !owner.allowed
              ? { state: "skipped" as const, problem: "This agent is unavailable." }
              : await decide(row, postgresCardStore(client), settleOnClient(client));
            switch (decision.state) {
              case "removed":
                await client.query("DELETE FROM schedules WHERE id=$1", [id]);
                return { decision, schedule: null };
              case "paused":
                await client.query("UPDATE schedules SET enabled=false, next_at=NULL, problem=$2 WHERE id=$1", [id, decision.problem]);
                break;
              case "skipped":
                await client.query("UPDATE schedules SET problem=$2 WHERE id=$1", [id, decision.problem]);
                break;
              case "created":
                await client.query("UPDATE schedules SET last_card_id=$2, problem=$3 WHERE id=$1", [id, decision.cardId, decision.problem]);
            }
            return { decision, schedule: await read(client, id) };
          });
        } finally {
          if (timer) await client.query("SELECT pg_advisory_unlock($1, $2)", [namespace, id]);
        }
      });
    },
  };
}
