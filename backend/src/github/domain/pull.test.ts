import { workflowResult } from "./workflow.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { prKey } from "../../kanban/domain/pr.js";
import { pullKey, pullOf, pullState, readers } from "./pull.js";

test("a GitHub PR address reads into its repository, in lower case, and its number", () => {
  assert.deepEqual(pullOf("https://github.com/acme/api/pull/151"), { repo: "acme/api", number: 151 });
  assert.deepEqual(pullOf("https://github.com/Acme/Web.App/pull/7/"), { repo: "acme/web.app", number: 7 });
  assert.equal(pullKey(pullOf("https://github.com/Acme/API/pull/1")!), pullKey(pullOf("https://github.com/acme/api/pull/1/")!));
});

test("any other address is not a GitHub PR", () => {
  for (const url of [
    "http://github.com/acme/api/pull/1",
    "https://github.com/acme/api/pull/1/files",
    "https://github.com/acme/api/pull/0",
    "https://github.com/acme/api/issues/1",
    "https://github.com/acme/api/pull/1?x=1",
    "https://github.com/acme/../pull/1",
    "https://github.com/../api/pull/1",
    "https://github.example/acme/api/pull/1",
    "https://gitlab.com/acme/api/-/merge_requests/1",
    "Pull request",
  ]) {
    assert.equal(pullOf(url), null, url);
  }
});

test("GitHub's answer in ACE's words: merged first, then closed, then draft or open", () => {
  assert.equal(pullState({ state: "open", draft: false, merged: false }), "open");
  assert.equal(pullState({ state: "open", draft: true, merged: false }), "draft");
  assert.equal(pullState({ state: "closed", draft: false, merged: true }), "merged");
  assert.equal(pullState({ state: "closed", draft: true, merged: true }), "merged");
  assert.equal(pullState({ state: "closed", draft: false, merged: false }), "closed");
  assert.equal(pullState({ state: "closed", draft: true, merged: false }), "closed");
});

test("an installation reads only the repositories it covers, and only when it is linked to the workspace", () => {
  const reached = [
    { repo: "acme/api", installationId: 10 },
    { repo: "tools/cli", installationId: 20 },
    { repo: "octocat/hello", installationId: null },
    { repo: "acme/web", installationId: 10 },
  ];
  assert.deepEqual([...readers(reached, [10])], [[10, ["acme/api", "acme/web"]]]);
  assert.deepEqual([...readers(reached, [10, 20])], [[10, ["acme/api", "acme/web"]], [20, ["tools/cli"]]]);
  assert.deepEqual([...readers(reached, [])], []);
});

test("for every address GitHub reads, kanban's prKey is equal exactly when the pullKey is (test-27's variants)", () => {
  const same = [
    "https://github.com/acme/web/pull/8",
    "https://github.com/acme/web/pull/8/",
    "https://GITHUB.COM/ACME/WEB/pull/8/",
    "https://github.com/Acme/Web/PULL/8",
  ];
  const others = [
    "https://github.com/acme/web/pull/80",
    "https://github.com/acme/api/pull/8",
    "https://github.com/acme2/web/pull/8",
  ];
  const all = [...same, ...others];
  for (const a of all) {
    for (const b of all) assert.equal(prKey(a) === prKey(b), pullKey(pullOf(a)!) === pullKey(pullOf(b)!), `${a} ${b}`);
  }
});

test("four workflow results preserve terminal and nonterminal meanings", () => {
  for (const status of ["queued", "in_progress", "requested", "waiting", "pending"]) assert.equal(workflowResult(status, null), "running");
  assert.equal(workflowResult("completed", "success"), "passed");
  for (const word of ["failure", "action_required", "startup_failure", "timed_out"]) assert.equal(workflowResult("completed", word), "failed");
  for (const word of ["cancelled", "skipped", "stale"]) assert.equal(workflowResult("completed", word), "cancelled");
  assert.equal(workflowResult("completed", "neutral"), null);
  assert.equal(workflowResult("unrecognized", null), null);
});
