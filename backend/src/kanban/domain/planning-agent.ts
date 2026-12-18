import { Forbidden, Invalid } from "./errors.js";
import { type ChatTurn, draftScope, type PlanDraft, PlanningConflict, type PlanningOwner, type PlanTask } from "./planning.js";

export type ComputerChoice = { id: number; name: string; connected: boolean };
export type AgentChoice = { id: number; name: string; connected: boolean; computers: ComputerChoice[] };
export type AssistanceKind = "chat" | "plan" | "refine";
export type WorkSpec = { kind: AssistanceKind; revision: number | null; taskKey: string | null };
export type Computer = PlanningOwner & { computerId: number };
export type Dispatch = WorkSpec & { agentId: number; computerId: number; clientRequestId: string };
export type WorkState = "queued" | "running" | "completed" | "failed";
export type StoredRequest = Dispatch & {
  id: number;
  turnId: number;
  agentName: string;
  state: WorkState;
  reason: string | null;
  expired: boolean;
  conversationId: number | null;
  planId: number | null;
  projectId: number | null;
  claimToken: string | null;
  resultHash: string | null;
};
export type WorkResult = { text: string; draft?: PlanDraft; task?: PlanTask };
export type TakenRequest = {
  image?: string;
  id: number;
  claimToken: string;
  agent: { id: number; name: string };
  kind: AssistanceKind;
  turns: Pick<ChatTurn, "role" | "text">[];
  brief: string | null;
  draft: PlanDraft | null;
  revision: number | null;
  taskKey: string | null;
};
export type FailureReason = "agent_failed" | "invalid_output" | "timeout" | "interrupted";
export const LEASE_SECONDS = 90;

export function personalAgent(
  caller: PlanningOwner & { kind: string; runId: number | null; computerId: number | null; computerName: string | null },
): PlanningOwner {
  if (caller.kind !== "agent" || caller.runId !== null || caller.computerId !== null || caller.computerName !== null) {
    throw new Forbidden("Use a personal agent token issued by its owner.");
  }
  return { workspaceId: caller.workspaceId, userId: caller.userId };
}

export function ownComputer(caller: PlanningOwner & { kind: string; runId: number | null; computerId: number | null }): Computer {
  if (caller.kind !== "human" || caller.runId !== null || caller.computerId === null) {
    throw new Forbidden("Only a person's connected computer can serve planning requests.");
  }
  return { workspaceId: caller.workspaceId, userId: caller.userId, computerId: caller.computerId };
}

export function resultDraft(
  kind: AssistanceKind,
  result: WorkResult,
  current: PlanDraft | null,
  taskKey: string | null,
): PlanDraft | null {
  if (result.text.trim() === "") throw new Invalid("The agent returned an empty response.");
  if (kind === "chat" && !result.draft && !result.task) return null;
  if (kind === "plan" && current && result.draft && !result.task) return draftScope(result.draft, current);
  const task = result.task;
  if (kind !== "refine" || !current || result.draft || !task || task.key !== taskKey) {
    throw new Invalid("The result does not match this planning request.");
  }
  if (!current.tasks.some((task) => task.key === taskKey)) throw new PlanningConflict("The selected task has changed.");
  return draftScope({
    title: current.title,
    overview: current.overview,
    assumptions: current.assumptions,
    tasks: current.tasks.map((saved) =>
      saved.key === taskKey ? { key: saved.key, title: task.title, description: task.description } : saved
    ),
  }, current);
}
