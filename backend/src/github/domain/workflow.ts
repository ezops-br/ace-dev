import type { pullState } from "./pull.js";

export const WORKFLOW_READ_PERMISSIONS = { pull_requests: "read", actions: "read" } as const;
export type Workflow = { id: number; name: string; url: string; result: "running" | "passed" | "failed" | "cancelled" | null };
export type PullWorkflows = {
  state?: ReturnType<typeof pullState>;
  /** The merge commit whose workflows are listed (step 30 reads it to write the fix card's line). */
  mergeSha?: string;
  workflows?: Workflow[];
  note?: string;
  temporary?: boolean;
};
export type MergeReads = {
  state: "ready" | "no_installation" | "temporarily_unavailable" | "rate_limited";
  byUrl: Record<string, PullWorkflows>;
  retryAfterMs?: number;
};

export function workflowResult(status: unknown, conclusion: unknown): Workflow["result"] {
  if (status !== "completed") {
    return ["queued", "in_progress", "requested", "waiting", "pending"].includes(String(status)) ? "running" : null;
  }
  switch (conclusion) {
    case "success": return "passed";
    case "failure": case "timed_out": case "action_required": case "startup_failure": return "failed";
    case "cancelled": case "skipped": case "stale": return "cancelled";
    default: return null;
  }
}
