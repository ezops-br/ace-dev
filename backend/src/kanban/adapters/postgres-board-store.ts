import type { Pool, PoolClient } from "pg";
import type { BoardStore } from "../application/ports.js";
import type { Label, Review } from "../domain/board.js";
import { cardNotFound } from "../domain/card.js";
import { Invalid, NotFound } from "../domain/errors.js";
import { postgresCardStore } from "./postgres-card-store.js";
import { postgresCommentStore } from "./postgres-comment-store.js";
import { settleOnClient } from "./postgres-run-store.js";

const REVIEW = 'occurrence, decision, reason, actor_id AS "actorId", actor_name AS "actorName", image IS NOT NULL AS "hasImage", created_at AS "createdAt"';
type ReviewRow = Omit<Review, "createdAt"> & { createdAt: Date };
const receipt = ({ hasImage, createdAt, occurrence, decision, reason, actorId, actorName }: ReviewRow): Review =>
  ({ occurrence, decision, reason, actorId, actorName, createdAt: createdAt.toISOString(), ...(hasImage && { hasImage }) });

export function postgresBoardStore(pool: Pool): BoardStore {
  async function transaction<T>(work: (db: PoolClient) => Promise<T>) {
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      const result = await work(db);
      await db.query("COMMIT");
      return result;
    } catch (error) {
      await db.query("ROLLBACK");
      // The Story close gate identifies the unfinished Task in its public error.
      if (error instanceof Error && "code" in error && error.code === "P0034") throw new Invalid(error.message);
      throw error;
    } finally {
      db.release();
    }
  }
  return {
    async labels(p) {
      return (await pool.query<Label>("SELECT id, name FROM project_labels WHERE project_id=$1 ORDER BY lower(name), id", [p])).rows;
    },
    async createLabel(p, name) {
      return (await pool.query<Label>(`INSERT INTO project_labels(project_id, name) VALUES ($1,$2)
        ON CONFLICT (project_id, lower(name)) DO UPDATE SET name=project_labels.name RETURNING id, name`, [p, name])).rows[0]!;
    },
    async setLabels(p, card, ids) {
      await transaction(async db => {
        const found = await db.query("SELECT id FROM cards WHERE id=$1 AND project_id=$2 FOR UPDATE", [card, p]);
        if (!found.rowCount) throw cardNotFound(card);
        const labels = await db.query("SELECT id FROM project_labels WHERE project_id=$1 AND id=ANY($2::int[])", [p, ids]);
        if (labels.rowCount !== ids.length) throw new NotFound("Label not found in this project.");
        await db.query("DELETE FROM card_labels WHERE card_id=$1 AND NOT(label_id=ANY($2::int[]))", [card, ids]);
        await db.query(`INSERT INTO card_labels(project_id, card_id, label_id)
          SELECT $1,$2,id FROM unnest($3::int[]) AS id ON CONFLICT DO NOTHING`, [p, card, ids]);
      });
    },
    async reorder(p, column, order) {
      await transaction(async db => {
        // Lock in id order. Sort the locked values after waiting for other editors.
        const { rows } = await db.query<{ id: number; rank: number | null; created: Date }>(
          'SELECT id, manual_rank AS rank, created_at AS created FROM cards WHERE project_id=$1 AND status=$2 ORDER BY id FOR UPDATE',
          [p, column]);
        rows.sort((a,b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || +a.created - +b.created || a.id - b.id);
        const ids = order(rows.map(row => row.id));
        await db.query(`UPDATE cards c SET manual_rank=o.rank FROM unnest($1::int[]) WITH ORDINALITY AS o(id,rank)
          WHERE c.id=o.id AND c.manual_rank IS DISTINCT FROM o.rank`, [ids]);
      });
    },
    async reviewImage(cardId, occurrence) {
      const { rows } = await pool.query<{ image: Buffer }>(
        "SELECT image FROM card_reviews WHERE card_id=$1 AND occurrence=$2 AND image IS NOT NULL", [cardId, occurrence],
      );
      if (!rows[0]) throw new NotFound("Image not found.");
      return rows[0].image.toString("base64");
    },
    async reviews(id) {
      return (await pool.query<ReviewRow>(`SELECT ${REVIEW} FROM card_reviews WHERE card_id=$1 ORDER BY occurrence DESC`, [id])).rows.map(receipt);
    },
    review(id, input, actor, decide, settle) {
      return transaction(async db => {
        if (!(await db.query("SELECT id FROM cards WHERE id=$1 FOR UPDATE", [id])).rowCount) throw cardNotFound(id);
        const cards = postgresCardStore(db);
        const current = (await cards.find(id))!;
        const prior = (await db.query<ReviewRow & { same: boolean }>(
          `SELECT ${REVIEW}, image IS NOT DISTINCT FROM decode($3,'base64') AS same
           FROM card_reviews WHERE card_id=$1 AND occurrence=$2`, [id, input.occurrence, input.image ?? null])).rows[0];
        if (prior && !prior.same) throw new Invalid("This review already has a decision. Reload the card.");
        const status = decide(current, prior && receipt(prior));
        if (status === null) return receipt(prior!);
        const changed = (await cards.update(id, { status }))!;
        if (input.decision === "request_changes") {
          await postgresCommentStore(db).insert({ cardId: id, author: { ...actor, kind: "human" }, body: input.reason });
        }
        const saved = await db.query<ReviewRow>(
          `INSERT INTO card_reviews(card_id, occurrence, decision, reason, actor_id, actor_name, image, pending_image_agent)
           VALUES ($1,$2,$3,$4,$5,$6,decode($7,'base64'),$8) RETURNING ${REVIEW}`,
          [id, input.occurrence, input.decision, input.reason, actor.id, actor.name, input.image ?? null, input.image ? changed.assigneeId : null],
        );
        await settle(changed, settleOnClient(db));
        return receipt(saved.rows[0]!);
      });
    },
  };
}
