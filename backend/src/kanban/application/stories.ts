import { Forbidden, Invalid } from "../domain/errors.js";
import type { KnowledgeEntry } from "../domain/knowledge.js";
import type { Actor } from "../domain/permission.js";
import { checkApproval, checkCoordinator, checkDispatch, checkPair, type TaskPair } from "../domain/story.js";
import type { StoryStore } from "./ports.js";
import type { Cards } from "./cards.js";

export function stories(store: StoryStore, cards: Pick<Cards, "read">, coordinatorSkill: KnowledgeEntry) {
  return {
    async promote(workspaceId: number, actor: Actor, id: number) {
      await store.write(workspaceId, async tx => {
        const card = await tx.card(id);
        if (actor.kind !== "human") throw new Forbidden("Only a human can choose a root Story.");
        if (card.parentId !== null) throw new Invalid("A Task cannot become a Story.");
        await tx.promote(card.id, card.projectId, coordinatorSkill);
      });
      return { storyId: id };
    },
    async tasks(workspaceId: number, storyId: number) {
      const story = await cards.read(workspaceId, storyId);
      if (!story.isStory) throw new Invalid("Choose a root Story.");
      return store.tasks(workspaceId, storyId);
    },
    async approve(workspaceId: number, actor: Actor, storyId: number, coordinatorId: number, pairs: TaskPair[]) {
      await store.write(workspaceId, async tx => {
        // Task updates also lock their parent. Always take child locks first, in the same order.
        const sorted = [...pairs].sort((a, b) => a.taskId - b.taskId);
        for (const pair of sorted) {
          const task = await tx.card(pair.taskId, storyId);
          const agent = await tx.member(pair.agentId);
          checkPair(task, pair.agentId, agent);
          checkApproval(actor, agent);
        }
        const story = await tx.card(storyId);
        checkCoordinator(story, coordinatorId, await tx.member(coordinatorId));
        for (const pair of sorted) await tx.approve(storyId, { ...pair, coordinatorId, approvedBy: actor.userId });
      });
      return store.tasks(workspaceId, storyId);
    },
    async dispatch(workspaceId: number, actor: Actor & { runId: number | null }, storyId: number, pair: TaskPair) {
      return store.write(workspaceId, async tx => {
        const ownerLocked = await tx.lockDispatchOwner(storyId, pair);
        const task = await tx.card(pair.taskId, storyId);
        const story = await tx.card(storyId);
        const runningHere = story.assigneeId === actor.userId && story.status === "in_progress" &&
          await tx.runningHere(storyId, actor.userId, actor.runId);
        const agent = await tx.member(pair.agentId);
        checkPair(task, pair.agentId, agent);
        const approval = await tx.approval(task.id);
        checkDispatch(actor, runningHere, approval, agent);
        if (approval.runId !== null) return { storyId, ...pair, runId: approval.runId };
        // The assignment may have changed between the initial scoped lookup and the locked read.
        if (!ownerLocked) throw new Invalid("The Task changed. Read it again.");
        if (task.status === "review" || task.status === "done") throw new Invalid("This Task is already in review or done.");
        return { storyId, ...pair, runId: await tx.queue(task.id, pair.agentId) };
      });
    },
  };
}

export type Stories = ReturnType<typeof stories>;
