import { useRef } from "react";
import { ApiError, type Plan, type PlanningTarget } from "../../api";

export type CreatorPlan = Extract<Plan, { access: "creator" }>;
export type AgentSelection = { agent: PlanningTarget | null; onAgentChange: (agent: PlanningTarget | null) => void };

export function targetLabel(target: { name: string; computerName: string | null } | null) {
  if (!target) return "agent";
  return target.computerName ? `${target.name} on ${target.computerName}` : target.name;
}

export function outcomeUnknown(error: Error | null) {
  return error !== null && (!(error instanceof ApiError) || error.status === 408 || error.status >= 500);
}

export function accessUnavailable(error: Error | null) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

/** A retry of an unanswered submission keeps the same server identity. */
export function useTurnRequest() {
  const attempt = useRef<{ payload: string; id: string } | null>(null);
  return {
    forInput<T extends object>(input: T) {
      const payload = JSON.stringify(input);
      if (attempt.current?.payload !== payload) {
        attempt.current = { payload, id: crypto.randomUUID() };
      }
      return { ...input, clientRequestId: attempt.current.id };
    },
    done() {
      attempt.current = null;
    },
  };
}
