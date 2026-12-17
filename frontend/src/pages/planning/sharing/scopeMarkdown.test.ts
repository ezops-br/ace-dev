// The cases of web/src/pages/planning/sharing/share.interaction.test.mjs that are about the exported text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownFilename, planMarkdown, taskMarkdown, type SavedPlanScope } from "./scopeMarkdown.ts";

const ingest = { id: "b129e82f-2f3d-4d50-a6a5-e9725c493c1e", label: "Ingest" };
const validate = { id: "e276c51b-ff91-425c-b794-e68941854e93", label: "Validate" };
const prerequisite = {
  key: "f87f297a-abfe-429d-9344-3cbd04199529",
  title: "Collect sample orders",
  description: "Collect the sample export before validating it.",
  phaseId: ingest.id,
};
const encodingCheck = {
  key: "70b69cde-b87d-4846-8150-be8c42f1e4e4",
  title: "Verify UTF-8 encoding",
  description: "Encoding check details belong to their own task.",
  phaseId: ingest.id,
};
const selected = {
  key: "d849681f-aa87-4665-8887-2f101c593ed4",
  title: "Normalize headers",
  description: "  Keep including accented headers such as ação.\n\n```mermaid\nflowchart LR\n  CSV --> Headers\n```\n\nPreserve column order.  ",
  phaseId: validate.id,
  dependsOn: [prerequisite.key, encodingCheck.key],
};
const unphased = {
  key: "409fed0e-1436-47b1-822a-7c549a1dbe30",
  title: "Record acceptance",
  description: "Keep the acceptance checklist in the board.",
};
const sharedPlan: SavedPlanScope = {
  id: 19,
  projectId: 7,
  title: "CSV delivery",
  revision: 7,
  status: "draft",
  visibility: "project",
  brief: "Reviewed project brief.\nPreserve field names.",
  overview: "  Export the reviewed records.\n\n```mermaid\nflowchart LR\n  Input --> Export\n```  ",
  assumptions: ["The staging feed is available."],
  phases: [ingest, validate],
  tasks: [prerequisite, selected, unphased, encodingCheck],
};
const dependencyLine = `Depends on ${prerequisite.title} (\`${prerequisite.key}\`), ${encodingCheck.title} (\`${encodingCheck.key}\`)`;

test("a plan export has its title, revision line, brief, overview, assumptions, phases in order and dependencies", () => {
  const text = planMarkdown(sharedPlan);
  assert.ok(text.startsWith("# CSV delivery\n\nRevision 7 · Draft · Project scope"));
  assert.ok(text.includes(sharedPlan.brief));
  assert.ok(text.includes(sharedPlan.overview));
  assert.ok(text.includes(sharedPlan.assumptions[0]!));
  assert.ok(text.indexOf("### Ingest") < text.indexOf("### Validate"));
  assert.ok(text.includes("### Unphased"));
  assert.ok(text.includes(dependencyLine));
  assert.ok(text.includes(selected.description));
  assert.ok(text.endsWith("\n"));
});

test("the plan file name is the title, the revision and .md", () => {
  assert.equal(markdownFilename(sharedPlan.title, sharedPlan.revision, "plan"), "csv-delivery-revision-7.md");
  assert.equal(markdownFilename("!!!", 2, "task"), "task-revision-2.md");
});

test("a task export holds only that task, with its phase and its prerequisites", () => {
  const text = taskMarkdown(sharedPlan, selected);
  assert.ok(text.startsWith("# Normalize headers\n\nRevision 7"));
  assert.ok(text.includes(`Phase Validate (\`${validate.id}\`)`));
  assert.ok(text.includes(dependencyLine));
  assert.ok(text.includes(selected.description));
  for (const other of [sharedPlan.brief, sharedPlan.overview, prerequisite.description, encodingCheck.description, unphased.title, unphased.description]) {
    assert.ok(!text.includes(other));
  }
  assert.equal(markdownFilename(selected.title, sharedPlan.revision, "task"), "normalize-headers-revision-7.md");
});

test("a private plan with no phases exports without phase or dependency lines and without any chat history", () => {
  const markers = ["PRIVATE_SOURCE_MARKER", "PRIVATE_NOTE_MARKER", "PRIVATE_PROPOSAL_MARKER"];
  // The export takes saved scope fields only: the extra fields below are what a creator view carries.
  const plan = {
    ...sharedPlan,
    visibility: "private",
    phases: undefined,
    tasks: [unphased],
    sourceTurns: [{ text: markers[0] }],
    turns: [{ text: markers[1], proposal: { draft: { title: markers[2] } } }],
  } as SavedPlanScope;
  const text = planMarkdown(plan);
  assert.ok(text.includes("Revision 7 · Draft · Private scope"));
  assert.ok(text.includes(unphased.description));
  assert.ok(!text.includes("### Unphased"));
  assert.ok(!text.includes("Depends on"));
  assert.ok(!text.includes("/chat/"));
  for (const marker of markers) assert.ok(!text.includes(marker));
});
