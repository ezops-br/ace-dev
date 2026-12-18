import { z } from "zod";
import type { Caller } from "../../identity/domain/caller.js";
import type { Tool } from "../../mcp/domain/tool.js";
import type { PlanningMcp } from "../application/planning-mcp.js";
import { Forbidden, Invalid, NotFound } from "../domain/errors.js";
import { draftScope, INTAKE_REVISION, PlanningConflict, type PlanSummary } from "../domain/planning.js";
import { planningDraftInput } from "./planning-routes.js";

const id = z.number().int().positive().max(2 ** 31 - 1);
const projectId = id.describe("Project ID from kanban_list_projects.");
const planId = id.describe("Plan ID from planning_list_plans.");
const clientRequestId = z.uuid().transform((value) => value.toLowerCase())
  .describe("A UUID for this submission. Reuse it with identical input when retrying delivery.");
const message = planningDraftInput.shape.overview.refine((value) => value.trim().length > 0, "Write some text first.");

function tool<Shape extends z.ZodRawShape>(definition: Tool<Caller, Shape>): Tool<Caller> {
  const checked: Tool<Caller, Shape> = {
    ...definition,
    async handler(input, caller) {
      try { return await definition.handler(input, caller); }
      catch (error) {
        if (error instanceof Invalid || error instanceof Forbidden || error instanceof NotFound || error instanceof PlanningConflict) {
          throw error;
        }
        // An unexpected storage error may contain a private row. Only a public error reaches MCP or its logger.
        throw new Error("ACE could not complete the planning request.");
      }
    },
  };
  return checked;
}

/** Personal-agent tools. The application authorizes the authenticated caller for every operation and replay. */
export function planningTools(app: PlanningMcp, webUrl: string): Tool<Caller>[] {
  const roomUrl = (caller: Caller, project: number, plan: number) =>
    new URL(`/w/${caller.workspaceId}/p/${project}/planning/${plan}`, webUrl).href;
  const publicScope = (plan: PlanSummary) => plan.visibility === "project" && plan.access === "reader";

  function summary(plan: PlanSummary, caller: Caller) {
    const { id, projectId, title, revision, status, updatedAt, visibility, access } = plan;
    return { id, projectId, title, revision, status, updatedAt, visibility, access, roomUrl: roomUrl(caller, projectId, id) };
  }

  return [
    tool({
      name: "planning_list_plans",
      description: "List plans shared with readers of a project in your workspace, including the saved revision and signed-in room link. Requires a personal agent token.",
      inputSchema: { projectId },
      handler: async (input, caller) => JSON.stringify((await app.list(caller, input.projectId))
        .filter(publicScope).map((plan) => summary(plan, caller))),
    }),
    tool({
      name: "planning_read_plan",
      description: "Read the reviewed scope, ordered phases, task prerequisites and published card IDs of a project-visible plan at its saved revision.",
      inputSchema: { projectId, planId },
      handler: async (input, caller) => {
        const plan = await app.read(caller, input.projectId, input.planId);
        if (!publicScope(plan)) throw new NotFound("Plan not found.");
        return JSON.stringify({ ...summary(plan, caller), brief: plan.brief, ...draftScope(plan), cardIds: plan.cardIds });
      },
    }),
    tool({
      name: "planning_create_intake",
      description: "Create a private intake for your human owner in the chosen project. You can add a full draft scope; "
        + `it becomes a private proposal at revision ${INTAKE_REVISION} that only the owner sees and can apply. `
        + "You cannot read the intake back. Give the owner the signed-in room link to review it and decide whether to share it. "
        + "The reply is the receipt of the original creation, not the plan's current state: "
        + "an exact replay returns the same receipt after the owner edits or shares the plan.",
      inputSchema: {
        projectId, clientRequestId, brief: message, audience: z.literal("creator_private"),
        draft: planningDraftInput.optional().describe(
          "Optional full proposed scope. Give every task and phase a new UUID and reference prerequisite tasks by key.",
        ),
        summary: message.optional().describe("Optional private note for the owner about the draft, such as open questions. Requires a draft."),
      },
      handler: async (input, caller) => {
        const receipt = await app.createIntake(caller, input);
        return JSON.stringify({
          planId: receipt.planId, projectId: receipt.projectId, revision: receipt.revision, visibility: receipt.visibility,
          ...(receipt.proposalId !== undefined ? { proposalId: receipt.proposalId } : {}),
          roomUrl: roomUrl(caller, receipt.projectId, receipt.planId),
        });
      },
    }),
    tool({
      name: "planning_propose_scope",
      description: "Submit a private scope proposal for creator review on your human owner's shared, unpublished plan. Read the saved revision first. The creator applies a proposal in its room.",
      inputSchema: {
        projectId, planId, revision: id.describe("The exact saved revision returned by planning_read_plan."),
        clientRequestId, summary: message,
        draft: planningDraftInput.describe("Full proposed scope. Retain saved task and phase UUIDs. Give new items UUIDs and reference prerequisite tasks by key. Omitted graph fields keep their saved values."),
      },
      handler: async ({ projectId, planId, revision, clientRequestId, summary, draft }, caller) => {
        const receipt = await app.propose(caller, { projectId, planId, revision, clientRequestId, summary, draft });
        return JSON.stringify({
          planId: receipt.planId, projectId: receipt.projectId, revision: receipt.revision,
          proposalId: receipt.proposalId, roomUrl: roomUrl(caller, receipt.projectId, receipt.planId),
        });
      },
    }),
  ];
}
