import type { ChatTurn, PlanProposal } from "../../api";

type Room = { brief: string; revision: number; status: "draft" | "published"; turns: ChatTurn[] };
export type ProposalTurn = ChatTurn & { proposal: PlanProposal };

/**
 * The turn of the personal agent that created this plan through MCP, if one did. A turn from an
 * older server has no `mcpAction`: then only a first MCP turn with no proposal is an intake.
 */
export function intakeTurn(plan: Room) {
  const first = plan.turns[0];
  return plan.turns.find((turn) => turn.origin === "mcp" && turn.mcpAction === "intake") ??
    (first?.origin === "mcp" && !first.mcpAction && !first.proposal ? first : undefined);
}

/**
 * Who did what through MCP. An intake that brings a draft both created the plan and proposed
 * its scope, so the proposal review names the proposal and the room names the creation.
 */
export function mcpByline(turn: ChatTurn, proposing = turn.mcpAction ? turn.mcpAction === "proposal" : !!turn.proposal) {
  if (turn.origin !== "mcp") return undefined;
  if (!turn.agentName) return "Submitted via MCP";
  return `${proposing ? "Proposed" : "Created"} by ${turn.agentName} via MCP`;
}

/** A proposal needs a person only while the plan is a draft at the revision it was made for. */
export function needsReview(plan: Pick<Room, "status" | "revision">, proposal: PlanProposal | null) {
  return !!proposal && plan.status === "draft" && proposal.revision === plan.revision;
}

/** The draft an MCP intake brought, while it still waits for the creator. */
export function waitingIntake(plan: Room): ProposalTurn | undefined {
  const intake = intakeTurn(plan);
  return intake && needsReview(plan, intake.proposal) ? intake as ProposalTurn : undefined;
}

/** The private text that came with a proposal. An intake with no summary repeats the brief, which the room shows already. */
export function proposalSummary(plan: Room, turn: ChatTurn) {
  const text = turn.text.trim();
  return text && !(turn.mcpAction === "intake" && text === plan.brief.trim()) ? turn.text : undefined;
}
