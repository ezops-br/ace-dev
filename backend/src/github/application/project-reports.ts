import type { GitHubApp, GitHubStore } from "./ports.js";
import { readerOf } from "./pr-reviews.js";
import { pullState } from "../domain/pull.js";
import { conflictStateOf, reviewStateOf } from "../domain/review.js";

export async function deploymentReport(app: GitHubApp, store: GitHubStore, workspaceId: number, repo: string) {
  const reader = await readerOf(app, repo, await store.list(workspaceId), { deployments: "read" });
  if (!reader) return { accessible: false } as const;
  return { accessible: true, deployment: await app.latestDeployment(reader.token, repo) } as const;
}

export async function pullReport(
  app: GitHubApp,
  store: GitHubStore,
  workspaceId: number,
  repo: string,
  number: number,
) {
  const reader = await readerOf(app, repo, await store.list(workspaceId));
  if (!reader) return null;
  const pr = await app.pull(reader.token, repo, number);
  if (!pr) return null;
  const facts: Record<string, string> = { Repository: repo, "Pull request": String(number) };
  if (pr.base) facts["Base branch"] = pr.base;
  if (pr.headSha) facts.Revision = pr.headSha;
  const status = pullState(pr);
  if (status === "open" || status === "draft") {
    facts.Review = reviewStateOf(await app.reviews(reader.token, repo, number)).replaceAll("_", " ");
    if (pr.mergeable !== undefined) facts.Conflicts = conflictStateOf(pr.mergeable);
  }
  return { title: pr.title || repo + " #" + number, status, facts };
}
