import type { Member, Status, StoredCard } from "./card.js";
import { Forbidden, Invalid } from "./errors.js";
import { type Actor, mayStart } from "./permission.js";

export type StoryRef = Pick<StoredCard, "id" | "projectId" | "isStory" | "parentId" | "status" | "assigneeId">;
export type TaskPair = { taskId: number; agentId: number };
export type Approval = TaskPair & { coordinatorId: number; approvedBy: number; runId: number | null };
export type TaskSummary = {
  id: number; title: string; status: Status; assignee: Member | null; approval: Approval | null;
  evidence: { commentId: number; author: string; body: string } | null;
};

export function checkParent(parent: Pick<StoryRef, "isStory" | "projectId">, projectId: number) {
  if (!parent.isStory || parent.projectId !== projectId) throw new Invalid("Choose a root Story in this project.");
}

export function checkNewTask(status: Status) {
  if (status === "done") throw new Invalid("Reopen the Story before adding a Task.");
}

export function checkStoryClose(openTaskId: number | null) {
  if (openTaskId !== null) throw new Invalid(`Finish Task #${openTaskId} before closing this Story.`);
}

export function checkCoordinator(story: StoryRef, coordinatorId: number, coordinator: Member | null) {
  if (!story.isStory) throw new Invalid("Choose a root Story.");
  if (story.status === "done") throw new Invalid("This Story is already done.");
  if (story.assigneeId !== coordinatorId || coordinator?.kind !== "agent" || coordinator.start === "hand") {
    throw new Invalid("Assign the Story to the coordinator that will run it.");
  }
}

export function checkPair(task: StoryRef, agentId: number, agent: Member | null): asserts agent is Member {
  if (task.assigneeId !== agentId || !agent || agent.kind !== "agent" || agent.start !== "computer") {
    throw new Invalid(`Assign Task #${task.id} to the selected local agent first.`);
  }
}

export function checkApproval(actor: Actor, agent: Member) {
  if (!mayStart(actor, agent)) throw new Forbidden("Only the agent's human owner can approve its Task.");
}

export function checkDispatch(actor: Actor & { runId: number | null }, runningHere: boolean, approval: Approval | null, agent: Member): asserts approval is Approval {
  if (actor.kind !== "agent" || actor.runId === null || !runningHere) {
    throw new Forbidden("Only the running coordinator for this Story can dispatch its Tasks.");
  }
  if (!approval || approval.coordinatorId !== actor.userId || approval.agentId !== agent.id || approval.approvedBy !== agent.ownerId) {
    throw new Forbidden("This coordinator needs the agent owner's approval for this Task.");
  }
}
