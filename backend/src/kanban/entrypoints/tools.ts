import { z } from "zod";
import type { Caller } from "../../identity/domain/caller.js";
import type { Log } from "../../log/domain/line.js";
import type { Tool } from "../../mcp/domain/tool.js";
import type { Comments } from "../application/comments.js";
import type { Projects } from "../application/projects.js";
import type { Runs } from "../application/runs.js";
import { DEFAULT_STATUS, STATUSES } from "../domain/card.js";
import { FROM } from "../domain/comment.js";
import { Forbidden, Invalid, NotFound } from "../domain/errors.js";
import { PERMISSIONS } from "../domain/permission.js";
import { PlanningConflict } from "../domain/planning.js";
import type { Project } from "../domain/project.js";
import type { CardWithRun } from "../domain/run.js";
import { ME, NEXT } from "./instructions.js";
import { STORY_COORDINATOR_SKILL } from "./story-coordinator-skill.js";

const id = z.number().int().describe("Card id.");
const cardId = z.number().int().describe("Card id.");
const projectId = z.number().int().describe("Project id, from kanban_list_projects.");
const status = z.enum(STATUSES);

// Only gives the handler its input type; a Tool is still plain data.
function tool<Shape extends z.ZodRawShape>(t: Tool<Caller, Shape>): Tool<Caller> {
  return t;
}

// Every handler passes the caller's workspace id to the use case. The agent never sends it.
// A use case with a limit also gets the caller, as its kind and role.
const json = (value: unknown) => JSON.stringify(value);
function withNext(card: CardWithRun) {
  if (!card.isStory || card.status !== "in_progress") return json({ ...card, next: NEXT[card.status] });
  const { kind, name } = STORY_COORDINATOR_SKILL;
  const args = json({ projectId: card.projectId, kind, name });
  const next = `Call project_knowledge_read(${args}) before coordinating this Story. Read the saved skill each time you start or resume. Then read kanban_story_tasks, dispatch only approved pairs and leave a checkpoint. Move the Story to todo to release this executor while waiting. On return, read the Task comments, post your review and move the Story to review.`;
  return json({ ...card, next });
}
const shown = (project: Project) => ({ id: project.id, name: project.name });

/** A number of the input, for the log: a card or a project id. */
const idIn = (value: unknown) => (typeof value === "number" ? value : undefined);

/**
 * The tool with one line in the log for each call: the tool and resource IDs from its input,
 * whether it passed or was refused, and its time. A refusal says why; anything else thrown is a
 * fault. The input's texts never go to the log. The card tools use `id` or `cardId`.
 */
export function loggedTool(tool: Tool<Caller>, log: Log): Tool<Caller> {
  return {
    ...tool,
    async handler(input, caller) {
      const started = performance.now();
      const fields = () => ({
        tool: tool.name,
        cardId: idIn(input.cardId) ?? idIn(input.id),
        planId: idIn(input.planId),
        projectId: idIn(input.projectId),
        durationMs: Math.round(performance.now() - started),
      });
      try {
        const text = await tool.handler(input, caller);
        log.info("Tool call", { ...fields(), result: "passed" });
        return text;
      } catch (error) {
        if (error instanceof Invalid || error instanceof NotFound || error instanceof Forbidden || error instanceof PlanningConflict) {
          log.info("Tool call", { ...fields(), result: "refused", reason: error.message });
        } else {
          log.error("Tool call", error, fields());
        }
        throw error;
      }
    },
  };
}

// The card tools go through `runs`, which settles the runs of a card after a change and shows the
// active run on every card answer.
export function kanbanTools(runs: Omit<Runs, "startManaged">, projects: Projects, comments: Pick<Comments, "add" | "listFor">, log: Log): Tool<Caller>[] {
  const tools = [
    tool({
      name: "kanban_create_project",
      description: `Creates a project (one board) in your workspace and returns it. ${PERMISSIONS.createProject.refusal}`,
      inputSchema: { name: z.string() },
      handler: async (input, caller) => json(shown(await projects.create(caller.workspaceId, caller, input.name))),
    }),
    tool({
      name: "kanban_list_projects",
      description: "Lists the projects of your workspace. Call it first: cards live in a project.",
      inputSchema: {},
      handler: async (_input, caller) => json((await projects.list(caller.workspaceId)).map(shown)),
    }),
    tool({
      name: "kanban_create_card",
      description: "Creates a card in a project and returns it.",
      inputSchema: {
        projectId,
        clientRequestId: z.uuid().optional().describe("Reuse this UUID when retrying creation of the same child Task."),
        parentId: id.optional().describe("Root Story in the same project, when creating a Task."),
        title: z.string(),
        description: z.string().optional(),
        assigneeId: z.number().int().positive().nullable().optional(),
        status: status.optional().describe(`Default: ${DEFAULT_STATUS}.`),
      },
      handler: async (input, caller) => withNext(await runs.create(caller.workspaceId, caller, input)),
    }),
    tool({
      name: "kanban_read_card",
      description: "Returns one card by id. Read a card before you work on it.",
      inputSchema: { id },
      handler: async (input, caller) => withNext(await runs.read(caller.workspaceId, caller, input.id)),
    }),
    tool({
      name: "kanban_list_cards",
      description: "Lists the cards of a project ordered by id, optionally only those in one status.",
      inputSchema: { projectId, status: status.optional() },
      handler: async (input, caller) =>
        json(await runs.list(caller.workspaceId, caller, input.projectId, input.status)),
    }),
    tool({
      name: "kanban_update_card",
      description: `Changes the title, the description and/or the assignee of a card and returns it. To assign it to yourself, give assigneeId "${ME}". ${PERMISSIONS.assignToAnyone.refusal}`,
      inputSchema: {
        id,
        title: z.string().optional(),
        description: z.string().optional(),
        assigneeId: z
          .union([z.number().int(), z.literal(ME)])
          .nullable()
          .optional()
          .describe(`Who the card is given to: "${ME}" for yourself, or a user id. Null gives it to nobody.`),
      },
      handler: async ({ id, assigneeId, ...changes }, caller) =>
        json(
          await runs.update(caller.workspaceId, caller, id, {
            ...changes,
            // Left out stays left out: only a given value is passed on.
            ...(assigneeId !== undefined && { assigneeId: assigneeId === ME ? caller.userId : assigneeId }),
          }),
        ),
    }),
    tool({
      name: "kanban_add_pr",
      description:
        "Adds the address of a pull request to a card and returns the card. Add one for each repository " +
        "you changed. An address the card has already is kept once.",
      inputSchema: { cardId, url: z.string().describe("Address of the pull request, an http or https URL.") },
      handler: async (input, caller) => json(await runs.addPr(caller.workspaceId, caller, input.cardId, input.url)),
    }),
    tool({
      name: "kanban_move_card",
      description:
        "Moves a card to another status and returns it. Usual flow: in_progress when you start, " +
        `review when you deliver. ${PERMISSIONS.moveToDone.refusal}`,
      inputSchema: { id, status },
      handler: async (input, caller) =>
        withNext(await runs.update(caller.workspaceId, caller, input.id, { status: input.status })),
    }),
    tool({
      name: "kanban_delete_card",
      description: `Deletes a card by id. ${PERMISSIONS.deleteCard.refusal}`,
      inputSchema: { id },
      handler: async (input, caller) => {
        await runs.remove(caller.workspaceId, caller, input.id);
        return `Card ${input.id} deleted.`;
      },
    }),
    tool({
      name: "kanban_add_comment",
      description:
        "Writes a comment on a card and returns it. You are the author. " +
        "Use it to report what you did, or to ask a human a question.",
      inputSchema: { cardId, body: z.string() },
      handler: async (input, caller) =>
        json(
          await comments.add(
            caller.workspaceId,
            input.cardId,
            { id: caller.userId, name: caller.name, kind: caller.kind },
            input.body,
          ),
        ),
    }),
    tool({
      name: "kanban_list_comments",
      description:
        "Lists the comments of a card, oldest first. Each one shows its author's name and kind " +
        `(human or agent), and in the from field what the author is to you (${FROM.join(", ")}). ` +
        "Read them before you work on a card.",
      inputSchema: { cardId },
      handler: async (input, caller) =>
        json(await comments.listFor(caller.workspaceId, input.cardId, caller.userId)),
    }),
  ];
  return tools.map((one) => loggedTool(one, log));
}
