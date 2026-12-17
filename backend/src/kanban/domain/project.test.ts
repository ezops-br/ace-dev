import assert from "node:assert/strict";
import { test } from "node:test";
import { Invalid } from "./errors.js";
import { MAX_DESCRIPTION, checkDescription, checkName, inWorkspace } from "./project.js";

test("the wall: a project is in its own workspace only", () => {
  const project = { id: 1, workspaceId: 7, name: "P", key: "PXX", description: "", repos: [] };
  assert.equal(inWorkspace(project, 7), true);
  assert.equal(inWorkspace(project, 8), false);
});

test("a project name must not be empty or blank", () => {
  assert.equal(checkName("P"), "P");
  assert.throws(() => checkName(""), /Name must not be empty/);
  assert.throws(() => checkName(" \n"), /Name must not be empty/);
  assert.throws(() => checkName(""), Invalid);
});

test("a project description is trimmed, may be empty, and has a limit", () => {
  assert.equal(checkDescription(""), "");
  assert.equal(checkDescription("  The billing board.\n"), "The billing board.");
  assert.equal(checkDescription("a\nb"), "a\nb");
  assert.equal(checkDescription("x".repeat(MAX_DESCRIPTION)).length, MAX_DESCRIPTION);
  assert.throws(
    () => checkDescription("x".repeat(MAX_DESCRIPTION + 1)),
    new Invalid(`Description must be ${MAX_DESCRIPTION} characters or fewer.`),
  );
});
