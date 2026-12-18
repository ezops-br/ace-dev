import assert from "node:assert/strict";
import { test } from "node:test";
import type { Caller } from "../../identity/domain/caller.js";
import type { Comments } from "../application/comments.js";
import type { Projects } from "../application/projects.js";
import type { MergePanel, PrChecks } from "../application/prs.js";
import type { Runs } from "../application/runs.js";
import { NotFound } from "../domain/errors.js";
import { kanbanRoutes } from "./routes.js";

const caller: Caller = {
  userId: 1, name: "Mario", kind: "human", workspaceId: 7, role: "member",
  runId: null, computerName: null, computerId: null,
};
const PR = "https://github.com/acme/api/pull/151";
const WEB = "https://github.com/acme/web/pull/9";
const RUN = "https://github.com/acme/api/actions/runs/123456";
const SHA = "3f2a91c" + "0".repeat(33);
const source = { id: 412, projectId: 2, title: "Retry outbox relay failures" };

const panel: MergePanel = {
  state: "ready",
  groups: [
    {
      id: 9,
      url: PR,
      state: "merged",
      mergeSha: SHA,
      workflows: [
        { id: 78, name: "CI", url: "https://github.com/acme/api/actions/runs/123457", result: "passed" },
        { id: 77, name: "Build and deploy", url: RUN, result: "failed" },
        { id: 79, name: "Release", url: "https://github.com/acme/api/actions/runs/123458", result: "cancelled" },
        { id: 80, name: "Long job", url: "https://github.com/acme/api/actions/runs/123459", result: "running" },
      ],
    },
    // A failed run without its merge commit can not write the commit line, so it gets no words.
    { id: 10, url: WEB, state: "merged", workflows: [{ id: 81, name: "Deploy web", url: "https://github.com/acme/web/actions/runs/5", result: "failed" }] },
    { id: 11, url: "https://github.com/acme/web/pull/8", state: "open" },
    { id: 12, url: "https://github.com/acme/web/pull/7", state: "merged", note: "No GitHub installation of this workspace reaches acme/web." },
  ],
};

function routes(options: { card?: unknown; panel?: unknown } = {}) {
  return kanbanRoutes(
    { read: async () => options.card ?? source } as unknown as Runs,
    {} as Projects,
    {} as Comments,
    { pipelines: async () => options.panel ?? panel } as unknown as PrChecks,
  );
}

async function get(options: { card?: unknown; panel?: unknown } = {}) {
  const route = routes(options).find((one) => one.method === "GET" && one.path === "/cards/:id/pipelines")!;
  return route.handler({ params: { id: "412" }, query: {}, body: undefined }, caller);
}

test("the pipeline answer holds the words of a fix card on a failed run only", async () => {
  const reply = await get();
  assert.equal(reply.status, 200);
  const answer = reply.body as {
    state: string;
    groups: { id: number; mergeSha?: string; workflows?: { id: number; result: string; fix?: { title: string; description: string } }[] }[];
  };
  const [merged, noSha, open, note] = answer.groups;
  const runs = new Map(merged!.workflows!.map((run) => [run.result, run]));
  // Only the failed run carries the dialog's words.
  assert.equal(runs.get("passed")!.fix, undefined);
  assert.equal(runs.get("cancelled")!.fix, undefined);
  assert.equal(runs.get("running")!.fix, undefined);
  const fix = runs.get("failed")!.fix!;
  assert.equal(fix.title, 'Fix "Build and deploy" after api #151');
  const lines = fix.description.split("\n");
  assert.equal(lines[0], 'The GitHub Actions workflow "Build and deploy" failed after api #151 was merged.');
  assert.ok(lines.includes("Repository: acme/api"));
  assert.ok(lines.includes(`Workflow run: ${RUN}`));
  assert.ok(lines.includes(`Commit: 3f2a91c, the merge of ${PR}`));
  assert.ok(lines.includes("Made from: #412 Retry outbox relay failures"));
  assert.ok(lines.includes("To read the log of the failed steps: gh run view 77 --repo acme/api --log-failed"));
  // The merge commit is used to build the words and is not part of the answer.
  assert.equal("mergeSha" in merged!, false);
  // A failed run with no known merge commit gets no words; other PRs stay as they were.
  assert.equal(noSha!.workflows![0]!.fix, undefined);
  assert.deepEqual(open, { id: 11, url: "https://github.com/acme/web/pull/8", state: "open" });
  assert.deepEqual(note, { id: 12, url: "https://github.com/acme/web/pull/7", state: "merged", note: "No GitHub installation of this workspace reaches acme/web." });
});

test("a panel ACE could not read has no words, and the card wall is still the route's 404", async () => {
  const unreadable = { state: "app_off", groups: [] };
  assert.deepEqual(await get({ panel: unreadable }), { status: 200, body: unreadable });
  const refusing = kanbanRoutes(
    { read: async () => Promise.reject(new NotFound("Card 412 not found.")) } as unknown as Runs,
    {} as Projects,
    {} as Comments,
    { pipelines: async () => panel } as unknown as PrChecks,
  );
  const route = refusing.find((one) => one.method === "GET" && one.path === "/cards/:id/pipelines")!;
  assert.deepEqual(
    await route.handler({ params: { id: "412" }, query: {}, body: undefined }, caller),
    { status: 404, body: { error: "Card 412 not found." } },
  );
});
