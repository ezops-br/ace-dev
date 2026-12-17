// The review of a pull request and its conflicts, as ACE reads them when the card page opens
// (step 31). Nothing is stored and no rule decides on them.

/** The GitHub words of a review that ACE reads. GitHub's list also holds comments, which change no decision. */
export const REVIEW_STATES = ["APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED", "PENDING"] as const;

export type GitHubReviewState = (typeof REVIEW_STATES)[number];

/** One review as GitHub lists it: who wrote it and GitHub's word. */
export type ReviewAnswer = { login: string; state: GitHubReviewState };

/** ACE's three words of a review, and the words the card page shows. */
export type ReviewState = "approved" | "changes_requested" | "waiting";

/** Whether the PR's base branch can take it. `checking` is GitHub's null: it is still computing. */
export type ConflictState = "none" | "conflicts" | "checking";

/** What one open PR shows on the card: its review, its conflicts, and the base branch they are against. */
export type PullReview = { review: ReviewState; conflicts: ConflictState; base: string };

/**
 * The answer for a card's PRs: a word for each address the code host read, and why when it could
 * read none. A PR that could not be read is left out, so its group shows what it showed before.
 */
export type ReviewReads = {
  state: "ready" | "no_installation" | "temporarily_unavailable" | "rate_limited";
  byUrl: Record<string, PullReview>;
  retryAfterMs?: number;
};

/**
 * The last review of each reviewer decides. An approval or a request for changes counts until that
 * same reviewer dismisses it or writes another review; a comment changes nothing. A request for
 * changes wins over an approval, as GitHub decides it. No such review is a wait.
 */
export function reviewStateOf(reviews: ReviewAnswer[]): ReviewState {
  const last = new Map<string, ReviewState>();
  for (const { login, state } of reviews) {
    if (state === "APPROVED") last.set(login, "approved");
    else if (state === "CHANGES_REQUESTED") last.set(login, "changes_requested");
    else if (state === "DISMISSED") last.delete(login);
  }
  const states = [...last.values()];
  if (states.includes("changes_requested")) return "changes_requested";
  return states.includes("approved") ? "approved" : "waiting";
}

/** GitHub's `mergeable`: true, false, or null while GitHub computes it. */
export function conflictStateOf(mergeable: boolean | null): ConflictState {
  if (mergeable === true) return "none";
  if (mergeable === false) return "conflicts";
  return "checking";
}
