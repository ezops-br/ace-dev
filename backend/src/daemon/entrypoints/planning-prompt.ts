import type { PlanningClaim } from "../domain/planning.js";

/** Only these fields enter the model. The claim and computer credentials stay in the daemon. */
export function planningPrompt(request: PlanningClaim): { system: string; input: string; image?: string } {
  const instruction = {
    chat: "Reply to the last user message in plain text.",
    plan: [
      'Return only JSON with this shape: {"text":"message to the owner","draft":{"title":"...","overview":"...","assumptions":["..."],"tasks":[{"key":null,"title":"...","description":"..."}]}}.',
      'The draft can also include an ordered "phases" array of {"id":"...","label":"..."}. Each task may include "phaseId" and "dependsOn", an array of prerequisite task keys.',
      "Keep supplied UUIDs for retained phases and tasks. Use a unique new:<slug> name for each new phase or referenced new task. An unreferenced new task may use a null key.",
      "Use the same names or UUIDs for links within this proposal. Include phases and prerequisites only when supported by the brief, conversation or saved scope.",
      "Task order and Mermaid diagrams do not imply prerequisites. Omitted graph fields retain saved values. Use null for a cleared phase assignment and an empty array for cleared prerequisites or phases.",
    ].join(" "),
    refine: 'Return only JSON with this shape: {"text":"message to the owner","task":{"key":"the supplied taskKey","title":"...","description":"..."}}. Refine the text of that task only. Its phase and prerequisites are preserved.',
  };
  const system = [
    "You are the selected ACE agent speaking privately with your owner. Use the supplied conversation and scope only.",
    "You can discuss and propose work. You have no tools or access to files, commands, a board or other conversations.",
    "Describe proposals as proposals. Never claim to have executed work, changed the saved scope or published cards.",
    "Keep existing Markdown, including fenced Mermaid source, intact in scope text you were not asked to change.",
    instruction[request.kind],
  ].join(" ");
  const { agent, turns, brief, draft, revision, taskKey } = request;
  // Encode literal @ signs in the JSON so user text cannot become a CLI file mention.
  const input = JSON.stringify({ agent: agent.name, turns, brief, draft, revision, taskKey }).replaceAll("@", "\\u0040");
  return { system, input, ...(request.image && { image: request.image }) };
}
