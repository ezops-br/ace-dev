// A failed workflow run becomes a card of the same project (step 30). The words of that card are
// the entrypoints' (`entrypoints/fix-ticket.ts`); the domain says which run can make one.

/** One run of a GitHub Actions workflow, as the code host gives it. */
export type WorkflowRun = {
  id: number;
  name: string;
  url: string;
  result: "running" | "passed" | "failed" | "cancelled" | null;
};

/** What ran after a merged pull request, as the code host gives it. */
export type MergedPrRuns = {
  /** The pull request's address. */
  url: string;
  /** The merge commit the runs belong to. Null when the code host did not say. */
  mergeSha?: string;
  workflows?: WorkflowRun[];
};

/** The facts of a failed workflow run that a fix card names. */
export type FailedWorkflow = { workflow: WorkflowRun; prUrl: string; mergeSha: string };

/**
 * The run a fix card can be made from: a failed run of the merge commit of a merged pull request
 * of the card. Null for a run ACE did not list, one that is not failed now, or one whose merge
 * commit ACE does not know.
 */
export function failedWorkflow(runs: MergedPrRuns[], workflowId: number): FailedWorkflow | null {
  for (const pr of runs) {
    const workflow = pr.workflows?.find((run) => run.id === workflowId);
    if (!workflow) continue;
    if (workflow.result !== "failed" || !pr.mergeSha) return null;
    return { workflow, prUrl: pr.url, mergeSha: pr.mergeSha };
  }
  return null;
}
