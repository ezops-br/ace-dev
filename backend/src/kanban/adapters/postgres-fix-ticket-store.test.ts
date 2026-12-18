import assert from "node:assert/strict";
import { test } from "node:test";
import { cards } from "../application/cards.js";
import { fixTicket } from "../application/fix-ticket.js";
import type { PrChecks } from "../application/prs.js";
import { fixComment } from "../entrypoints/fix-ticket.js";
import { planningServer, postgresTest } from "../entrypoints/testing/planning-server.js";
import { postgresCardStore } from "./postgres-card-store.js";
import { postgresFixTicketStore } from "./postgres-fix-ticket-store.js";
import { postgresProjectStore } from "./postgres-project-store.js";

const SHA = "3f2a91c" + "0".repeat(33);
const PR = "https://github.com/acme/api/pull/151";
const facts = {
  workflow: {
    id: 123456,
    name: "Build and deploy",
    url: "https://github.com/acme/api/actions/runs/123456",
    result: "failed" as const,
  },
  prUrl: PR,
  mergeSha: SHA,
};
const title = 'Fix "Build and deploy" after api #151';
const description = "Write the description here.";

test("the fix route's use case writes the card and the comment in one transaction", postgresTest, async (t) => {
  const { db, w, mario } = await planningServer(t);
  const { rows: [project] } = await db.query<{ id: number }>(
    "INSERT INTO projects (workspace_id, name) VALUES ($1, $2) RETURNING id",
    [w, "Fix tickets"],
  );
  const { rows: [source] } = await db.query<{ id: number }>(
    "INSERT INTO cards (project_id, title, description, status) VALUES ($1, 'Retry outbox relay failures', '', 'review') RETURNING id",
    [project!.id],
  );
  const store = postgresFixTicketStore(db);
  // The route's call: read the card, re-read the failed run, then save in one transaction.
  const projects = postgresProjectStore(db);
  const cardCases = cards(postgresCardStore(db), projects, { list: async () => [] });
  const prs: Pick<PrChecks, "pipelines"> = {
    pipelines: async () => ({
      state: "ready",
      groups: [{ id: 9, url: PR, state: "merged", mergeSha: SHA, workflows: [facts.workflow] }],
    }),
  };
  const useCase = fixTicket(cardCases, prs, store, fixComment);
  const author = { id: mario.user, name: "Mario", kind: "human" as const };
  const actor = { userId: mario.user, kind: "human" as const, role: "owner" as const };
  const made = await useCase.create(w, actor, author, source!.id, { workflowId: facts.workflow.id, title, description });

  assert.equal(made.projectId, project!.id);
  assert.equal(made.title, title);
  assert.equal(made.description, description);
  assert.equal(made.status, "todo");
  assert.equal(made.assignee, null);
  assert.equal(made.run, null);
  assert.equal(made.startBy, null);
  assert.equal(made.prs.length, 0);

  const saved = await db.query("SELECT title, status, assignee_id FROM cards ORDER BY id");
  assert.deepEqual(saved.rows, [
    { title: "Retry outbox relay failures", status: "review", assignee_id: null },
    { title, status: "todo", assignee_id: null },
  ]);
  const comments = await db.query("SELECT card_id, author_id, author_name, author_kind, body FROM comments");
  assert.deepEqual(comments.rows, [{
    card_id: source!.id,
    author_id: mario.user,
    author_name: "Mario",
    author_kind: "human",
    body: `Made #${made.id} to fix the failed workflow "Build and deploy" of api #151.`,
  }]);
  assert.equal((await db.query("SELECT count(*)::int AS count FROM runs")).rows[0].count, 0);

  // A comment that the database refuses rolls the card back with it.
  const before = (await db.query("SELECT count(*)::int AS count FROM cards")).rows[0].count;
  await assert.rejects(
    store.insert({
      projectId: project!.id,
      title,
      description,
      status: "todo",
      sourceCardId: source!.id,
      author: { id: 999_999_999, name: "Nobody", kind: "human" },
      comment: () => "Made #1.",
    }),
    /foreign key/i,
  );
  assert.equal((await db.query("SELECT count(*)::int AS count FROM cards")).rows[0].count, before);
  assert.equal((await db.query("SELECT count(*)::int AS count FROM comments")).rows[0].count, 1);
});
