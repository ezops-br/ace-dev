import type { Pool, PoolClient } from "pg";
import type { RunStore } from "../application/ports.js";
import { Forbidden, Invalid } from "../domain/errors.js";
import { ACTIVE_STATES, MANAGED_START_DENIED, QUEUED, type Run, STEPS } from "../domain/run.js";

type Row = {
  id: number;
  card_id: number;
  managed_by: number | null;
  agent_id: number;
  state: Run["state"];
  start: Run["start"];
  engine: Run["engine"];
  wait: Run["wait"];
  created_at: Date;
};

function toRun(row: Row): Run {
  return {
    id: row.id,
    cardId: row.card_id,
    agentId: row.agent_id,
    state: row.state,
    ...(row.managed_by != null && { managedBy: row.managed_by }),
    start: row.start,
    engine: row.engine,
    wait: row.wait,
    createdAt: row.created_at.toISOString(),
  };
}

// The runs in one state ($1), of some agents ($2), on cards of one workspace ($3), with one start
// ($4) and, when it is not null, one id ($5), oldest first.
const OF_AGENTS = `SELECT r.id FROM runs r
  JOIN users a ON a.id = r.agent_id JOIN users h ON h.id = coalesce(a.owner_id,r.managed_by) AND NOT h.suspended
  JOIN cards c ON c.id = r.card_id
  JOIN projects p ON p.id = c.project_id
  WHERE r.state = $1 AND r.agent_id = ANY($2::int[]) AND p.workspace_id = $3
    AND (r.managed_by IS NULL OR ($5 = r.id AND EXISTS (
      SELECT FROM managed_run_authority m WHERE m.run_id=r.id AND m.token_hash IS NOT NULL)))
    AND r.start = $4 AND ($5::int IS NULL OR r.id = $5)`;

/** One statement. The row lock and SKIP LOCKED give a queued run to one caller only. The run is
 * claimed by the computer of the caller, so only that computer fails it when it starts again.
 * Only a run of an engine in $9 is taken, null for any: an older run of another engine is skipped,
 * not waited for. */
export const TAKE = `UPDATE runs SET state = $6, computer_name = $7
  WHERE id = (${OF_AGENTS} AND ($8::boolean OR NOT EXISTS (SELECT 1 FROM card_reviews v WHERE v.image_run_id=r.id))
    AND ($9::text[] IS NULL OR r.engine = ANY($9::text[]))
    ORDER BY r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED)
  RETURNING runs.*, (SELECT image FROM card_reviews WHERE card_id=runs.card_id AND image_run_id=runs.id) AS review_image`;

export type ReserveManaged = (client: PoolClient, runId: number, cardId: number, managedBy: number) => Promise<void>;

/** Apply the ordinary run settlement inside the caller's transaction. */
export function settleOnClient(client: PoolClient, reserveManaged?: ReserveManaged): RunStore["settle"] {
  return async (card, queueAs, decide) => {
    if (card.managedBy !== undefined && !reserveManaged) throw new Forbidden(MANAGED_START_DENIED);
    let ended: Run | null = null;
    let queued: Run | null = null;
    // Take the owner lock before run locks, in the same order as incident containment.
    const enabled = queueAs && card.assigneeId !== null
      ? (await client.query("SELECT staff_active_human($1) AS allowed", [card.managedBy ?? card.assigneeId])).rows[0].allowed
      : false;
    // The lock makes two settles of one card wait for each other.
    const current = await client.query(
      "SELECT 1 FROM cards WHERE id = $1 AND status = $2 AND assignee_id IS NOT DISTINCT FROM $3 FOR UPDATE",
      [card.id, card.status, card.assigneeId],
    );
    if (!current.rowCount && card.managedBy !== undefined) throw new Invalid("The card changed. Reload it before starting ACE.");
    if (current.rowCount === 1) {
      // The lock on the run makes a take of it wait, or be seen here.
      const { rows } = await client.query<Row>(
        "SELECT * FROM runs WHERE state = ANY($1::text[]) AND card_id = $2 FOR UPDATE",
        [ACTIVE_STATES, card.id],
      );
      const active = rows[0] ? toRun(rows[0]) : null;
      const { end, queueFor } = decide(active);
      if (active && end === "remove") await client.query("DELETE FROM runs WHERE id = $1", [active.id]);
      if (active && end && end !== "remove") {
        await client.query("UPDATE runs SET state = $2 WHERE id = $1", [active.id, STEPS[end].to]);
      }
      if (queueFor !== null) {
        // Keep an old run's settlement even when the replacement cannot start.
        if (!enabled) {
          if (!end) throw new Invalid("This agent is unavailable.");
          return { ended: active, queued: null, refusal: "This agent is unavailable." };
        }
        if (queueAs === "cloud") {
          const { rows } = await client.query("SELECT staff_hosted_admission() AS problem");
          if (rows[0].problem) return { ended: end ? active : null, queued: null, refusal: rows[0].problem };
        }
        // The run keeps the engine its agent has now, read in this statement: the board, a story,
        // a schedule and a direct change all queue here.
        const made = await client.query<Row>(
          `INSERT INTO runs (card_id, agent_id, state, start, managed_by, engine)
           SELECT $1::int, a.id, $3::text, $4::text, $5::int, a.engine FROM users a WHERE a.id = $2 RETURNING *`,
          [card.id, queueFor, QUEUED, queueAs, card.managedBy ?? null],
        );
        // The agent was removed since the card was read.
        if (!made.rows[0]) throw new Invalid("This agent is unavailable.");
        queued = toRun(made.rows[0]);
        if (card.managedBy !== undefined && reserveManaged) {
          await reserveManaged(client, queued.id, card.id, card.managedBy);
        }
        await client.query(`UPDATE card_reviews v SET pending_image_agent=NULL, image_run_id=$3 FROM cards c
          WHERE c.id=$1 AND v.card_id=c.id AND v.occurrence=c.review_occurrence AND v.pending_image_agent=$2`,
          [card.id, queueFor, queued.id]);
      }
      if (end) ended = active;
    }
    return { ended, queued };
  };
}

export function postgresRunStore(pool: Pool, reserveManaged?: ReserveManaged): RunStore {
  return {
    async managedAgentFor(workspaceId, humanId) {
      const { rows } = await pool.query("SELECT agent_id FROM managed_agent_grants WHERE workspace_id=$1 AND human_id=$2", [workspaceId, humanId]);
      return rows[0]?.agent_id ?? null;
    },

    async active(cardIds) {
      const { rows } = await pool.query<Row>(
        "SELECT * FROM runs WHERE state = ANY($1::text[]) AND card_id = ANY($2::int[])",
        [ACTIVE_STATES, cardIds],
      );
      return rows.map(toRun);
    },

    async settle(card, queueAs, decide) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await settleOnClient(client, reserveManaged)(card, queueAs, decide);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },

    async find(id) {
      const { rows } = await pool.query<Row>("SELECT * FROM runs WHERE id = $1", [id]);
      return rows[0] ? toRun(rows[0]) : null;
    },

    async take(agentIds, workspaceId, of, engines, computerName, images = false) {
      const { rows } = await pool.query<Row & { review_image: Buffer | null }>(TAKE, [
        STEPS.take.from,
        agentIds,
        workspaceId,
        of.start,
        of.id,
        STEPS.take.to,
        computerName, images, engines,
      ]);
      const row = rows[0];
      return row ? { ...toRun(row), ...(row.review_image && { reviewImage: row.review_image.toString("base64") }) } : null;
    },

    async running(agentIds, workspaceId, of, computerName) {
      const { rows } = await pool.query<Row>(
        `SELECT r.* FROM runs r WHERE r.id IN (${OF_AGENTS})
           AND ($6::text IS NULL OR r.computer_name = $6) ORDER BY r.id`,
        [STEPS.fail.from, agentIds, workspaceId, of.start, of.id, computerName],
      );
      return rows.map(toRun);
    },

    async move(id, step) {
      const { rows } = await pool.query<Row>("UPDATE runs SET state = $3 WHERE id = $1 AND state = $2 RETURNING *", [
        id,
        step.from,
        step.to,
      ]);
      return rows[0] ? toRun(rows[0]) : null;
    },

    async setWait(id, wait, from) {
      // jsonb compares by value, so `from` matches the stored wait whatever the order of its keys.
      const { rows } = await pool.query<Row>(
        `UPDATE runs SET wait = $3::jsonb
         WHERE id = $1 AND state = $2 AND ($4::jsonb IS NULL OR wait = $4::jsonb) RETURNING *`,
        [id, STEPS.fail.from, wait && JSON.stringify(wait), from === undefined ? null : JSON.stringify(from)],
      );
      return rows[0] ? toRun(rows[0]) : null;
    },
  };
}
