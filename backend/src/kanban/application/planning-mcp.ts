import type { Caller } from "../../identity/domain/caller.js";
import { Invalid } from "../domain/errors.js";
import { personalAgent } from "../domain/planning-agent.js";
import {
  checkDraft,
  checkRetry,
  checkTurn,
  draftScope,
  INTAKE_REVISION,
  intakeTurn,
  type PlanDraft,
  titleFromBrief,
} from "../domain/planning.js";
import type { McpReceipt, McpSubmission, PlanningStore } from "./ports.js";

type Intake = {
  projectId: number;
  clientRequestId: string;
  brief: string;
  audience: "creator_private";
  summary?: string;
  draft?: PlanDraft;
};
type Proposal = {
  projectId: number;
  planId: number;
  revision: number;
  clientRequestId: string;
  summary: string;
  draft: PlanDraft;
};

export type PlanningMcp = ReturnType<typeof planningMcp>;

export function planningMcp(store: PlanningStore) {
  return {
    list(caller: Caller, projectId: number) {
      return store.asAgent(personalAgent(caller), false, async (tx) => {
        await tx.requireProject(projectId);
        return tx.sharedPlans(projectId);
      });
    },
    read(caller: Caller, projectId: number, planId: number) {
      return store.asAgent(personalAgent(caller), false, (tx) => tx.sharedPlan(projectId, planId));
    },
    createIntake(caller: Caller, input: Intake) {
      return store.asAgent(personalAgent(caller), true, async (tx) => {
        if (input.audience !== "creator_private") throw new Invalid("Choose a private intake for the agent's owner.");
        const turn = intakeTurn(input.brief, input.summary, input.draft);
        await tx.requireProject(input.projectId);
        // A brief-only input keeps the same fingerprint as before drafts existed, so older receipts still replay.
        const request: McpSubmission = { action: "intake", clientRequestId: input.clientRequestId, input };
        const prior = await tx.receipt(request);
        if (prior) checkRetry(prior.matches);
        const saved: McpReceipt = prior ?? await tx.record(
          request,
          input.projectId,
          await tx.createIntake(input.projectId, titleFromBrief(input.brief), input.brief),
          INTAKE_REVISION,
          turn.text,
          turn.draft,
        );
        return {
          projectId: saved.projectId,
          planId: saved.planId,
          revision: saved.revision,
          visibility: "private" as const,
          ...(turn.draft ? { proposalId: saved.turnId } : {}),
        };
      });
    },
    propose(caller: Caller, input: Proposal) {
      return store.asAgent(personalAgent(caller), true, async (tx) => {
        checkTurn(input.summary);
        await tx.lockOwnerSharedPlan(input.projectId, input.planId);
        const request: McpSubmission = { action: "proposal", clientRequestId: input.clientRequestId, input };
        const prior = await tx.receipt(request);
        if (prior) {
          checkRetry(prior.matches);
          return { planId: prior.planId, projectId: prior.projectId, revision: prior.revision, proposalId: prior.turnId };
        }
        const plan = await tx.sharedPlan(input.projectId, input.planId);
        const draft = draftScope(input.draft, plan);
        checkDraft(plan, input.revision, draft);
        const saved = await tx.record(request, input.projectId, input.planId, input.revision, input.summary, draft);
        return { planId: saved.planId, projectId: saved.projectId, revision: saved.revision, proposalId: saved.turnId };
      });
    },
  };
}
