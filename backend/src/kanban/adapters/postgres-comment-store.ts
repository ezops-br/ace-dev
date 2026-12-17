import type { Pool } from "pg";
import type { CommentStore } from "../application/ports.js";
import { type AuthorKind, type Comment, type MentionLink, mentionNotFound } from "../domain/comment.js";

type Row = {
  id: number;
  card_id: number;
  author_id: number;
  author_name: string;
  author_kind: AuthorKind;
  body: string;
  created_at: Date;
  mention_user_id: number | null;
  mention_name: string | null;
  is_run_failure: boolean;
};

function toComment(row: Row): Comment {
  return {
    id: row.id,
    cardId: row.card_id,
    author: { id: row.author_id, name: row.author_name, kind: row.author_kind },
    body: row.body,
    createdAt: row.created_at.toISOString(),
    ...(row.mention_user_id !== null && row.mention_name !== null && {
      mention: { id: row.mention_user_id, name: row.mention_name },
    }),
    ...(row.is_run_failure && { isRunFailure: true as const }),
  };
}

/** `pool` is the database, or one transaction's connection. */
export function postgresCommentStore(pool: Pick<Pool, "query">): CommentStore {
  return {
    async insert(comment) {
      const { cardId, author, body, mention, isRunFailure = false } = comment;
      const values = [cardId, author.id, author.name, author.kind, body, isRunFailure];
      if (mention) {
        const { rows } = await pool.query<Row>(
          `INSERT INTO comments (card_id, author_id, author_name, author_kind, body, is_run_failure, mention_user_id, mention_name)
           SELECT $1, $2, $3, $4, $5, $6, u.id, u.name
           FROM cards c JOIN projects p ON p.id = c.project_id
           JOIN workspace_members m ON m.workspace_id = p.workspace_id AND m.user_id = $7
           JOIN users u ON u.id = m.user_id
           WHERE c.id = $1 AND u.kind = 'human'
           FOR KEY SHARE OF m
           RETURNING *`,
          [...values, mention.id],
        );
        if (!rows[0]) throw mentionNotFound();
        return toComment(rows[0]);
      }
      const { rows } = await pool.query<Row>(
        `INSERT INTO comments (card_id, author_id, author_name, author_kind, body, is_run_failure)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        values,
      );
      return toComment(rows[0]!);
    },

    async find(cardId, commentId) {
      const { rows } = await pool.query<Row>("SELECT * FROM comments WHERE card_id = $1 AND id = $2", [cardId, commentId]);
      return rows[0] ? toComment(rows[0]) : null;
    },

    async mentions(workspaceId, userId) {
      const { rows } = await pool.query<MentionLink>(
        `SELECT n.card_id AS "cardId", n.id AS "commentId", n.author_name AS "authorName"
         FROM comments n JOIN cards c ON c.id = n.card_id JOIN projects p ON p.id = c.project_id
         JOIN workspace_members m ON m.workspace_id = p.workspace_id AND m.user_id = n.mention_user_id
         WHERE p.workspace_id = $1 AND m.user_id = $2 ORDER BY n.id DESC`,
        [workspaceId, userId],
      );
      return rows;
    },

    async list(cardId) {
      const { rows } = await pool.query<Row>("SELECT * FROM comments WHERE card_id = $1 ORDER BY id", [
        cardId,
      ]);
      return rows.map(toComment);
    },
  };
}
