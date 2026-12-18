/** Marks what waits for the signed in human: a review, a start or an answer. On the board tile and on the card page. */
export function YourMoveTag() {
  return (
    <span className="inline-flex h-[22px] shrink-0 items-center rounded-full bg-move px-2.5 text-xs font-semibold text-move-foreground">
      Your move
    </span>
  );
}
