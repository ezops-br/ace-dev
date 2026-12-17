import { reportContext, type ProjectResult } from "../domain/result.js";
import type { Pool, PoolClient } from "pg";
import type { PlanningStore, PlanningTransaction, TurnOptions } from "../application/ports.js";
import { Forbidden, Invalid, NotFound } from "../domain/errors.js";
import {
  type Conversation,
  type ConversationSummary,
  draftScope,
  type GuestPlan,
  type GuestPlanLink,
  type Plan,
  type PlanningOwner,
  PlanningConflict,
  type PlanRef,
  type PlanSummary,
  type PublicPlan,
  shownTurn,
} from "../domain/planning.js";
import { projectNotFound } from "../domain/project.js";
import { postgresCardStore } from "./postgres-card-store.js";
import { planningRequests } from "./postgres-planning-requests.js";
import { mcpRecords } from "./postgres-planning-mcp.js";

type Row<T> = Omit<T, "updatedAt"> & { updatedAt: Date };
function withIsoDate<T extends { updatedAt: Date }>({ updatedAt, ...fields }: T) {
  return { ...fields, updatedAt: updatedAt.toISOString() };
}

function publicPlan(row: Row<PublicPlan>): PublicPlan {
  const { id, projectId, revision, status, access, visibility, updatedAt, brief, cardIds } = row;
  return {
    id,
    projectId,
    revision,
    status,
    access,
    visibility,
    updatedAt: updatedAt.toISOString(),
    brief,
    cardIds,
    ...draftScope(row),
  };
}

const CHAT_FIELDS = `c.id, c.title, c.project_id AS "projectId", c.updated_at AS "updatedAt",
  (SELECT json_build_object('id', p.id, 'projectId', p.project_id) FROM plans p WHERE p.source_conversation_id = c.id) AS plan`;
const PLAN_FIELDS = `p.id, p.project_id AS "projectId", p.title, p.revision,
  CASE WHEN p.created_by=$2 THEN p.updated_at ELSE p.scope_updated_at END AS "updatedAt",
  CASE WHEN p.published_card_ids IS NULL THEN 'draft' ELSE 'published' END AS status,
  CASE WHEN p.created_by=$2 THEN 'creator' ELSE 'reader' END AS access,
  CASE WHEN p.shared THEN 'project' ELSE 'private' END AS visibility`;
const PUBLIC_FIELDS =
  `${PLAN_FIELDS}, p.brief, p.overview, p.assumptions, p.phases, p.tasks, coalesce(p.published_card_ids,'{}') AS "cardIds"`;
const TURN_LIST = `SELECT coalesce(json_agg(json_build_object('id',t.id,'role',t.role,'text',t.body,'hasImage',t.image IS NOT NULL,'createdAt',t.created_at,
  'origin',CASE WHEN m.turn_id IS NOT NULL THEN 'mcp' END,'agentId',m.agent_id,'mcpAction',m.action,
  'intent',CASE WHEN t.role='user' THEN json_build_object('kind',coalesce(t.submission->>'kind','chat'),
    'revision',t.submission->'revision','taskKey',t.submission->'taskKey') END,
  'agentName',t.agent_name,'proposal',t.proposal,'work',(SELECT json_build_object('agentId',r.agent_id,'agentName',r.agent_name,
    'computerId',r.computer_id,'computerName',r.computer_name,
    'state',CASE WHEN r.reason='offline' THEN 'offline'
                 WHEN r.state IN ('queued','running') AND k.id IS NULL THEN 'offline'
                 WHEN r.state='queued' AND pc.seen_at < statement_timestamp() - interval '30 seconds' THEN 'offline'
                 WHEN r.state IN ('queued','running') AND r.expires_at <= statement_timestamp() THEN 'failed' ELSE r.state END,
    'reason',CASE WHEN r.state IN ('queued','running') AND k.id IS NULL THEN 'offline'
                  WHEN r.state='queued' AND pc.seen_at < statement_timestamp() - interval '30 seconds' THEN 'offline'
                  WHEN r.state IN ('queued','running') AND r.expires_at <= statement_timestamp() THEN 'timeout' ELSE r.reason END)
    FROM planning_requests r LEFT JOIN tokens k ON k.id=r.computer_id LEFT JOIN planning_computers pc ON pc.computer_id=r.computer_id
    WHERE r.turn_id=t.id ORDER BY r.id DESC LIMIT 1))
  ORDER BY t.id),'[]') FROM planning_turns t LEFT JOIN planning_mcp_receipts m ON m.turn_id=t.id WHERE`;

const missingChat = () => new NotFound("Conversation not found.");
const missingPlan = () => new NotFound("Plan not found.");

type StoredGuestLink = Omit<GuestPlanLink, "expiresAt"> & { expiresAt: Date };
const guestFields = 'token, revision, expires_at AS "expiresAt"';
function guestLink(row: StoredGuestLink): GuestPlanLink {
  return { ...row, expiresAt: row.expiresAt.toISOString() };
}

function records(db: Pool | PoolClient, owner: PlanningOwner, writing: boolean): PlanningTransaction {
  const scope = [owner.workspaceId, owner.userId];
  const owned = "workspace_id = $1 AND created_by = $2";
  const visible = "workspace_id = $1 AND (created_by = $2 OR shared)";
  return {
    ...planningRequests(db, owner),
    async guestLink(planId) {
      const { rows } = await db.query<StoredGuestLink>(
        `SELECT ${guestFields} FROM planning_guest_links WHERE plan_id=$1 AND expires_at > statement_timestamp()`, [planId],
      );
      return rows[0] ? guestLink(rows[0]) : null;
    },
    async saveGuestLink(planId, snapshot, hours) {
      const { rows } = await db.query<StoredGuestLink>(
        `INSERT INTO planning_guest_links (plan_id, revision, snapshot, expires_at)
         VALUES ($1, $2, $3, statement_timestamp() + make_interval(hours => $4))
         ON CONFLICT (plan_id) DO UPDATE SET token=EXCLUDED.token, revision=EXCLUDED.revision,
           snapshot=EXCLUDED.snapshot, expires_at=EXCLUDED.expires_at
         RETURNING ${guestFields}`, [planId, snapshot.revision, snapshot, hours],
      );
      return guestLink(rows[0]!);
    },
    async revokeGuestLink(planId, token) {
      await db.query("DELETE FROM planning_guest_links WHERE plan_id=$1 AND token=$2", [planId, token]);
    },
    async requireProject(id) {
      const lock = writing ? "FOR KEY SHARE" : "";
      const match = await db.query(`SELECT 1 FROM projects WHERE workspace_id = $1 AND id = $2 ${lock}`, [owner.workspaceId, id]);
      if (!match.rowCount) throw projectNotFound(id);
    },

    async conversations() {
      const { rows } = await db.query<Row<ConversationSummary>>(
        `SELECT ${CHAT_FIELDS} FROM conversations c WHERE ${owned} ORDER BY c.updated_at DESC, c.id DESC`,
        scope,
      );
      return rows.map(withIsoDate);
    },

    async conversationImage(conversationId, turnId) {
      const { rows } = await db.query<{ image: Buffer }>(
        `SELECT t.image FROM conversations c JOIN planning_turns t ON t.conversation_id=c.id
         WHERE c.workspace_id=$1 AND c.created_by=$2 AND c.id=$3 AND t.id=$4 AND t.image IS NOT NULL`,
        [...scope, conversationId, turnId],
      );
      if (!rows[0]) throw new NotFound("Image not found.");
      return rows[0].image.toString("base64");
    },
    async conversation(id) {
      const { rows } = await db.query<Row<Conversation> & {report:ProjectResult | null}>(
        `SELECT ${CHAT_FIELDS}, (SELECT json_build_object('id',r.id,'source',r.source,'url',r.source_url,
           'status',r.status,'facts',r.facts,'observedAt',r.observed_at) FROM project_results r WHERE r.id=c.result_id AND r.project_id=c.project_id) AS report, (${TURN_LIST} t.conversation_id = c.id) AS turns
         FROM conversations c WHERE ${owned} AND c.id = $3`,
        [...scope, id],
      );
      if (!rows[0]) throw missingChat();
      const {report,...room} = rows[0];
      return { ...withIsoDate(room), turns: room.turns.map((turn) => shownTurn(turn)),
        ...(report && {result:{id:report.id,context:reportContext(report)}}) };
    },

    async plans(projectId) {
      const { rows } = await db.query<Row<PlanSummary>>(
        `SELECT ${PLAN_FIELDS} FROM plans p WHERE ${visible} AND ($3::int IS NULL OR p.project_id = $3)
         ORDER BY "updatedAt" DESC, p.id DESC`,
        [...scope, projectId ?? null],
      );
      return rows.map(withIsoDate);
    },

    async plan(projectId, id) {
      const { rows } = await db.query<Row<Plan>>(
        `SELECT ${PUBLIC_FIELDS}, p.source_conversation_id AS "sourceConversationId",
           coalesce(p.source_snapshot,(${TURN_LIST} t.conversation_id = p.source_conversation_id AND t.id <= p.source_through_turn_id)::jsonb) AS "sourceTurns",
           (${TURN_LIST} t.plan_id = p.id) AS turns
         FROM plans p WHERE ${owned} AND p.project_id = $3 AND p.id = $4`,
        [...scope, projectId, id],
      );
      if (!rows[0]) throw missingPlan();
      const room = rows[0];
      const { phases, ...fields } = withIsoDate(room);
      return {
        ...fields,
        ...draftScope(room),
        sourceTurns: room.sourceTurns.map((turn) => shownTurn(turn)),
        turns: room.turns.map((turn) => shownTurn(turn, room)),
      };
    },

    async viewPlan(projectId, id) {
      const { rows } = await db.query<Row<PublicPlan> & { mine: boolean }>(
        `SELECT ${PUBLIC_FIELDS}, p.created_by = $2 AS mine FROM plans p
         WHERE ${visible} AND p.project_id = $3 AND p.id = $4`,
        [...scope, projectId, id],
      );
      if (!rows[0]) throw missingPlan();
      const { mine, ...room } = rows[0];
      return mine ? this.plan(projectId, id) : publicPlan(room);
    },

    // Read details in a separate statement after the lock. A writer that just committed may have added child rows.
    async lockConversation(id) {
      const match = await db.query(`SELECT 1 FROM conversations WHERE ${owned} AND id = $3 FOR UPDATE`, [...scope, id]);
      if (!match.rowCount) throw missingChat();
    },

    async lockPlan(projectId, id) {
      const match = await db.query(`SELECT 1 FROM plans WHERE ${owned} AND project_id = $3 AND id = $4 FOR UPDATE`, [
        ...scope,
        projectId,
        id,
      ]);
      if (!match.rowCount) {
        const shared = await db.query("SELECT 1 FROM plans WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND shared", [
          owner.workspaceId,
          projectId,
          id,
        ]);
        if (shared.rowCount) throw new Forbidden("Only the creator can change this plan.");
        throw missingPlan();
      }
    },

    async insertConversation(projectId, requestId, title) {
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO conversations (workspace_id, created_by, project_id, request_id, title) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (workspace_id, created_by, request_id) DO NOTHING RETURNING id`,
        [...scope, projectId, requestId, title],
      );
      if (rows[0]) return rows[0];
      const original = await db.query<{ id: number }>(`SELECT id FROM conversations WHERE ${owned} AND request_id = $3`, [
        ...scope,
        requestId,
      ]);
      return original.rows[0]!;
    },

    async insertPlan({ projectId, brief, title, origin }) {
      const requestId = "requestId" in origin ? origin.requestId : null;
      const { rows } = await db.query<PlanRef>(
        `INSERT INTO plans (workspace_id, created_by, project_id, brief, title, overview, request_id, source_conversation_id, source_through_turn_id, shared,source_snapshot)
         VALUES ($1, $2, $3, $4, $5, $4, $6, $7, $8, true,$9)
         ON CONFLICT (workspace_id, created_by, request_id) DO NOTHING RETURNING id, project_id AS "projectId"`,
        [
          ...scope,
          projectId,
          brief,
          title,
          requestId,
          "conversationId" in origin ? origin.conversationId : null,
          "throughTurnId" in origin ? origin.throughTurnId : null,
          "snapshot" in origin ? JSON.stringify(origin.snapshot) : null,
        ],
      );
      if (rows[0]) return rows[0];
      const original = await db.query<PlanRef>(
        `SELECT id, project_id AS "projectId" FROM plans WHERE ${owned} AND request_id = $3`,
        [...scope, requestId],
      );
      return original.rows[0]!;
    },

    async humanTurn(parent, turnId) {
      const [column, id] = "planId" in parent ? ["plan_id", parent.planId] : ["conversation_id", parent.conversationId];
      const { rows } = await db.query(
        `SELECT body AS text,submission FROM planning_turns WHERE ${column}=$1 AND id=$2 AND role='user'`,
        [id, turnId],
      );
      if (!rows[0]) throw new NotFound("Message not found.");
      return rows[0] as { text: string; submission: TurnOptions };
    },
    async append(parent, turn, submission) {
      const [column, id] = "planId" in parent ? ["plan_id", parent.planId] : ["conversation_id", parent.conversationId];
      const values = [id, turn.clientRequestId];
      const result = await db.query<{ id: number }>(
        `INSERT INTO planning_turns (${column}, request_id, role, body, submission, image) VALUES ($1,$2,'user',$3,$4,decode($5,'base64'))
         ON CONFLICT (${column}, request_id) DO NOTHING RETURNING id`,
        [...values, turn.text, JSON.stringify(submission), turn.image ?? null],
      );
      if (result.rows[0]) return { id: result.rows[0].id, created: true, text: turn.text, submission };
      const original = await db.query<{ id: number; text: string; submission: TurnOptions }>(
        `SELECT id,body AS text,submission FROM planning_turns WHERE ${column} = $1 AND request_id = $2 AND role = 'user'
         AND image IS NOT DISTINCT FROM decode($3,'base64')`,
        [...values, turn.image ?? null],
      );
      if (!original.rows[0]) throw new PlanningConflict("The message key is already in use.");
      return { ...original.rows[0], created: false };
    },
    async reply(parent, turnId, agentName, text, proposal) {
      const [column, id] = "planId" in parent ? ["plan_id", parent.planId] : ["conversation_id", parent.conversationId];
      await db.query(
        `INSERT INTO planning_turns (${column},request_id,role,body,agent_name,proposal,reply_to)
        VALUES ($1,gen_random_uuid(),'assistant',$2,$3,$4,$5)`,
        [id, text, agentName, proposal ? JSON.stringify(proposal) : null, turnId],
      );
    },
    async share(id, brief, draft) {
      await db.query(
        `UPDATE plans SET shared=true,brief=$4,title=$5,overview=$6,assumptions=$7,tasks=$8,phases=$9,
        revision=CASE WHEN published_card_ids IS NULL THEN revision+1 ELSE revision END, updated_at=statement_timestamp(), scope_updated_at=statement_timestamp()
        WHERE ${owned} AND id=$3`,
        [
          ...scope,
          id,
          brief,
          draft.title,
          draft.overview,
          draft.assumptions,
          JSON.stringify(draft.tasks),
          JSON.stringify(draft.phases),
        ],
      );
    },

    async touchConversation(id) {
      await db.query(`UPDATE conversations SET updated_at = clock_timestamp() WHERE ${owned} AND id = $3`, [...scope, id]);
    },
    async touchPlan(id) {
      await db.query(`UPDATE plans SET updated_at = clock_timestamp() WHERE ${owned} AND id = $3`, [...scope, id]);
    },
    async replaceDraft(id, draft) {
      await db.query(
        `UPDATE plans SET title = $4, overview = $5, assumptions = $6, tasks = $7, phases=$8, revision = revision + 1,
         updated_at = statement_timestamp(), scope_updated_at=statement_timestamp()
         WHERE ${owned} AND id = $3`,
        [...scope, id, draft.title, draft.overview, draft.assumptions, JSON.stringify(draft.tasks), JSON.stringify(draft.phases)],
      );
    },
    async insertTodoCard(projectId, task) {
      const card = await postgresCardStore(db).insert({
        projectId,
        title: task.title,
        description: task.description,
        status: "todo",
      });
      return card.id;
    },
    async recordPublication(id, cardIds) {
      await db.query(
        `UPDATE plans SET published_card_ids = $4, updated_at = statement_timestamp(), scope_updated_at=statement_timestamp()
         WHERE ${owned} AND id = $3`,
        [...scope, id, cardIds],
      );
    },
  };
}

export function postgresPlanningStore(pool: Pool): PlanningStore {
  async function transaction<T>(work: (client: PoolClient) => Promise<T>) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  return {
    read: (owner) => records(pool, owner, false),
    async guestSnapshot(token) {
      const { rows } = await pool.query<{ snapshot: GuestPlan }>(
        "SELECT snapshot FROM planning_guest_links WHERE token=$1 AND expires_at > statement_timestamp()", [token],
      );
      return rows[0]?.snapshot ?? null;
    },
    write(owner, work) {
      return transaction(async (client) => {
        // Serialize membership removal with a write which has already passed HTTP authentication.
        const member = await client.query(
          "SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 FOR KEY SHARE",
          [owner.workspaceId, owner.userId],
        );
        if (!member.rowCount) throw new NotFound("Workspace not found.");
        return work(records(client, owner, true));
      });
    },
    asAgent(agent, writing, work) {
      return transaction(async (client) => {
        // A null personal owner in the projection always selects public timestamps and reader capabilities.
        const board = [agent.workspaceId, null];
        const tx = await mcpRecords(client, agent, writing, {
          requireProject: records(client, agent, writing).requireProject,
          async sharedPlans(projectId) {
            const { rows } = await client.query<Row<PlanSummary>>(
              `SELECT ${PLAN_FIELDS} FROM plans p WHERE p.workspace_id=$1 AND p.project_id=$3 AND p.shared
               ORDER BY p.scope_updated_at DESC, p.id DESC`,
              [...board, projectId],
            );
            return rows.map(withIsoDate);
          },
          async sharedPlan(projectId, planId) {
            const { rows } = await client.query<Row<PublicPlan>>(
              `SELECT ${PUBLIC_FIELDS} FROM plans p WHERE p.workspace_id=$1 AND p.project_id=$3 AND p.id=$4 AND p.shared`,
              [...board, projectId, planId],
            );
            if (!rows[0]) throw missingPlan();
            return publicPlan(rows[0]);
          },
        });
        return work(tx);
      });
    },
  };
}
