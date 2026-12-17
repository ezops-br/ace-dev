import type { PoolClient } from "pg";
import type { McpReceipt, PlanningMcpTransaction } from "../application/ports.js";
import { Forbidden, NotFound } from "../domain/errors.js";
import type { PlanningOwner } from "../domain/planning.js";

type BoardReads = Pick<PlanningMcpTransaction, "requireProject" | "sharedPlans" | "sharedPlan">;

export async function mcpRecords(
  db: PoolClient,
  agent: PlanningOwner,
  writing: boolean,
  reads: BoardReads,
): Promise<PlanningMcpTransaction> {
  // Lock through commit so an owner or membership cannot be removed between the grant and its effect.
  // Serializing submissions from this one agent also gives identical concurrent request keys a single receipt.
  const locks = writing ? "FOR NO KEY UPDATE OF am FOR SHARE OF a,h,hm" : "FOR SHARE OF a,h,am,hm";
  const { rows } = await db.query<{ ownerId: number; name: string }>(
    `SELECT h.id AS "ownerId", a.name FROM users a
       JOIN workspace_members am ON am.user_id=a.id AND am.workspace_id=$1
       JOIN users h ON h.id=a.owner_id AND h.kind='human'
       JOIN workspace_members hm ON hm.user_id=h.id AND hm.workspace_id=am.workspace_id
       WHERE a.id=$2 AND a.kind='agent' ${locks}`,
    [agent.workspaceId, agent.userId],
  );
  const author = rows[0];
  if (!author) throw new Forbidden("The personal agent and its owner must belong to this workspace.");
  const scope = [agent.workspaceId, agent.userId];
  // jsonb canonicalizes object key order; omitted graph data and an explicit clear remain distinct requests.
  const fingerprint = "sha256(convert_to($5::jsonb::text,'UTF8'))";
  return {
    ...reads,
    async lockOwnerSharedPlan(projectId, planId) {
      const result = await db.query<{ owned: boolean }>(
        `SELECT created_by=$4 AS owned FROM plans
         WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND shared FOR UPDATE`,
        [agent.workspaceId, projectId, planId, author.ownerId],
      );
      if (!result.rows[0]) throw new NotFound("Plan not found.");
      if (!result.rows[0].owned) throw new Forbidden("Only the plan creator's personal agent can propose a scope.");
    },
    async receipt(submission) {
      const { rows } = await db.query<McpReceipt & { matches: boolean; owned: boolean }>(
        `SELECT r.input_hash=${fingerprint} AS matches, p.created_by=$6 AS owned, p.project_id AS "projectId",
           p.id AS "planId", r.turn_id AS "turnId", r.revision
         FROM planning_mcp_receipts r JOIN planning_turns t ON t.id=r.turn_id JOIN plans p ON p.id=t.plan_id
         WHERE r.workspace_id=$1 AND p.workspace_id=$1 AND r.agent_id=$2 AND r.action=$3 AND r.request_id=$4`,
        [...scope, submission.action, submission.clientRequestId, JSON.stringify(submission.input), author.ownerId],
      );
      if (rows[0] && !rows[0].owned) throw new Forbidden("This submission belongs to a different creator.");
      return rows[0] ?? null;
    },
    async createIntake(projectId, title, brief) {
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO plans(workspace_id,created_by,project_id,request_id,title,brief,overview,shared)
         VALUES ($1,$2,$3,gen_random_uuid(),$4,$5,$5,false) RETURNING id`,
        [agent.workspaceId, author.ownerId, projectId, title, brief],
      );
      return rows[0]!.id;
    },
    async record(submission, projectId, planId, revision, text, draft) {
      const proposal = draft ? { revision, taskKey: null, draft } : null;
      const { rows } = await db.query<{ turnId: number }>(
        `WITH item AS (
           INSERT INTO planning_turns(plan_id,request_id,role,body,agent_name,proposal)
           VALUES ($6,gen_random_uuid(),'assistant',$7,$8,$9) RETURNING id
         ) INSERT INTO planning_mcp_receipts(workspace_id,agent_id,action,request_id,input_hash,turn_id,revision)
         SELECT $1,$2,$3,$4,${fingerprint},id,$10 FROM item RETURNING turn_id AS "turnId"`,
        [
          ...scope,
          submission.action,
          submission.clientRequestId,
          JSON.stringify(submission.input),
          planId,
          text,
          author.name,
          proposal ? JSON.stringify(proposal) : null,
          revision,
        ],
      );
      await db.query("UPDATE plans SET updated_at=clock_timestamp() WHERE id=$1", [planId]);
      return { projectId, planId, revision, turnId: rows[0]!.turnId };
    },
  };
}
