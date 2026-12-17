import assert from "node:assert/strict";
import { test } from "node:test";
import type { MergePanel } from "../application/prs.js";
import { fixComment, fixPrefill, prLabel, withFixPrefills } from "./fix-ticket.js";

const PR = "https://github.com/acme/api/pull/151";
const RUN = "https://github.com/acme/api/actions/runs/123456";
const SHA = "3f2a91c" + "0".repeat(33);
const facts = {
  workflow: { id: 123456, name: "Build and deploy", url: RUN, result: "failed" as const },
  prUrl: PR,
  mergeSha: SHA,
};
const source = { id: 412, title: "Retry outbox relay failures" };

test("the dialog gets the title and the description of fix-card.md, word for word", () => {
  assert.deepEqual(fixPrefill(facts, source), {
    title: 'Fix "Build and deploy" after api #151',
    description: [
      'The GitHub Actions workflow "Build and deploy" failed after api #151 was merged.',
      "",
      "Repository: acme/api",
      `Workflow run: ${RUN}`,
      `Commit: 3f2a91c, the merge of ${PR}`,
      "Made from: #412 Retry outbox relay failures",
      "",
      "Find why it failed, fix it, and open a pull request.",
      "To read the log of the failed steps: gh run view 123456 --repo acme/api --log-failed",
    ].join("\n"),
  });
});

test("the comment on the first card names the new card, word for word", () => {
  assert.equal(
    fixComment(facts, 420),
    'Made #420 to fix the failed workflow "Build and deploy" of api #151.',
  );
});

test("the label of a pull request is its repository and number", () => {
  assert.equal(prLabel(PR), "api #151");
  assert.equal(prLabel("https://github.com/acme/api/pull/151/"), "api #151");
  assert.equal(prLabel("https://github.com/Other/Repo/pull/7"), "Repo #7");
});

test("only a failed run of a merged PR carries the dialog's words, and the merge commit stays out of the answer", () => {
  const panel: MergePanel = {
    state: "ready",
    groups: [
      {
        id: 9,
        url: PR,
        state: "merged",
        mergeSha: SHA,
        workflows: [
          { id: 1, name: "CI", url: RUN, result: "passed" },
          { id: 2, name: "Build and deploy", url: RUN, result: "failed" },
          { id: 3, name: "Deploy", url: RUN, result: "cancelled" },
          { id: 4, name: "Long job", url: RUN, result: "running" },
          { id: 5, name: "No result yet", url: RUN, result: null },
        ],
      },
      { id: 10, url: "https://github.com/acme/web/pull/9", state: "open" },
      { id: 11, url: "https://github.com/acme/web/pull/8", state: "merged", note: "Actions: read missing." },
      { id: 12, url: "https://github.com/acme/web/pull/7", state: "merged", workflows: [{ id: 6, name: "Deploy web", url: RUN, result: "failed" }] },
    ],
  };
  const answer = withFixPrefills(panel, source);
  const [first, second, third, noSha] = answer.groups;
  assert.deepEqual(first!.workflows!.map((run) => [run.result, run.fix?.title]), [
    ["passed", undefined],
    ["failed", 'Fix "Build and deploy" after api #151'],
    ["cancelled", undefined],
    ["running", undefined],
    [null, undefined],
  ]);
  assert.equal("mergeSha" in first!, false);
  assert.deepEqual(second, { id: 10, url: "https://github.com/acme/web/pull/9", state: "open" });
  assert.deepEqual(third, { id: 11, url: "https://github.com/acme/web/pull/8", state: "merged", note: "Actions: read missing." });
  // A failed run without its merge commit can not write the commit line, so it gets no words.
  assert.equal(noSha!.workflows![0]!.fix, undefined);
});

test("a panel ACE could not read stays as it is", () => {
  assert.deepEqual(withFixPrefills({ state: "app_off", groups: [] }, source), { state: "app_off", groups: [] });
});
