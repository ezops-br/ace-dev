import assert from "node:assert/strict";
import test from "node:test";
import type { ChatTurn, PlanProposal } from "../../api.ts";
import { intakeTurn, mcpByline, needsReview, proposalSummary, waitingIntake } from "./proposals.ts";

const draft = { title: "Password reset", overview: "", assumptions: [], tasks: [{ key: "a", title: "Send the link", description: "" }] };
const proposal = (revision = 1): PlanProposal => ({ revision, taskKey: null, draft });
const turn = (fields: Partial<ChatTurn>): ChatTurn => ({
  id: 1, role: "assistant", text: "Reset a password by email.", createdAt: "2026-12-04T10:00:00Z",
  agentName: "Laptop agent", work: null, proposal: null, intent: null, ...fields,
});
const room = (turns: ChatTurn[], revision = 1, status: "draft" | "published" = "draft") =>
  ({ brief: "Reset a password by email.", revision, status, turns });

test("an intake with a draft names the creation in the room and the proposal in its review", () => {
  const intake = turn({ origin: "mcp", mcpAction: "intake", proposal: proposal(), text: "Open question: how long does a link work?" });
  const plan = room([intake]);
  assert.equal(intakeTurn(plan), intake);
  assert.equal(mcpByline(intake), "Created by Laptop agent via MCP");
  assert.equal(mcpByline(intake, true), "Proposed by Laptop agent via MCP");
  assert.equal(waitingIntake(plan), intake);
  assert.equal(proposalSummary(plan, intake), "Open question: how long does a link work?");
});

test("a later MCP proposal is never the intake, even as the first plan turn", () => {
  const later = turn({ origin: "mcp", mcpAction: "proposal", proposal: proposal() });
  const plan = room([later]);
  assert.equal(intakeTurn(plan), undefined);
  assert.equal(waitingIntake(plan), undefined);
  assert.equal(mcpByline(later), "Proposed by Laptop agent via MCP");
});

test("turns from an older server keep their attribution without mcpAction", () => {
  const brief = turn({ origin: "mcp" });
  assert.equal(intakeTurn(room([brief])), brief);
  assert.equal(mcpByline(brief), "Created by Laptop agent via MCP");
  const proposed = turn({ origin: "mcp", proposal: proposal() });
  assert.equal(intakeTurn(room([proposed])), undefined);
  assert.equal(mcpByline(proposed), "Proposed by Laptop agent via MCP");
  assert.equal(mcpByline(turn({ origin: "mcp", agentName: null })), "Submitted via MCP");
  assert.equal(mcpByline(turn({ role: "user" })), undefined);
});

test("the intake draft stops waiting once applied, outdated or published", () => {
  const intake = turn({ origin: "mcp", mcpAction: "intake", proposal: proposal(1) });
  assert.equal(waitingIntake(room([intake], 2)), undefined);
  assert.equal(waitingIntake(room([intake], 1, "published")), undefined);
  assert.equal(waitingIntake(room([turn({ origin: "mcp", mcpAction: "intake" })])), undefined);
  assert.equal(needsReview({ revision: 1, status: "draft" }, null), false);
});

test("an intake summary that only repeats the brief is not shown again", () => {
  const plan = room([]);
  assert.equal(proposalSummary(plan, turn({ origin: "mcp", mcpAction: "intake", text: " Reset a password by email. " })), undefined);
  assert.equal(proposalSummary(plan, turn({ text: "Reset a password by email." })), "Reset a password by email.");
});
