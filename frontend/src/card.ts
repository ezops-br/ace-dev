// Rules about a card that the board and its dialogs share. Pure, so they have tests.
import type { Card, Status } from "./api";

/** A move asks first when it stops work: the card has a run and leaves In progress. */
export const stopsWork = (card: Card, to: Status) => card.run !== null && to !== "in_progress";

/** What waits for this human: a review, a start, or an answer they can give. */
export function isYourMove(card: Card, myId: number | undefined) {
  const mine = (userId: number | null | undefined) => userId != null && userId === myId;
  const needsAnswer = card.assignee?.managed
    ? myId !== undefined && card.run?.wait?.answered === false
    : card.run?.waits === true && mine(card.assignee?.ownerId);
  return card.status === "review" || mine(card.startBy) || needsAnswer;
}
