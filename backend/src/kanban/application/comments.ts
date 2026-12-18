import { type Author, type Comment, type CommentRead, checkBody, checkMention, readBy } from "../domain/comment.js";
import { NotFound } from "../domain/errors.js";
import type { Cards } from "./cards.js";
import type { CommentStore, Members } from "./ports.js";

export type Comments = ReturnType<typeof comments>;

/**
 * A comment belongs to a card, so both use cases pass the workspace wall through the card:
 * reading the card fails with "not found" for a card of another workspace.
 */
export function comments(store: CommentStore, cards: Pick<Cards, "read">, members: Members) {
  return {
    /** The author is the caller. The entrypoint takes it from the caller, never from the input. */
    async add(workspaceId: number, cardId: number, author: Author, body: string, mentionUserId?: number): Promise<Comment> {
      await cards.read(workspaceId, cardId);
      const clean = checkBody(body);
      const mention = mentionUserId === undefined ? undefined : checkMention(author, mentionUserId, await members.list(workspaceId));
      return store.insert({ cardId, author, body: clean, ...(mention && { mention }) });
    },

    async read(workspaceId: number, cardId: number, commentId: number): Promise<Comment> {
      await cards.read(workspaceId, cardId);
      const comment = await store.find(cardId, commentId);
      if (!comment) throw new NotFound("Comment not found.");
      return comment;
    },

    mentions: (workspaceId: number, userId: number) => store.mentions(workspaceId, userId),

    /** The comments of one card, oldest first. */
    async list(workspaceId: number, cardId: number): Promise<Comment[]> {
      await cards.read(workspaceId, cardId);
      return store.list(cardId);
    },

    /** The same comments as an agent reads them: each one says what its author is to that agent. */
    async listFor(workspaceId: number, cardId: number, agentId: number): Promise<CommentRead[]> {
      await cards.read(workspaceId, cardId);
      const [found, all] = await Promise.all([store.list(cardId), members.list(workspaceId)]);
      const ownerId = all.find((member) => member.id === agentId)?.ownerId ?? null;
      return found.map((comment) => readBy(comment, ownerId));
    },
  };
}
