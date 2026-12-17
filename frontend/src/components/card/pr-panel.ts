// Rules of the Pull requests panel on the card page. Pure, so they have tests.
import type { MergeGroup, MergePanel, ReviewGroup } from "../../api";

/** How often a panel that is not final is read again. */
export const POLL_MS = 30_000;
/** The wait before the one extra read of a PR whose conflicts GitHub still computes. */
export const REVIEW_RETRY_MS = 5_000;

export const DOWN = "GitHub did not answer. ACE asks again in 30 seconds.";
export const LIMITED = "GitHub limited requests. ACE will try again after the limit resets.";

/**
 * The wait before the next read of the workflows, or false to stop. A refusal below 500 is final.
 * Else it goes on while GitHub is not final: it asked for a wait, it did not answer, a group is
 * temporary, or a workflow is still running.
 */
export function mergePollDelay(data: MergePanel | undefined, error: { status?: number; message?: string } | null): number | false {
  if (error) return typeof error.status === "number" && error.status < 500 ? false : POLL_MS;
  if (data?.retryAfterMs) return Math.max(POLL_MS, data.retryAfterMs);
  const open =
    data?.state === "temporarily_unavailable" ||
    data?.groups.some((group) => group.temporary || group.workflows?.some((run) => run.result === "running"));
  return open ? POLL_MS : false;
}

/**
 * What the panel says instead of its PR blocks, or null when it shows the blocks. `connect`: the
 * line ends with a link to Integrations (only the owner can connect GitHub).
 */
export function panelNote(input: {
  panel: MergePanel | undefined;
  error: { status?: number; message: string } | null;
  owner: boolean;
}): { text: string; connect?: true } | null {
  const { panel, error, owner } = input;
  if (error) return { text: typeof error.status === "number" && error.status < 500 ? error.message : DOWN };
  if (!panel) return { text: "Loading." };
  switch (panel.state) {
    case "app_off":
      return { text: "This ACE server has no GitHub App, so it can not show what ran after a merge." };
    case "no_installation":
      return owner
        ? { text: "Connect GitHub to see what ran after a merge:", connect: true }
        : { text: "Connect GitHub to see what ran after a merge. An owner of this workspace can do it on Integrations." };
    case "temporarily_unavailable":
      return { text: DOWN };
    case "rate_limited":
      return { text: LIMITED };
    default:
      return null;
  }
}

/** The line under a PR that has no workflow to show: the server's note, else what comes next. */
export function pullHint(group: MergeGroup): string {
  if (group.note) return group.note;
  if (group.state === "merged") return "No workflow has run on this merge yet.";
  if (group.state === "closed") return "Closed with no merge. Nothing ran from it.";
  return "Its workflows show here after the merge.";
}

/** A review line needs a person when the reviewer asked for changes or the PR conflicts with its base. */
export const reviewNeedsPerson = (review: ReviewGroup) =>
  review.review === "changes_requested" || review.conflicts === "conflicts";
