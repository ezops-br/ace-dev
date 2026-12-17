import assert from "node:assert/strict";
import { test } from "node:test";
import { Invalid } from "./errors.js";
import { checkKnowledgeName, checkMarkdown, runReadsKnowledge, type KnowledgeRun } from "./knowledge.js";

test("knowledge has a usable name and preserves Markdown exactly", () => {
  assert.equal(checkKnowledgeName(" Café / 100% "), "Café / 100%");
  for (const invalid of ["", " ", ".", "..", "two\nlines", "\0", "\uD800", "x".repeat(129)]) {
    assert.throws(() => checkKnowledgeName(invalid), Invalid);
  }
  const markdown = "  # Café ☕\n\n- item\n";
  assert.equal(checkMarkdown(markdown), markdown);
  for (const invalid of ["\0", "\uD800", "x".repeat(100_001)]) {
    assert.throws(() => checkMarkdown(invalid), Invalid);
  }
});

test("only a running token's own agent and project match its knowledge scope", () => {
  const run: KnowledgeRun = { agentId: 7, state: "running", projectId: 12 };
  assert.equal(runReadsKnowledge(run, 7, 12), true);
  assert.equal(runReadsKnowledge(run, 8, 12), false);
  assert.equal(runReadsKnowledge(run, 7, 13), false);
  assert.equal(runReadsKnowledge({ ...run, state: "queued" }, 7, 12), false);
  assert.equal(runReadsKnowledge({ ...run, state: "completed" }, 7, 12), false);
  assert.equal(runReadsKnowledge(null, 7, 12), false);
});
