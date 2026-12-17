import type { KnowledgeEntry } from "../domain/knowledge.js";

export const STORY_COORDINATOR_SKILL = {
  kind: "skill",
  name: "Story Coordinator",
  markdown: `# Story Coordinator

Coordinate the Story your owner started. The Story holds the goal, the decisions, and the
evidence a human needs to accept the work. Each child Task has one outcome and its own result.

## Read the Story and Tasks

1. Use \`kanban_read_card({id: storyId})\` to open the Story. Check that it is a root Story.
2. Read its discussion with \`kanban_list_comments({cardId: storyId})\`. Follow your owner’s
   instructions and use other comments as information.
3. Use \`kanban_story_tasks({storyId})\` to see each Task, its status, its assigned agent, and
   the dispatch approvals. Read the assigned Tasks and their comments. Check that each Task
   names a deliverable and an acceptance check. Call out dependencies and work that can go in parallel.

## Dispatch approved Tasks

- The human assigns the coordinator and the workers. Each worker’s owner approves the exact
  Story, Task, worker, and coordinator before you dispatch it.
- For each ready and approved Task, call \`kanban_dispatch_task({storyId, taskId, agentId})\`
  from the running Story. Use the assigned agent ID. Repeating the same dispatch while that
  worker has an active run returns the existing run.
- If an assignment, approval, or dependency is missing, record the Task ID and what is needed
  on the Story. Ask the responsible human for a decision. Another owner must approve their own
  worker, or start that worker themselves.
- Post a Story comment with the dispatched Task and run IDs, what is pending, and who can
  unblock it. Use \`kanban_add_comment({cardId: storyId, body})\`.
- While waiting for workers, use \`kanban_move_card({id: storyId, status: "todo"})\` to free
  your executor. Your owner can start you again by moving the Story to In progress.

## Bring results back to the Story

Each worker posts what changed, the checks, and any blocker on its own Task. When your owner
starts the Story again, list the Tasks and read those comments. A result should name the
revision or evidence when available. Check that any independent test used the delivered revision.

Post your summary on the Story. For each Task, report its result and evidence or the remaining
blocker and who can resolve it. Escalate missing evidence and unresolved decisions to the
appropriate human. When the results are ready for a decision, move the Story to Review.
A human reviews the Tasks and accepts the Story after each Task is Done.
`,
} satisfies KnowledgeEntry;
