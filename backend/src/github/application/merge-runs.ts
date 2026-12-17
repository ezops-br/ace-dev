import { GitHubDown } from "../domain/access.js";
import { PR_READ_PERMISSIONS, pullKey, pullOf, pullState, type Pull } from "../domain/pull.js";
import { WORKFLOW_READ_PERMISSIONS, type MergeReads, type PullWorkflows, type Workflow } from "../domain/workflow.js";
import type { GitHubApp, GitHubStore, Installation } from "./ports.js";

const temporary: PullWorkflows = { temporary: true, note: "GitHub did not answer. ACE asks again in 30 seconds." };
const limited: PullWorkflows = { temporary: true, note: "GitHub limited requests. ACE will try again after the limit resets." };

async function repoReader(app: GitHubApp, repo: string, linked: Installation[]) {
  const cover = await app.installationOf(repo);
  const installation = linked.find(item => item.id === cover?.id);
  if (!cover || !installation) return null;
  const names = [repo.split("/")[1]!];
  let actions = cover.actions;
  let token: string | null;
  try {
    token = await app.token(cover.id, names, actions ? WORKFLOW_READ_PERMISSIONS : PR_READ_PERMISSIONS);
  } catch (error) {
    if (!(error instanceof GitHubDown) || error.retryAfterMs || !actions || ![403, 422].includes(error.status ?? 0)) throw error;
    // Approval may have changed since the installation lookup. Only attribute a verified missing grant.
    const current = await app.installationOf(repo);
    if (current?.id !== cover.id) return null;
    if (current.actions) throw error;
    actions = false;
    token = await app.token(cover.id, names, PR_READ_PERMISSIONS);
  }
  if (!token) return null;
  return { token, actions, account: installation.account };
}

export async function mergeRuns(app: GitHubApp, store: GitHubStore, workspaceId: number, urls: string[]): Promise<MergeReads> {
  const linked = await store.list(workspaceId);
  if (!linked.length) return { state: "no_installation", byUrl: {} };
  const repos = new Map<string, Map<number, Pull>>();
  for (const url of urls) {
    const pull = pullOf(url);
    if (!pull) continue;
    const pulls = repos.get(pull.repo) ?? new Map<number, Pull>();
    pulls.set(pull.number, pull);
    repos.set(pull.repo, pulls);
  }
  const answers = new Map<string, PullWorkflows>();
  let retryAfterMs: number | undefined;
  function failure(error: unknown): PullWorkflows {
    if (!(error instanceof GitHubDown)) throw error;
    if (error.retryAfterMs) {
      retryAfterMs = error.retryAfterMs;
      return limited;
    }
    if (error.status === 403 || error.status === 404) return { note: "GitHub did not grant access to this resource." };
    return temporary;
  }

  for (const [repo, pulls] of repos) {
    if (retryAfterMs) break;
    let reader;
    try {
      reader = await repoReader(app, repo, linked);
    } catch (error) {
      const result = failure(error);
      for (const pull of pulls.values()) answers.set(pullKey(pull), result);
      continue;
    }
    const bySha = new Map<string, Workflow[]>();
    for (const pull of pulls.values()) {
      if (retryAfterMs) break;
      const key = pullKey(pull);
      if (!reader) {
        answers.set(key, { note: `No GitHub installation of this workspace reaches ${repo}.` });
        continue;
      }
      let state: PullWorkflows["state"];
      try {
        const pr = await app.pull(reader.token, repo, pull.number);
        if (!pr) {
          answers.set(key, { note: "GitHub could not find this pull request." });
          continue;
        }
        state = pullState(pr);
        if (state !== "merged") answers.set(key, { state });
        else if (!reader.actions) answers.set(key, { state, ...(pr.mergeSha ? { mergeSha: pr.mergeSha } : {}),
          note: `The owner of the GitHub account ${reader.account} must accept ACE's new permission, Actions: read, on GitHub.` });
        else if (!pr.mergeSha) answers.set(key, { state, ...temporary });
        else {
          const workflows = bySha.get(pr.mergeSha) ?? await app.workflows(reader.token, repo, pr.mergeSha);
          bySha.set(pr.mergeSha, workflows);
          answers.set(key, { state, mergeSha: pr.mergeSha, workflows });
        }
      } catch (error) {
        answers.set(key, { state, ...failure(error) });
      }
    }
  }
  const byUrl = Object.fromEntries(urls.map(url => {
    const pull = pullOf(url);
    return [url, pull ? answers.get(pullKey(pull)) ?? limited : { note: "This address is not a GitHub pull request." }];
  }));
  if (Object.values(byUrl).every(result => result.temporary)) {
    return { state: retryAfterMs ? "rate_limited" : "temporarily_unavailable", byUrl: {}, retryAfterMs };
  }
  return { state: "ready", byUrl, retryAfterMs };
}
