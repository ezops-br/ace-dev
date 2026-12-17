import { z } from "zod";
import type { Caller } from "../../identity/domain/caller.js";
import type { Route } from "../../identity/entrypoints/http.js";
import type { Tool } from "../../mcp/domain/tool.js";
import type { Knowledge } from "../application/knowledge.js";
import { Forbidden, Invalid, NotFound } from "../domain/errors.js";
import { KNOWLEDGE_KINDS, KnowledgeNameTaken } from "../domain/knowledge.js";
import { failure } from "./routes.js";

const id = z.number().int().positive().max(2 ** 31 - 1);
const pathId = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(id);
const kind = z.enum(KNOWLEDGE_KINDS);
const fields = z.strictObject({ name: z.string(), markdown: z.string() });

function pathName(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    throw new Invalid("The name in the address is invalid.");
  }
}

/** These routes use the signed-in human's existing workspace membership. */
export function knowledgeRoutes(app: Knowledge): Route[] {
  const path = "/projects/:p/knowledge";
  const detail = path + "/:kind/:name";
  const routes: Route[] = [
    {
      method: "GET", path,
      handler: async ({ params, query }, caller) => ({
        status: 200, body: await app.list(caller, pathId.parse(params.p), kind.optional().parse(query.kind)),
      }),
    },
    {
      method: "POST", path,
      handler: async ({ params, body }, caller) => ({
        status: 201, body: await app.create(caller, pathId.parse(params.p), fields.extend({ kind }).parse(body)),
      }),
    },
    {
      method: "GET", path: detail,
      handler: async ({ params }, caller) => ({
        status: 200,
        body: await app.read(caller, pathId.parse(params.p), { kind: kind.parse(params.kind), name: pathName(params.name!) }),
      }),
    },
    {
      method: "PATCH", path: detail,
      handler: async ({ params, body }, caller) => ({
        status: 200,
        body: await app.edit(caller, pathId.parse(params.p), { kind: kind.parse(params.kind), name: pathName(params.name!) }, fields.parse(body)),
      }),
    },
  ];
  return routes.map((route) => ({
    ...route,
    handler: (input, caller) => route.handler(input, caller).catch((error) =>
      error instanceof KnowledgeNameTaken ? { status: 409, body: { error: error.message } } : failure(error)),
  }));
}

function knowledgeTool<Shape extends z.ZodRawShape>(tool: Tool<Caller, Shape>): Tool<Caller> {
  const checked: Tool<Caller, Shape> = {
    ...tool,
    async handler(input, caller) {
      try {
        return await tool.handler(input, caller);
      } catch (error) {
        if (error instanceof Invalid || error instanceof NotFound || error instanceof Forbidden) throw error;
        throw new Error("ACE could not read project knowledge.");
      }
    },
  };
  return checked;
}

export function knowledgeTools(app: Knowledge): Tool<Caller>[] {
  const projectId = id.describe("Project ID from kanban_list_projects, or the project ID of your run's card.");
  return [
    knowledgeTool({
      name: "project_knowledge_list",
      description: "List the names and kinds of saved Markdown docs and skills for a project. A personal agent can call this before it has a card. A run can call this for its own project only.",
      inputSchema: { projectId, kind: kind.optional() },
      handler: async (input, caller) => JSON.stringify(await app.list(caller, input.projectId, input.kind)),
    }),
    knowledgeTool({
      name: "project_knowledge_read",
      description: "Read the current Markdown for a project doc or skill by exact name and kind. A run can read only its own project's entries.",
      inputSchema: { projectId, kind, name: z.string() },
      handler: async ({ projectId, kind, name }, caller) => JSON.stringify(await app.read(caller, projectId, { kind, name })),
    }),
  ];
}
