import type { Status } from "./card.js";
import { checkImage } from "./image.js";
import { Forbidden, Invalid } from "./errors.js";
import type { Actor } from "./permission.js";

export type Label = { id: number; name: string };
export type ReviewInput = { image?: string; occurrence: number; decision: "approve" | "request_changes"; reason: string };
export type Review = Omit<ReviewInput, "image"> & { hasImage?: true; actorId: number; actorName: string; createdAt: string };
export type Placement = { cardId: number; anchorId: number; side: "before" | "after" };

export function labelName(name: string) {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 80) throw new Invalid("Use a label name between 1 and 80 characters.");
  return trimmed;
}

export function checkReviewer(actor: Actor) {
  if (actor.kind !== "human") throw new Forbidden("Only a human can review a card.");
}

export async function checkReviewImage(input: ReviewInput) {
  if (await checkImage(input.image) && input.decision !== "request_changes") {
    throw new Invalid("Attach an image when requesting changes.");
  }
}

// An exact retry acknowledges the old decision even if the card has since returned to review.
export function reviewStatus(input: ReviewInput, actorId: number, prior: Review | undefined, status: Status, occurrence: number) {
  if (prior) {
    if (prior.actorId === actorId && prior.reason === input.reason && prior.decision === input.decision) return null;
    throw new Invalid("This review already has a decision. Reload the card.");
  }
  if (status !== "review" || occurrence !== input.occurrence) throw new Invalid("This review has ended. Reload the card.");
  if (!input.reason.trim()) throw new Invalid("Enter a reason for your decision.");
  return input.decision === "approve" ? "done" : "in_progress";
}

export function placedOrder(ids: number[], move: Placement): number[] {
  if (move.cardId === move.anchorId || !ids.includes(move.cardId) || !ids.includes(move.anchorId)) {
    throw new Invalid("Choose two different cards in the same column.");
  }
  const ordered = ids.filter(id => id !== move.cardId);
  ordered.splice(ordered.indexOf(move.anchorId) + (move.side === "after" ? 1 : 0), 0, move.cardId);
  return ordered;
}
