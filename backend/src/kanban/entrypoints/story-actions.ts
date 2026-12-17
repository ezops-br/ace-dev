import { z } from "zod";
import type { Caller } from "../../identity/domain/caller.js";
import type { Route } from "../../identity/entrypoints/http.js";
import type { Tool } from "../../mcp/domain/tool.js";
import type { Stories } from "../application/stories.js";
import { failure } from "./routes.js";

const id = z.number().int().positive().max(2 ** 31 - 1);
const path = z.object({ id: z.coerce.number().pipe(id) });
const pair = z.object({ taskId: id, agentId: id });
const approval = z.object({ coordinatorId: id, pairs: z.array(pair).nonempty() });

export function storyRoutes(stories: Stories): Route[] {
  const routes: Route[] = [
    {
      method: "POST", path: "/cards/:id/story",
      handler: async ({ params }, caller) => ({
        status: 200, body: await stories.promote(caller.workspaceId, caller, path.parse(params).id),
      }),
    },
    {
      method: "GET", path: "/cards/:id/tasks",
      handler: async ({ params }, caller) => ({
        status: 200, body: await stories.tasks(caller.workspaceId, path.parse(params).id),
      }),
    },
    {
      method: "POST", path: "/cards/:id/approvals",
      handler: async ({ params, body }, caller) => {
        const { coordinatorId, pairs } = approval.parse(body);
        return { status: 200, body: await stories.approve(caller.workspaceId, caller, path.parse(params).id, coordinatorId, pairs) };
      },
    },
  ];
  return routes.map(route => ({ ...route, handler: (input, caller) => route.handler(input, caller).catch(failure) }));
}

export function storyTools(stories: Stories): Tool<Caller>[] {
  const tasks: Tool<Caller, { storyId: typeof id }> = {
    name: "kanban_story_tasks",
    description: "List a Story's Tasks, assigned workers, approvals, dispatch receipts and latest worker comments. Read the Task comments for the full evidence.",
    inputSchema: { storyId: id },
    handler: async ({ storyId }, caller) => JSON.stringify(await stories.tasks(caller.workspaceId, storyId)),
  };
  const dispatch: Tool<Caller, { storyId: typeof id; taskId: typeof id; agentId: typeof id }> = {
    name: "kanban_dispatch_task",
    description: "From the running Story coordinator, queue one named local worker approved by its owner. Repeating a dispatch returns the same run id.",
    inputSchema: { storyId: id, ...pair.shape },
    handler: async ({ storyId, ...given }, caller) => JSON.stringify(await stories.dispatch(caller.workspaceId, caller, storyId, given)),
  };
  return [tasks, dispatch];
}
