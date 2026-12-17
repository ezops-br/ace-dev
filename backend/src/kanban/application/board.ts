import { checkReviewImage, checkReviewer, labelName, placedOrder, reviewStatus, type Placement, type ReviewInput } from "../domain/board.js";
import { withAssignee } from "../domain/card.js";
import { Invalid } from "../domain/errors.js";
import type { Actor } from "../domain/permission.js";
import { inWorkspace, projectNotFound } from "../domain/project.js";
import type { Cards } from "./cards.js";
import type { BoardStore, Members, ProjectStore } from "./ports.js";
import type { SettleChange } from "./runs.js";

export function board(store: BoardStore, projects: ProjectStore, cards: Cards, members: Members, settleChange: SettleChange) {
  async function checkProject(workspaceId: number, projectId: number) {
    const project = await projects.find(projectId);
    if (!project || !inWorkspace(project, workspaceId)) throw projectNotFound(projectId);
  }

  return {
    async labels(workspaceId: number, projectId: number) {
      await checkProject(workspaceId, projectId);
      return store.labels(projectId);
    },
    async createLabel(workspaceId: number, projectId: number, name: string) {
      await checkProject(workspaceId, projectId);
      return store.createLabel(projectId, labelName(name));
    },
    async setLabels(workspaceId: number, cardId: number, ids: number[]) {
      const card = await cards.read(workspaceId, cardId);
      await store.setLabels(card.projectId, cardId, [...new Set(ids)]);
    },
    async order(workspaceId: number, projectId: number, column: "backlog" | "todo", placement: Placement) {
      await checkProject(workspaceId, projectId);
      await store.reorder(projectId, column, ids => placedOrder(ids, placement));
    },
    async reviewImage(workspaceId: number, cardId: number, occurrence: number) {
      await cards.read(workspaceId, cardId);
      return store.reviewImage(cardId, occurrence);
    },
    async reviews(workspaceId: number, cardId: number) {
      await cards.read(workspaceId, cardId);
      return store.reviews(cardId);
    },
    async review(workspaceId: number, cardId: number, actor: Actor & { name: string }, submitted: ReviewInput) {
      await cards.read(workspaceId, cardId);
      checkReviewer(actor);
      await checkReviewImage(submitted);
      const input = { ...submitted, reason: submitted.reason.trim() };
      const all = await members.list(workspaceId);
      let afterCommit: (() => Promise<void>) | undefined;
      const receipt = await store.review(cardId, input, { id: actor.userId, name: actor.name },
        (card, prior) => reviewStatus(input, actor.userId, prior, card.status, card.reviewOccurrence ?? 0),
        async (stored, save) => {
          const card = withAssignee(stored, all);
          const result = await settleChange(workspaceId, card, actor, { status: card.status }, save);
          if (result.refusal) throw new Invalid(result.refusal);
          afterCommit = result.afterSave;
        });
      await afterCommit?.();
      return receipt;
    },
  };
}
