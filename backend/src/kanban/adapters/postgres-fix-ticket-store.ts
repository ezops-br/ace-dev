import type { Pool } from "pg";
import type { FixTicketStore } from "../application/ports.js";
import { postgresCardStore } from "./postgres-card-store.js";
import { postgresCommentStore } from "./postgres-comment-store.js";

/**
 * Writes the fix card and the comment on the card it came from in one transaction, over its own
 * connection. A failure in either statement rolls the other back, so a card never exists without
 * its source comment. An error releases the connection instead of keeping it.
 */
export function postgresFixTicketStore(pool: Pool): FixTicketStore {
  return {
    async insert(ticket) {
      const client = await pool.connect();
      let failed = false;
      try {
        await client.query("BEGIN");
        const card = await postgresCardStore(client).insert({
          projectId: ticket.projectId,
          title: ticket.title,
          description: ticket.description,
          status: ticket.status,
        });
        // The words can name the new card only now that it has an id.
        await postgresCommentStore(client).insert({
          cardId: ticket.sourceCardId,
          author: ticket.author,
          body: ticket.comment(card.id),
        });
        await client.query("COMMIT");
        return card;
      } catch (error) {
        failed = true;
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release(failed);
      }
    },
  };
}
