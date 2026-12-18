import { cardNotFound } from "../domain/card.js";
import { gaveState, prKey, wordsToSave } from "../domain/pr.js";
import { inWorkspace, projectNotFound } from "../domain/project.js";
import type { MergeReads, PullWorkflows } from "../../github/domain/workflow.js";
import type { CardStore, CodeHost, ProjectStore } from "./ports.js";

export type PrChecks = ReturnType<typeof prChecks>;

/** One PR of the card page's panel, with what ran after its merge. */
export type MergeGroup = { id: number; url: string } & PullWorkflows;

/** The card page's panel: the reason when it can not be read, or one group per PR. */
export type MergePanel = {
  state: MergeReads["state"] | "app_off";
  groups: MergeGroup[];
  retryAfterMs?: number;
};

/**
 * Reads the state of the due PRs from the code host and saves the words on the link rows. The web
 * calls these on their own, never inside the 3-second answers: the board for its project, the card
 * page for its card. Each takes the caller's workspace id first and passes the workspace wall. Each
 * returns how many PRs (not rows) got a state from the host: 0 when none was due, the server has no
 * code host, the host reaches none of them, or it did not answer. A PR it does not reach still loses
 * its word. A row that took `merged` from another row of its PR was not read, so it is not counted.
 */
export function prChecks(store: CardStore, projects: ProjectStore, host: CodeHost | null) {
  async function check(workspaceId: number, of: { projectId: number } | { cardId: number }): Promise<number> {
    if (host === null) return 0;
    const due = await store.claimDuePrs(workspaceId, of);
    if (due.length === 0) return 0;
    // One read for each PR, with one of its addresses. All its rows get the word.
    const asked = new Map(due.map(({ url }) => [prKey(url), url]));
    const reads = await host.prStates(workspaceId, [...asked.values()]);
    const words = wordsToSave(due.map(({ id, url }) => ({ id, read: reads[asked.get(prKey(url))!] ?? "unanswered" })));
    await store.setPrStates(words);
    return [...asked.values()].filter((url) => gaveState(reads[url] ?? "unanswered")).length;
  }

  async function visibleCard(workspaceId: number, cardId: number) {
    const card = await store.find(cardId);
    const project = card && (await projects.find(card.projectId));
    if (!card || !project || !inWorkspace(project, workspaceId)) throw cardNotFound(cardId);
    return card;
  }
  return {
    async pipelines(workspaceId: number, cardId: number): Promise<MergePanel> {
      const { prs } = await visibleCard(workspaceId, cardId);
      if (!prs.length) return { state: "ready", groups: [] };
      if (!host) return { state: "app_off", groups: [] };
      const { byUrl, ...panel } = await host.mergeRuns(workspaceId, prs.map(pr => pr.url));
      return { ...panel, groups: panel.state === "ready" ? prs.map(({ id, url }) => ({ id, url, ...byUrl[url] })) : [] };
    },
    /** The review and conflicts of the card's open PRs, read live. Nothing is saved: the tile does not change. */
    async review(workspaceId: number, cardId: number) {
      const { prs } = await visibleCard(workspaceId, cardId);
      if (!prs.length) return { state: "ready", groups: [] };
      if (!host) return { state: "app_off", groups: [] };
      // `merged` is final and can not have an open review line: the saved word spares its read.
      const open = prs.filter(({ state }) => state !== "merged");
      if (!open.length) return { state: "ready", groups: [] };
      const { byUrl, ...panel } = await host.prReviews(workspaceId, open.map(pr => pr.url));
      return {
        ...panel,
        groups: open.flatMap(({ id, url }) => {
          const answer = byUrl[url];
          return answer ? [{ id, url, ...answer }] : [];
        }),
      };
    },
    async project(workspaceId: number, projectId: number): Promise<number> {
      const project = await projects.find(projectId);
      if (!project || !inWorkspace(project, workspaceId)) throw projectNotFound(projectId);
      return check(workspaceId, { projectId });
    },

    async card(workspaceId: number, cardId: number): Promise<number> {
      await visibleCard(workspaceId, cardId);
      return check(workspaceId, { cardId });
    },
  };
}
