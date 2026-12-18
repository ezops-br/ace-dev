import type { Member } from "./card.js";
import { Invalid, NotFound } from "./errors.js";

export type AuthorKind = "human" | "agent";

/**
 * Who wrote a comment. It is always the caller, never an input. The name and the kind are kept
 * with the comment, so a reader can tell a person's words from an agent's.
 */
export type Author = { id: number; name: string; kind: AuthorKind };
export type Mention = Pick<Author, "id" | "name">;
export type MentionLink = { cardId: number; commentId: number; authorName: string };

/** One message in the conversation on a card. */
export type Comment = {
  id: number;
  cardId: number;
  author: Author;
  body: string;
  createdAt: string;
  mention?: Mention;
  isRunFailure?: true;
};

export function mentionNotFound(): NotFound {
  return new NotFound("That teammate is no longer available to mention.");
}

export function checkMention(author: Author, id: number, members: Member[]): Mention {
  const member = members.find((member) => member.id === id && member.kind === "human");
  if (author.kind !== "human" || author.id === id || !member) throw mentionNotFound();
  return { id: member.id, name: member.name };
}

export function checkBody(body: string): string {
  if (body.trim() === "") throw new Invalid("Comment must not be empty.");
  return body;
}

/** What the author of a comment is to the agent that reads it. An agent follows its owner, not every human. */
export const FROM = ["your_owner", "another_human", "agent"] as const;
export type From = (typeof FROM)[number];

/** `ownerId` is the owner of the reading agent. */
export function from(author: Pick<Author, "id" | "kind">, ownerId: number | null): From {
  if (author.kind === "agent") return "agent";
  return author.id === ownerId ? "your_owner" : "another_human";
}

/** A comment as one agent reads it. `from` is a view for that reader and is never stored. */
export type CommentRead = Comment & { from: From };

export function readBy(comment: Comment, ownerId: number | null): CommentRead {
  return { ...comment, from: from(comment.author, ownerId) };
}
