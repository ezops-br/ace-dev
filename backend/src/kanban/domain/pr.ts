// The state of a card's PR: a word for the board, read from the code host (GitHub today). It is
// for display only: no rule decides on a word that can still change. `merged` is final.

export const PR_STATES = ["open", "draft", "merged", "closed"] as const;

export type PrState = (typeof PR_STATES)[number];

/**
 * What the code host says of one PR now: its state; `unknown` when no code host of the card's
 * workspace reaches it, or the address is not a PR the host knows; `unanswered` when the host did
 * not answer this time.
 */
export type PrRead = PrState | "unknown" | "unanswered";

/** The host gave a state: it answered, and it reaches the PR. */
export function gaveState(read: PrRead): read is PrState {
  return (PR_STATES as readonly string[]).includes(read);
}

/** A PR is read at most once in this many seconds, for the whole workspace. */
export const PR_CHECK_SECONDS = 60;

/**
 * Two addresses are one PR when they differ only in case or in a last "/". Cards can link one PR
 * with both: the PR is read once for all of them. The code host reads more (for GitHub: the owner,
 * the name and the number), and for every address it reads, two equal keys are the same PR.
 */
export function prKey(url: string): string {
  return url.toLowerCase().replace(/\/$/, "");
}

/**
 * A PR merged on one card of the workspace is merged on every card that links it, and it is never
 * read again: merged is final. Its other rows take the word with no read. `rows`: all its rows in
 * the workspace.
 */
export function knownMerged(rows: { state: PrState | null }[]): boolean {
  return rows.some(({ state }) => state === "merged");
}

/**
 * A PR is due for a read when it is not known as merged and no check claimed one of its rows, on any
 * card of the workspace, in the last PR_CHECK_SECONDS. A PR never checked is due. A check claims
 * every row of a due PR.
 */
export function isDue(rows: { state: PrState | null; checkedAt: Date | null }[], now: Date): boolean {
  const recent = (at: Date | null) => at !== null && now.getTime() - at.getTime() < PR_CHECK_SECONDS * 1000;
  return !knownMerged(rows) && !rows.some(({ checkedAt }) => recent(checkedAt));
}

/**
 * The words to save after a check. A PR the host did not answer for keeps the word it had: a short
 * failure, like a limit or a timeout, changes nothing. A PR the host does not reach has no word, so
 * its row is as before step 27.
 */
export function wordsToSave(reads: { id: number; read: PrRead }[]): { id: number; state: PrState | null }[] {
  return reads.flatMap(({ id, read }) => (read === "unanswered" ? [] : [{ id, state: read === "unknown" ? null : read }]));
}
