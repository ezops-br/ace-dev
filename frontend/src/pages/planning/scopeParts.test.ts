// The parts of web's scope-markdown.interaction.test.mjs that need no browser: how scope text is
// split into plain text and Mermaid diagrams, and when a diagram may start the renderer.
import assert from "node:assert/strict";
import test from "node:test";
import { canRender, scopeParts } from "./scopeParts.ts";

const flow = "```mermaid\nflowchart TD\n  A[Receive request] --> B{Ready for review?}\n```\n";

test("a diagram is named by the heading above it and the text around it stays as it was", () => {
  const prefix = "Before the workflow.\n\n## Intake process\n";
  const suffix = "\nAfter the workflow.\n```text\nLeave this code unchanged.\n```\n";
  const parts = scopeParts(prefix + flow + suffix);
  assert.deepEqual(parts.map((part) => part.kind), ["text", "diagram", "text"]);
  assert.equal(parts[0].kind === "text" && parts[0].value, prefix);
  assert.equal(parts[2].kind === "text" && parts[2].value, suffix);
  const diagram = parts[1];
  assert.ok(diagram.kind === "diagram");
  assert.equal(diagram.label, "Intake process");
  assert.equal(diagram.source, flow);
  assert.equal(diagram.code, "flowchart TD\n  A[Receive request] --> B{Ready for review?}\n");
});

test("Mermaid inside another fence and HTML stay ordinary text", () => {
  const literal = "````markdown\n" + flow + "````\n\n<span>Literal HTML</span>";
  assert.deepEqual(scopeParts(literal), [{ kind: "text", value: literal, start: 0 }]);
});

test("an oversized diagram keeps its source and does not start the renderer", () => {
  const source = "```mermaid\nflowchart TD\n" + "A".repeat(50_001) + "\n```\n";
  const [diagram] = scopeParts(source);
  assert.ok(diagram.kind === "diagram");
  assert.equal(diagram.label, "Process diagram");
  assert.equal(diagram.source, source);
  assert.equal(canRender(diagram.code), false);
  assert.equal(canRender("  \n"), false);
  assert.equal(canRender("flowchart LR\n  A --> B\n"), true);
});

test("two diagrams each take their own heading", () => {
  const simple = "```mermaid\nflowchart LR\n  CSV --> Headers\n```\n";
  const sequence = "```mermaid\nsequenceDiagram\n  Requester->>Reviewer: Submit the brief\n```\n";
  const labels = scopeParts("## Data flow\n" + simple + "\n## Review sequence\n" + sequence)
    .flatMap((part) => part.kind === "diagram" ? [part.label] : []);
  assert.deepEqual(labels, ["Data flow", "Review sequence"]);
});

test("invalid syntax is still a diagram part, so its source stays readable when rendering fails", () => {
  const broken = "# Invalid\n```mermaid\nnot a Mermaid diagram\n```\n";
  const [, diagram] = scopeParts(broken);
  assert.ok(diagram.kind === "diagram");
  assert.equal(diagram.label, "Invalid");
  assert.equal(diagram.source, "```mermaid\nnot a Mermaid diagram\n```\n");
});

test("a tilde fence is a diagram too", () => {
  const wide = "~~~mermaid\nflowchart LR\n  A[Receive request] --> B[Verify request]\n~~~\n";
  const parts = scopeParts(wide);
  assert.equal(parts.length, 1);
  assert.ok(parts[0].kind === "diagram");
  assert.equal(parts[0].source, wide);
});
