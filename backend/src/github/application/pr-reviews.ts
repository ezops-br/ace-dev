import { GitHubDown } from "../domain/access.js";
import { PR_READ_PERMISSIONS, pullKey, pullOf, pullState, type Pull } from "../domain/pull.js";
import { conflictStateOf, reviewStateOf, type PullReview, type ReviewReads } from "../domain/review.js";
import type { GitHubApp, GitHubStore, Installation } from "./ports.js";

/**
 * The installation of the App that covers this repository and is linked to the workspace, with a
 * read-only token for that repository. Null when no linked installation reaches it.
 */
export async function readerOf(app: GitHubApp, repo: string, linked: Installation[], permission: typeof PR_READ_PERMISSIONS | {deployments:"read"} = PR_READ_PERMISSIONS) {
  const cover = await app.installationOf(repo);
  const installation = linked.find((item) => item.id === cover?.id);
  if (!cover || !installation) return null;
  const token = await app.token(cover.id, [repo.split("/")[1]!], permission);
  return token === null ? null : { token };
}

/**
 * The review and the conflicts of the card's open PRs, read now (kanban's port `CodeHost`). Only
 * through an installation linked to this workspace that reaches the repository; the base branch is
 * read in the same call as the state. A merged or closed PR, and one that could not be read, is left
 * out: its group shows what step 29 showed. The PRs are read one after another, as GitHub asks of
 * one client. When GitHub does not answer, the PRs not read yet stay out; when none was read, the
 * answer says why.
 */
export async function prReviews(app: GitHubApp, store: GitHubStore, workspaceId: number, urls: string[]): Promise<ReviewReads> {
  const pulls = [...new Map(urls.flatMap((url) => {
    const pull = pullOf(url);
    return pull ? [[pullKey(pull), pull] as const] : [];
  })).values()];
  if (pulls.length === 0) return { state: "ready", byUrl: {} };
  const linked = await store.list(workspaceId);
  if (linked.length === 0) return { state: "no_installation", byUrl: {} };

  const repos = new Map<string, Pull[]>();
  for (const pull of pulls) repos.set(pull.repo, [...(repos.get(pull.repo) ?? []), pull]);

  const answers = new Map<string, PullReview>();
  let retryAfterMs: number | undefined;
  let failed = false;
  function failure(error: unknown): void {
    if (!(error instanceof GitHubDown)) throw error;
    failed = true;
    if (error.retryAfterMs) retryAfterMs = error.retryAfterMs;
  }

  for (const [repo, repoPulls] of repos) {
    if (retryAfterMs) break;
    let reader: { token: string } | null;
    try {
      reader = await readerOf(app, repo, linked);
    } catch (error) {
      failure(error);
      continue;
    }
    if (reader === null) continue;
    for (const pull of repoPulls) {
      if (retryAfterMs) break;
      try {
        const pr = await app.pull(reader.token, repo, pull.number);
        if (pr === null) continue;
        const state = pullState(pr);
        if (state !== "open" && state !== "draft") continue;
        // GitHub's answer may hold only the old fields: leave this PR out, so its group keeps the
        // hint, and do not spend a review read on a line that can not be drawn.
        if (pr.base === undefined || pr.mergeable === undefined) continue;
        const reviews = await app.reviews(reader.token, repo, pull.number);
        answers.set(pullKey(pull), { review: reviewStateOf(reviews), conflicts: conflictStateOf(pr.mergeable), base: pr.base });
      } catch (error) {
        failure(error);
      }
    }
  }

  const byUrl = Object.fromEntries(urls.flatMap((url) => {
    const pull = pullOf(url);
    const answer = pull && answers.get(pullKey(pull));
    return answer ? [[url, answer] as const] : [];
  }));
  if (answers.size === 0 && failed) {
    const state = retryAfterMs ? "rate_limited" as const : "temporarily_unavailable" as const;
    return retryAfterMs ? { state, byUrl: {}, retryAfterMs } : { state, byUrl: {} };
  }
  return retryAfterMs ? { state: "ready", byUrl, retryAfterMs } : { state: "ready", byUrl };
}
