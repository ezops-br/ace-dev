import type { Pool, PoolClient } from "pg";
import type { StoryStore, StoryTransaction } from "../application/ports.js";
import { cardNotFound, type Member } from "../domain/card.js";
import { Invalid } from "../domain/errors.js";
import type { Approval, StoryRef, TaskSummary } from "../domain/story.js";
import { storyError } from "./postgres-card-store.js";
import { insertKnowledgeIfAbsent } from "./postgres-knowledge-store.js";
import { settleOnClient } from "./postgres-run-store.js";

const approvalColumns = 'task_id AS "taskId", agent_id AS "agentId", coordinator_id AS "coordinatorId", approved_by AS "approvedBy", run_id AS "runId"';

function transaction(client: PoolClient, workspaceId: number): StoryTransaction {
  return {
    async lockDispatchOwner(storyId, pair) {
      // Suspension locks the human before their runs. Take that same lock before any card or run
      // lock. Membership, the live coordinator, approval and replay are checked under their locks.
      const locked = await client.query(
        `SELECT staff_active_human(c.assignee_id) FROM cards c
         JOIN projects p ON p.id=c.project_id
         JOIN cards story ON story.id=c.parent_id AND story.project_id=c.project_id AND story.is_story
         WHERE p.workspace_id=$1 AND story.id=$2 AND c.id=$3 AND c.assignee_id=$4`,
        [workspaceId, storyId, pair.taskId, pair.agentId]);
      return locked.rowCount === 1;
    },
    async card(id, parentId) {
      const { rows } = await client.query<StoryRef>(
        `SELECT c.id, project_id AS "projectId", parent_id AS "parentId", is_story AS "isStory",
                assignee_id AS "assigneeId", c.status
         FROM cards c JOIN projects p ON p.id = c.project_id WHERE c.id = $1 AND p.workspace_id = $2
         AND ($3::integer IS NULL OR parent_id = $3) FOR NO KEY UPDATE OF c`, [id, workspaceId, parentId ?? null]);
      if (!rows[0]) throw cardNotFound(id);
      return rows[0];
    },
    async member(id) {
      const { rows } = await client.query<Member>(
        `SELECT u.id, u.name, u.kind, u.start, u.owner_id AS "ownerId"
         FROM users u JOIN workspace_members m ON m.user_id = u.id
         WHERE m.workspace_id = $1 AND u.id = $2 FOR SHARE OF u, m`, [workspaceId, id]);
      return rows[0] ?? null;
    },
    async promote(id, projectId, skill) {
      await client.query("UPDATE cards SET is_story = true, updated_at = now() WHERE id = $1 AND NOT is_story", [id]);
      await insertKnowledgeIfAbsent(client, projectId, skill);
    },
    async approve(storyId, { taskId, agentId, coordinatorId, approvedBy }) {
      // A repeat of the same approval preserves the original dispatch receipt.
      await client.query(
        `INSERT INTO story_task_approvals (task_id, story_id, workspace_id, agent_id, coordinator_id, approved_by)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (task_id) DO NOTHING`,
        [taskId, storyId, workspaceId, agentId, coordinatorId, approvedBy]);
    },
    async approval(taskId) {
      const { rows } = await client.query<Approval>(
        `SELECT ${approvalColumns} FROM story_task_approvals WHERE task_id = $1 FOR UPDATE`, [taskId]);
      return rows[0] ?? null;
    },
    async runningHere(storyId, agentId, runId) {
      const result = await client.query(
        "SELECT 1 FROM runs WHERE id = $1 AND card_id = $2 AND agent_id = $3 AND state = 'running' FOR SHARE",
        [runId, storyId, agentId]);
      return result.rowCount === 1;
    },
    async queue(taskId, agentId) {
      await client.query("UPDATE cards SET status = 'in_progress', updated_at = now() WHERE id = $1", [taskId]);
      let existing: number | undefined;
      const { queued } = await settleOnClient(client)({ id: taskId, status: "in_progress", assigneeId: agentId }, "computer", active => {
        if (active && (active.agentId !== agentId || active.start !== "computer")) throw new Invalid("The Task's active run has changed.");
        existing = active?.id;
        return { end: null, queueFor: active ? null : agentId };
      });
      const runId = queued?.id ?? existing;
      if (runId === undefined) throw new Invalid("The Task changed. Read it again.");
      await client.query("UPDATE story_task_approvals SET run_id = $1 WHERE task_id = $2", [runId, taskId]);
      return runId;
    },
  };
}

export function postgresStoryStore(pool: Pool): StoryStore {
  return {
    async write(workspaceId, work) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await work(transaction(client, workspaceId));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        return storyError(error);
      } finally {
        client.release();
      }
    },
    async tasks(workspaceId, storyId) {
      const { rows } = await pool.query<TaskSummary>(
        `SELECT c.id, c.title, c.status,
           CASE WHEN m.user_id IS NOT NULL THEN json_build_object('id',u.id,'name',u.name,'kind',u.kind,'start',u.start,'ownerId',u.owner_id) END AS assignee,
           CASE WHEN a.task_id IS NOT NULL THEN json_build_object('taskId',c.id,'agentId',a.agent_id,'approvedBy',a.approved_by,
              'coordinatorId',a.coordinator_id,'runId',a.run_id) END AS approval,
           (SELECT json_build_object('commentId',e.id,'author',e.author_name,'body',e.body) FROM comments e
             WHERE e.card_id = c.id AND e.author_id = c.assignee_id AND e.author_kind = 'agent' AND NOT e.is_run_failure ORDER BY e.id DESC LIMIT 1) AS evidence
         FROM cards c JOIN projects p ON p.id = c.project_id LEFT JOIN users u ON u.id = c.assignee_id
           LEFT JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = p.workspace_id
           LEFT JOIN story_task_approvals a ON a.task_id = c.id
         WHERE p.workspace_id = $1 AND c.parent_id = $2 ORDER BY c.id`, [workspaceId, storyId]);
      return rows;
    },
  };
}
