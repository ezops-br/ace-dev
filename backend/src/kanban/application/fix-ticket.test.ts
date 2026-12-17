import assert from "node:assert/strict";
import { test } from "node:test";
import type { Member } from "../domain/card.js";
import type { Author } from "../domain/comment.js";
import { Invalid, NotFound } from "../domain/errors.js";
import type { Actor } from "../domain/permission.js";
import { cards } from "./cards.js";
import { fixTicket } from "./fix-ticket.js";
import {
  memoryCardStore,
  memoryCommentStore,
  memoryFixTicketStore,
  memoryProjectStore,
} from "./memory-stores.js";
import type { MergePanel, PrChecks } from "./prs.js";

const WS = 1;
const OTHER_WS = 2;
const PR = "https://github.com/acme/api/pull/151";
const SHA = "3f2a91c" + "0".repeat(33);
const RUN = "https://github.com/acme/api/actions/runs/123456";

const ana: Member = { id: 6, name: "Ana", kind: "human", ownerId: null, start: null };
const author: Author = { id: 6, name: "Ana", kind: "human" };
const actor: Actor = { userId: 6, kind: "human", role: "owner" };
const members = { list: async (workspaceId: number) => (workspaceId === WS ? [ana] : []) };

const workflow = (id: number, result: "passed" | "failed" | "running" | "cancelled") => ({
  id,
  name: "Build and deploy",
  url: RUN,
  result,
});
const words = (name: string) => (_facts: unknown, newCardId: number) => `Made #${newCardId} to fix "${name}".`;
const panel = (workflows: ReturnType<typeof workflow>[], mergeSha: string | null = SHA): MergePanel => ({
  state: "ready",
  groups: [{ id: 9, url: PR, state: "merged", ...(mergeSha ? { mergeSha } : {}), workflows }],
});

/**
 * The answer the card page read (the fixture the human clicked on) and the answer the create route
 * reads again. `createWorkflows` is what revalidation sees; by default it is the same.
 */
async function setup(options: {
  workflows?: ReturnType<typeof workflow>[];
  createWorkflows?: ReturnType<typeof workflow>[];
  mergeSha?: string | null;
  comment?: (facts: unknown, newCardId: number) => string;
  state?: "ready" | "no_installation" | "temporarily_unavailable" | "rate_limited" | "app_off";
} = {}) {
  const {
    workflows = [workflow(1, "failed")],
    createWorkflows = workflows,
    mergeSha = SHA,
    comment = words("Build and deploy"),
    state = "ready",
  } = options;
  const projects = memoryProjectStore();
  const cardStore = memoryCardStore(projects);
  const commentStore = memoryCommentStore();
  const cardCases = cards(cardStore, projects, members);
  const { id: projectId } = await projects.insert({ workspaceId: WS, name: "P", description: "" });
  const source = await cardCases.create(WS, actor, { projectId, title: "Retry outbox relay failures", status: "review" });
  let reads = 0;
  const prs: Pick<PrChecks, "pipelines"> = {
    async pipelines() {
      reads += 1;
      if (state !== "ready") return { state, groups: [] };
      return panel(reads === 1 ? workflows : createWorkflows, mergeSha);
    },
  };
  const fix = fixTicket(cardCases, prs, memoryFixTicketStore(cardStore, commentStore), comment);
  const list = () => cardStore.list(projectId);
  // The card page's own read, before any dialog opens.
  const readPage = () => prs.pipelines(WS, source.id);
  return { fix, cardStore, commentStore, source, projectId, list, readPage, reads: () => reads };
}

const input = { workflowId: 1, title: 'Fix "Build and deploy" after api #151', description: "Why it failed." };

test("a failed run makes a todo card in the same project, given to nobody, with no run, and comments the source card", async () => {
  const { fix, source, projectId, list, commentStore } = await setup();
  const made = await fix.create(WS, actor, author, source.id, input);
  assert.deepEqual(
    { projectId: made.projectId, title: made.title, description: made.description, status: made.status, assignee: made.assignee, run: made.run, startBy: made.startBy },
    { projectId, title: input.title, description: input.description, status: "todo", assignee: null, run: null, startBy: null },
  );
  assert.deepEqual((await list()).map((card) => [card.id, card.title, card.status, card.assigneeId]), [
    [source.id, source.title, "review", null],
    [made.id, input.title, "todo", null],
  ]);
  const comments = await commentStore.list(source.id);
  assert.equal(comments.length, 1);
  assert.deepEqual(comments[0]!.author, author);
  assert.equal(comments[0]!.body, `Made #${made.id} to fix "Build and deploy".`);
  assert.deepEqual(await commentStore.list(made.id), []);
});

test("the description may be left out, as on the ordinary New ticket", async () => {
  const { fix, source } = await setup();
  const made = await fix.create(WS, actor, author, source.id, { workflowId: 1, title: "Fix it" });
  assert.equal(made.description, "");
});

test("a card of another workspace is not found, and nothing is made", async () => {
  const { fix, source, list, commentStore } = await setup();
  await assert.rejects(fix.create(OTHER_WS, actor, author, source.id, input), new NotFound(`Card ${source.id} not found.`));
  await assert.rejects(fix.create(WS, actor, author, 999, input), new NotFound("Card 999 not found."));
  assert.equal((await list()).length, 1);
  assert.deepEqual(await commentStore.list(source.id), []);
});

test("an empty title is refused, and nothing is made", async () => {
  const { fix, source, list, commentStore } = await setup();
  await assert.rejects(fix.create(WS, actor, author, source.id, { ...input, title: "  \n" }), /Title must not be empty/);
  assert.equal((await list()).length, 1);
  assert.deepEqual(await commentStore.list(source.id), []);
});

test("a run that is missing, not failed, or has no merge commit is refused, and nothing is made", async () => {
  for (const [workflows, mergeSha] of [
    [[workflow(2, "passed")], SHA],
    [[workflow(1, "passed")], SHA],
    [[workflow(1, "running")], SHA],
    [[workflow(1, "failed")], null],
    [[], SHA],
  ] as const) {
    const { fix, source, list, commentStore } = await setup({ workflows: [...workflows], mergeSha });
    await assert.rejects(
      fix.create(WS, actor, author, source.id, input),
      new Invalid("GitHub no longer shows this workflow run as failed on this card."),
    );
    assert.equal((await list()).length, 1);
    assert.deepEqual(await commentStore.list(source.id), []);
  }
});

test("create reads the runs again: a run that is not failed now is refused even if the dialog showed it", async () => {
  const { fix, source, list, readPage, reads } = await setup({
    workflows: [workflow(1, "failed")],
    createWorkflows: [workflow(1, "passed")],
  });
  // The card page's answer (the dialog was filled from it) says failed.
  assert.equal((await readPage()).groups[0]!.workflows![0]!.result, "failed");
  // The create route reads again and sees a run that is no longer failed.
  await assert.rejects(
    fix.create(WS, actor, author, source.id, input),
    new Invalid("GitHub no longer shows this workflow run as failed on this card."),
  );
  assert.equal(reads(), 2, "create read the runs again instead of trusting the panel");
  assert.equal((await list()).length, 1);
});

test("a server without a code host, or one that did not read the runs, is refused, and nothing is made", async () => {
  for (const state of ["no_installation", "temporarily_unavailable", "rate_limited", "app_off"] as const) {
    const { fix, source, list, commentStore } = await setup({ state });
    await assert.rejects(
      fix.create(WS, actor, author, source.id, input),
      new Invalid("ACE could not read the workflow runs of this card. Try again."),
    );
    assert.equal((await list()).length, 1);
    assert.deepEqual(await commentStore.list(source.id), []);
  }
});

test("a comment that can not be written leaves no card behind", async () => {
  const { fix, source, list, commentStore } = await setup({
    comment: () => {
      throw new Error("The comment could not be written.");
    },
  });
  await assert.rejects(fix.create(WS, actor, author, source.id, input), /The comment could not be written/);
  assert.equal((await list()).length, 1);
  assert.equal((await list())[0]!.id, source.id);
  assert.deepEqual(await commentStore.list(source.id), []);
});
