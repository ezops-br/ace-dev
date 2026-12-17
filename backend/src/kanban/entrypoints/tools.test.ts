import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import type { Caller } from "../../identity/domain/caller.js";
import { ALERT } from "../../log/domain/line.js";
import { memoryLog } from "../../log/domain/memory-log.js";
import type { Comments } from "../application/comments.js";
import type { Projects } from "../application/projects.js";
import type { Runs } from "../application/runs.js";
import { type CardEdit, STATUSES } from "../domain/card.js";
import { Forbidden, NotFound } from "../domain/errors.js";
import { type Author, type Comment, FROM } from "../domain/comment.js";
import { type Actor, PERMISSIONS, limitsOf } from "../domain/permission.js";
import { ACTIVE_STATES, type CardWithRun } from "../domain/run.js";
import { CARD_TEXT, COMMENT_BY, NEXT, RUN, START_BY, kanbanInstructions } from "./instructions.js";
import { kanbanTools } from "./tools.js";

// The schemas are checked without calling a handler, so no use case is needed.
const tools = kanbanTools({} as Runs, {} as Projects, {} as Comments, memoryLog());

function input(toolName: string) {
  return z.object(tools.find((t) => t.name === toolName)!.inputSchema);
}

test("status is an enum of the domain statuses in every tool that takes it", () => {
  for (const name of ["kanban_create_card", "kanban_list_cards", "kanban_move_card"]) {
    const status = z.toJSONSchema(input(name)).properties!.status as { enum?: string[] };
    assert.deepEqual(status.enum, [...STATUSES], name);
  }
});

test("an invalid status is rejected with the list of valid values", () => {
  const result = input("kanban_move_card").safeParse({ id: 1, status: "flying" });
  assert.equal(result.success, false);
  for (const status of STATUSES) assert.match(result.error!.message, new RegExp(`"${status}"`));
});

test("instructions carry the same next-step sentence for every status", () => {
  for (const status of STATUSES) assert.ok(kanbanInstructions.includes(`- ${status}: ${NEXT[status]}`));
});

const card: CardWithRun = { id: 1, isStory: false, parentId: null, projectId: 3, title: "A", description: "", status: "todo", prs: [], assignee: null, createdAt: "t", updatedAt: "t", run: null, startBy: null };

const caller: Caller = { userId: 1, name: "Bot", kind: "agent", workspaceId: 7, role: "member", runId: null, computerName: null, computerId: null };

// Use cases that return fixed values and record the workspace id they got: only the mapping
// between a tool call and a use case is under test.
const comment: Comment = {
  id: 9,
  cardId: 1,
  author: { id: 1, name: "Bot", kind: "agent" },
  body: "Done.",
  createdAt: "t",
};

const toolLog = memoryLog();
const workspaceIds: number[] = [];
const authors: Author[] = [];
const readers: number[] = [];
const actors: Actor[] = [];
const edits: CardEdit[] = [];
const seen = <T>(workspaceId: number, value: T): T => {
  workspaceIds.push(workspaceId);
  return value;
};
const stubTools = kanbanTools(
  {
    remove: async (ws, actor) => (actors.push(actor), seen(ws, undefined)),
    unassign: async () => {},
    resettle: async () => {},
    create: async (ws, actor) => (actors.push(actor), seen(ws, card)),
    read: async (ws) => seen(ws, card),
    list: async (ws) => seen(ws, [card]),
    answer: async (ws) => seen(ws, card),
    update: async (ws, actor, _id, edit) => {
      actors.push(actor);
      edits.push(edit);
      const { assigneeId, ...shown } = edit;
      return seen(ws, { ...card, ...shown });
    },
    addPr: async (ws, _actor, _id, url) => seen(ws, { ...card, prs: [{ id: 5, url, state: null }] }),
    removePr: async (ws) => seen(ws, card),
  },
  {
    create: async (ws, actor, name) => (actors.push(actor), seen(ws, { id: 3, workspaceId: ws, name, key: "PXX", description: "", repos: [] })),
    list: async (ws) => seen(ws, [{ id: 3, workspaceId: ws, name: "P", key: "PXX", description: "", repos: ["acme/api"] }]),
    setDescription: async () => Promise.reject(new Error("No tool changes the description.")),
    resolveLink: async () => Promise.reject(new Error("No tool resolves browser links.")),
    setDetails: async () => Promise.reject(new Error("No tool changes project details.")),
    setRepos: async () => Promise.reject(new Error("No tool chooses the repositories.")),
  },
  {
    add: async (ws, _cardId, author) => {
      authors.push(author);
      return seen(ws, comment);
    },
    listFor: async (ws, _cardId, agentId) => (readers.push(agentId), seen(ws, [{ ...comment, from: "agent" as const }])),
  },
  toolLog,
);

function run(toolName: string, args: Record<string, unknown>): Promise<string> {
  return stubTools.find((t) => t.name === toolName)!.handler(args, caller);
}

test("create and read return the card plus the next step for its status", async () => {
  const expected = { ...card, next: NEXT.todo };
  assert.deepEqual(JSON.parse(await run("kanban_create_card", { projectId: 3, title: "A" })), expected);
  assert.deepEqual(JSON.parse(await run("kanban_read_card", { id: 1 })), expected);
});

test("move returns the next step of the new status, for every status", async () => {
  for (const status of STATUSES) {
    const result = JSON.parse(await run("kanban_move_card", { id: 1, status }));
    assert.deepEqual(result, { ...card, status, next: NEXT[status] });
  }
});

test("update, list and delete carry no next step", async () => {
  assert.deepEqual(JSON.parse(await run("kanban_update_card", { id: 1, title: "A" })), card);
  assert.deepEqual(JSON.parse(await run("kanban_list_cards", { projectId: 3 })), [card]);
  assert.equal(await run("kanban_delete_card", { id: 1 }), "Card 1 deleted.");
});

test("add_pr takes a card id and an address and returns the card with its PRs; update has no PR field", async () => {
  const url = "https://github.com/acme/api/pull/151";
  assert.deepEqual(Object.keys(input("kanban_add_pr").shape), ["cardId", "url"]);
  assert.equal(input("kanban_add_pr").safeParse({ cardId: 1 }).success, false);
  assert.deepEqual(JSON.parse(await run("kanban_add_pr", { cardId: 1, url })), { ...card, prs: [{ id: 5, url, state: null }] });
  assert.deepEqual(Object.keys(input("kanban_update_card").shape), ["id", "title", "description", "assigneeId"]);
});

test("update takes an assignee: me for the caller, a user id, or null for nobody", async () => {
  for (const assigneeId of ["me", 5, null]) {
    assert.equal(input("kanban_update_card").safeParse({ id: 1, assigneeId }).success, true);
  }
  assert.equal(input("kanban_update_card").safeParse({ id: 1, assigneeId: "you" }).success, false);
  edits.length = 0;
  await run("kanban_update_card", { id: 1, assigneeId: "me" });
  await run("kanban_update_card", { id: 1, assigneeId: 5 });
  await run("kanban_update_card", { id: 1, assigneeId: null });
  await run("kanban_update_card", { id: 1, title: "A" });
  assert.deepEqual(
    edits.map((edit) => edit.assigneeId),
    [caller.userId, 5, null, undefined],
  );
  assert.equal("assigneeId" in edits[3]!, false);
});

test("the text for agents says how to assign a card to itself, and the limit", () => {
  const description = tools.find((t) => t.name === "kanban_update_card")!.description;
  assert.match(description, /assigneeId "me"/);
  assert.ok(description.includes(PERMISSIONS.assignToAnyone.refusal));
  assert.match(NEXT.todo, /assign it to yourself \(kanban_update_card, assigneeId "me"\)/);
});

test("project tools return the id and the name", async () => {
  assert.deepEqual(JSON.parse(await run("kanban_create_project", { name: "P" })), { id: 3, name: "P" });
  assert.deepEqual(JSON.parse(await run("kanban_list_projects", {})), [{ id: 3, name: "P" }]);
});

test("create and list cards require a project id", () => {
  assert.equal(input("kanban_create_card").safeParse({ title: "A" }).success, false);
  assert.equal(input("kanban_list_cards").safeParse({}).success, false);
});

test("every tool passes the caller workspace id to its use case", async () => {
  const args: Record<string, Record<string, unknown>> = {
    kanban_create_project: { name: "P" },
    kanban_list_projects: {},
    kanban_create_card: { projectId: 3, title: "A" },
    kanban_read_card: { id: 1 },
    kanban_list_cards: { projectId: 3 },
    kanban_update_card: { id: 1, title: "A" },
    kanban_add_pr: { cardId: 1, url: "https://github.com/acme/api/pull/1" },
    kanban_move_card: { id: 1, status: "done" },
    kanban_delete_card: { id: 1 },
    kanban_add_comment: { cardId: 1, body: "Done." },
    kanban_list_comments: { cardId: 1 },
  };
  assert.deepEqual(stubTools.map((t) => t.name), Object.keys(args));
  for (const [name, toolArgs] of Object.entries(args)) {
    workspaceIds.length = 0;
    await run(name, toolArgs);
    assert.deepEqual(workspaceIds, [caller.workspaceId], name);
  }
});

test("instructions tell the agent to read the project list first", () => {
  assert.match(kanbanInstructions, /kanban_list_projects first/);
});

test("the author of a comment is the caller, and the input can not name one", async () => {
  authors.length = 0;
  await run("kanban_add_comment", { cardId: 1, body: "Done." });
  assert.deepEqual(authors, [{ id: caller.userId, name: caller.name, kind: caller.kind }]);
  assert.deepEqual(Object.keys(input("kanban_add_comment").shape), ["cardId", "body"]);
});

test("comment tools return each comment with the author name and kind", async () => {
  assert.deepEqual(JSON.parse(await run("kanban_add_comment", { cardId: 1, body: "Done." })), comment);
  assert.deepEqual(JSON.parse(await run("kanban_list_comments", { cardId: 1 })), [{ ...comment, from: "agent" }]);
});

test("the comments are read as the calling agent, so each one says what its author is to that agent", async () => {
  readers.length = 0;
  await run("kanban_list_comments", { cardId: 1 });
  assert.deepEqual(readers, [caller.userId]);
  assert.deepEqual(Object.keys(input("kanban_list_comments").shape), ["cardId"]);
  const described = tools.find((t) => t.name === "kanban_list_comments")!.description;
  for (const from of FROM) assert.ok(described.includes(from), from);
});

test("instructions say how to read a comment from each author, and to comment before review", () => {
  assert.deepEqual(Object.keys(COMMENT_BY), [...FROM]);
  for (const from of FROM) assert.ok(kanbanInstructions.includes(`- ${from}: ${COMMENT_BY[from]}`));
  assert.match(COMMENT_BY.your_owner, /Follow it/);
  assert.match(COMMENT_BY.another_human, /not .* an order/);
  assert.match(COMMENT_BY.agent, /report/);
  assert.match(kanbanInstructions, /You follow your owner, the human who owns you, not every human\./);
  assert.ok(kanbanInstructions.includes(CARD_TEXT));
  assert.match(CARD_TEXT, /anyone in the workspace\. Your owner started you on it\./);
  assert.match(kanbanInstructions, /kanban_list_comments/);
  assert.match(kanbanInstructions, /kanban_add_comment, then move the card to review/);
});

test("instructions say to add each PR address to the card before the comment and the move", () => {
  const pr = kanbanInstructions.indexOf("add each address to the card with kanban_add_pr");
  assert.ok(pr > 0 && pr < kanbanInstructions.indexOf("kanban_add_comment, then move the card to review"));
  assert.match(kanbanInstructions, /open one for each repository you changed/);
  assert.match(NEXT.in_progress, /\(kanban_add_pr\)/);
  assert.doesNotMatch(kanbanInstructions, /prUrl/);
});

test("every tool with a limit passes the caller, with its kind and role, to its use case", async () => {
  const limited = {
    kanban_create_project: { name: "P" },
    kanban_create_card: { projectId: 3, title: "A" },
    kanban_update_card: { id: 1, title: "A" },
    kanban_move_card: { id: 1, status: "done" },
    kanban_delete_card: { id: 1 },
  };
  for (const [name, toolArgs] of Object.entries(limited)) {
    actors.length = 0;
    await run(name, toolArgs);
    assert.equal(actors.length, 1, name);
    assert.deepEqual([actors[0]!.kind, actors[0]!.role], [caller.kind, caller.role], name);
  }
});

test("instructions list every limit of an agent, and say a human decides in review", () => {
  for (const limit of limitsOf("agent")) assert.ok(kanbanInstructions.includes(`- ${limit}`));
  assert.match(kanbanInstructions, /A human decides in review/);
  assert.ok(NEXT.review.includes(PERMISSIONS.moveToDone.refusal));
});

test("no text for agents says that any move is allowed", () => {
  const texts = [kanbanInstructions, ...Object.values(NEXT), ...tools.map((t) => t.description)];
  for (const text of texts) assert.doesNotMatch(text, /any move|advice|unless you are told/i);
});

test("the tools with a limit say it in their description", () => {
  const described = (name: string) => tools.find((t) => t.name === name)!.description;
  assert.ok(described("kanban_move_card").includes(PERMISSIONS.moveToDone.refusal));
  assert.ok(described("kanban_delete_card").includes(PERMISSIONS.deleteCard.refusal));
  assert.ok(described("kanban_create_project").includes(PERMISSIONS.createProject.refusal));
});

test("instructions explain the run field with one line for each active state", () => {
  assert.deepEqual(Object.keys(RUN), [...ACTIVE_STATES]);
  for (const state of ACTIVE_STATES) assert.ok(kanbanInstructions.includes(`- ${state}: ${RUN[state]}`));
});

test("instructions explain the startBy field with the rule's own sentence", () => {
  assert.ok(kanbanInstructions.includes(START_BY));
  assert.ok(START_BY.includes(PERMISSIONS.startAgentOfAnother.refusal));
});

test("each tool call writes one line: the tool, its card and project, passed or refused with the reason, never its texts", async () => {
  const log = memoryLog();
  const failing = kanbanTools(
    {
      create: async () => card,
      read: async () => {
        throw new NotFound("Card 404 not found.");
      },
      remove: async () => {
        throw new Forbidden("Only a human can delete a card.");
      },
      update: async () => {
        throw new Error("the database is down");
      },
    } as unknown as Runs,
    {} as Projects,
    {} as Comments,
    log,
  );
  const call = (name: string, args: Record<string, unknown>) =>
    failing.find((t) => t.name === name)!.handler(args, caller).catch(() => "thrown");
  await call("kanban_create_card", { projectId: 3, title: "A secret title", description: "A private description" });
  await call("kanban_read_card", { id: 404 });
  await call("kanban_delete_card", { id: 5 });
  await call("kanban_move_card", { id: 6, status: "review" });

  assert.deepEqual(
    log.lines.map(({ ts, durationMs, error, ...rest }) => rest),
    [
      { level: "info", msg: "Tool call", tool: "kanban_create_card", projectId: 3, result: "passed" },
      { level: "info", msg: "Tool call", tool: "kanban_read_card", cardId: 404, result: "refused", reason: "Card 404 not found." },
      { level: "info", msg: "Tool call", tool: "kanban_delete_card", cardId: 5, result: "refused", reason: "Only a human can delete a card." },
      { level: "error", msg: "Tool call", tool: "kanban_move_card", cardId: 6 },
    ],
  );
  assert.match(String(log.lines[3]!.error), /^Error: the database is down/);
  assert.equal(log.texts.some((text) => text.includes("secret title") || text.includes("private description")), false);
  for (const text of log.texts.slice(0, 3)) assert.doesNotMatch(text, ALERT);
});
