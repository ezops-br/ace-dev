import {
  type Card,
  type CardEdit,
  CardTextConflict,
  DEFAULT_STATUS,
  type Status,
  cardNotFound,
  checkEdit,
  checkAssignee,
  checkPrUrl,
  checkTitle,
  prNotFound,
  withAssignee,
} from "../domain/card.js";
import { type Actor, checkMay, checkMayAssign, checkMayPutIn } from "../domain/permission.js";
import { Invalid } from "../domain/errors.js";
import { checkNewTask, checkParent, checkStoryClose } from "../domain/story.js";
import { inWorkspace, projectNotFound } from "../domain/project.js";
import type { CardStore, Members, ProjectStore } from "./ports.js";

export type Cards = ReturnType<typeof cards>;

/**
 * Every use case takes the caller's workspace id first and passes the workspace wall
 * (`inWorkspace` in domain/project.ts) before it reads or writes anything. A use case with a
 * limit also takes the actor and asks domain/permission.ts, after the wall: a card of another
 * workspace is "not found" even for a caller who may not do the action.
 *
 * A card a human makes with no assignee starts with the agent they chose for new cards, or with
 * nobody. `managedAgent` says this edition has the workspace's ACE: then a human with no chosen
 * agent gets ACE.
 */
export function cards(store: CardStore, projects: ProjectStore, members: Members, managedAgent = false) {
  /** The wall for a project id: a project of another workspace is "not found". */
  async function checkProject(workspaceId: number, projectId: number): Promise<void> {
    const project = await projects.find(projectId);
    if (!project || !inWorkspace(project, workspaceId)) throw projectNotFound(projectId);
  }

  /** The wall for a card id: a card of another workspace is "not found". */
  async function find(workspaceId: number, id: number): Promise<Card> {
    const card = await store.find(id);
    const project = card && (await projects.find(card.projectId));
    if (!card || !project || !inWorkspace(project, workspaceId)) throw cardNotFound(id);
    return withAssignee(card, await members.list(workspaceId));
  }

  return {
    async create(
      workspaceId: number,
      actor: Actor,
      input: { projectId: number; title: string; description?: string; status?: Status; assigneeId?: number | null; parentId?: number; clientRequestId?: string },
    ): Promise<Card> {
      await checkProject(workspaceId, input.projectId);
      checkMayPutIn(actor, input.status);
      checkMayAssign(actor, input.assigneeId);
      if (input.parentId !== undefined) {
        const parent = await find(workspaceId, input.parentId);
        checkParent(parent, input.projectId);
        if (!input.clientRequestId) checkNewTask(parent.status);
      } else if (input.clientRequestId) {
        throw new Invalid("A Task request key requires a parent Story.");
      }
      const assigneeId = input.assigneeId ?? null;
      const roster = assigneeId === null ? [] : await members.list(workspaceId);
      const card = await store.insert({
        parentId: input.parentId,
        clientRequestId: input.clientRequestId,
        projectId: input.projectId,
        title: checkTitle(input.title),
        description: input.description ?? "",
        status: input.status ?? DEFAULT_STATUS,
        assigneeId: input.assigneeId,
        ...(actor.kind === "human" && input.assigneeId === undefined && { defaultFor: { humanId: actor.userId, managedAgent } }),
      }, () => {
        if (assigneeId !== null) checkAssignee(assigneeId, roster);
      });
      return withAssignee(card, card.assigneeId === null ? [] : await members.list(workspaceId));
    },

    async read(workspaceId: number, id: number): Promise<Card> {
      return find(workspaceId, id);
    },

    async list(workspaceId: number, projectId: number, status?: Status): Promise<Card[]> {
      await checkProject(workspaceId, projectId);
      const [found, all] = await Promise.all([store.list(projectId, status), members.list(workspaceId)]);
      return found.map((card) => withAssignee(card, all));
    },

    /** Changes the title, the description, the status and/or the assignee in one step. */
    async update(workspaceId: number, actor: Actor, id: number, edit: CardEdit): Promise<Card> {
      const current = await find(workspaceId, id);
      if (current.isStory && edit.status === "done") checkStoryClose(await store.unfinishedTask(id));
      checkMayPutIn(actor, edit.status);
      checkMayAssign(actor, edit.assigneeId);
      const all = await members.list(workspaceId);
      if (edit.assigneeId != null) checkAssignee(edit.assigneeId, all);
      const card = await store.update(id, checkEdit(edit));
      if (!card && edit.expected !== undefined) throw new CardTextConflict(await find(workspaceId, id));
      if (!card) throw cardNotFound(id);
      return withAssignee(card, all);
    },

    /** Adds a PR address to the card. An address the card has already is kept once. */
    async addPr(workspaceId: number, id: number, url: string): Promise<Card> {
      await find(workspaceId, id);
      await store.addPr(id, checkPrUrl(url));
      return find(workspaceId, id);
    },

    async removePr(workspaceId: number, id: number, prId: number): Promise<Card> {
      await find(workspaceId, id);
      if (!(await store.removePr(id, prId))) throw prNotFound(prId);
      return find(workspaceId, id);
    },

    /** The ids of the cards of the workspace given to one of these users. */
    async assignedTo(workspaceId: number, userIds: number[]): Promise<number[]> {
      return store.assignedTo(userIds, workspaceId);
    },

    async remove(workspaceId: number, actor: Actor, id: number): Promise<void> {
      await find(workspaceId, id);
      checkMay(actor, "deleteCard");
      if (!(await store.delete(id))) throw cardNotFound(id);
    },
  };
}
