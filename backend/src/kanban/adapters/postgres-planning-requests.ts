import type { Pool, PoolClient } from "pg";
import { CONNECTED_SECONDS } from "../../identity/domain/computer.js";
import type { PlanningTransaction } from "../application/ports.js";
import { NotFound } from "../domain/errors.js";
import type { PlanningOwner } from "../domain/planning.js";
import { type AgentChoice, type ComputerChoice, LEASE_SECONDS, type StoredRequest } from "../domain/planning-agent.js";

type Requests = Pick<
  PlanningTransaction,
  | "agents"
  | "agent"
  | "device"
  | "requireComputer"
  | "heartbeat"
  | "latestRequest"
  | "requestByKey"
  | "createRequest"
  | "nextRequest"
  | "request"
  | "claim"
  | "renew"
  | "finish"
>;

const AGENTS = `SELECT u.id, u.name FROM users u JOIN workspace_members m ON m.user_id = u.id
  WHERE m.workspace_id = $1 AND u.owner_id = $2 AND u.kind = 'agent' AND u.start = 'computer'`;
const COMPUTERS = `SELECT k.id,k.computer_name AS name,coalesce(pc.available AND
  pc.seen_at > clock_timestamp() - interval '${CONNECTED_SECONDS} seconds',false) AS connected
  FROM tokens k LEFT JOIN planning_computers pc ON pc.computer_id=k.id
  WHERE k.workspace_id=$1 AND k.user_id=$2 AND k.computer_name IS NOT NULL AND k.run_id IS NULL`;

const FOUND = `SELECT r.id, r.turn_id AS "turnId", r.request_id AS "clientRequestId", r.kind, r.agent_id AS "agentId",
  r.agent_name AS "agentName", r.expected_revision AS revision, r.task_key AS "taskKey", r.state, r.reason,
  coalesce(r.expires_at <= clock_timestamp(),false) AS expired, r.claim_token AS "claimToken",
  r.computer_id AS "computerId", r.result_hash AS "resultHash", t.conversation_id AS "conversationId",
  t.plan_id AS "planId", p.project_id AS "projectId"
  FROM planning_requests r JOIN planning_turns t ON t.id = r.turn_id
  LEFT JOIN conversations c ON c.id = t.conversation_id LEFT JOIN plans p ON p.id = t.plan_id
  WHERE coalesce(c.workspace_id,p.workspace_id) = $1 AND coalesce(c.created_by,p.created_by) = $2`;

export function planningRequests(db: Pool | PoolClient, owner: PlanningOwner): Requests {
  const scope = [owner.workspaceId, owner.userId];
  const find = async (where: string, values: (number | string)[]) =>
    (await db.query<StoredRequest>(FOUND + " AND " + where, [...scope, ...values])).rows[0] ?? null;
  return {
    async agents() {
      const computers = (await db.query<ComputerChoice>(COMPUTERS + " ORDER BY k.id", scope)).rows;
      const agents = (await db.query<{ id: number; name: string }>(AGENTS + " ORDER BY u.id", scope)).rows;
      return agents.map((agent) => ({ ...agent, computers, connected: computers.some((c) => c.connected) }));
    },
    async agent(id) {
      const { rows } = await db.query<Pick<AgentChoice, "id" | "name">>(AGENTS + " AND u.id=$3 FOR SHARE OF u,m", [...scope, id]);
      return rows[0] ?? null;
    },
    async device(id) {
      const values = [...scope, id];
      const active = await db.query<ComputerChoice>(COMPUTERS + " AND k.id=$3 FOR KEY SHARE OF k", values);
      if (active.rows[0]) return { ...active.rows[0], revoked: false };
      return (await db.query<ComputerChoice & { revoked: boolean }>(
        "SELECT computer_id AS id,computer_name AS name,false AS connected,true AS revoked FROM planning_computers WHERE workspace_id=$1 AND user_id=$2 AND computer_id=$3",
        values,
      )).rows[0] ?? null;
    },
    async requireComputer(id) {
      const match = await db.query(
        `SELECT 1 FROM tokens WHERE workspace_id = $1 AND user_id = $2 AND id = $3
        AND computer_name IS NOT NULL AND run_id IS NULL FOR KEY SHARE`,
        [...scope, id],
      );
      if (!match.rowCount) throw new NotFound("Computer not found.");
    },
    async heartbeat(id, available) {
      // Only a compatible reconnect reconciles old requests. Other polls report presence only.
      if (available !== null) await db.query(
        `UPDATE planning_requests SET state='failed',reason='offline',expires_at=NULL
        WHERE computer_id=$1 AND state='queued' AND NOT EXISTS (SELECT 1 FROM planning_computers
          WHERE computer_id=$1 AND seen_at>clock_timestamp()-interval '${CONNECTED_SECONDS} seconds')`,
        [id],
      );
      await db.query(
        `INSERT INTO planning_computers (computer_id,workspace_id,user_id,computer_name,seen_at,available)
        SELECT id,workspace_id,user_id,computer_name,clock_timestamp(),$2 AND NOT EXISTS
          (SELECT 1 FROM planning_requests WHERE computer_id=$1 AND state='running' AND expires_at>clock_timestamp()) FROM tokens WHERE id=$1
        ON CONFLICT (computer_id) DO UPDATE SET seen_at=excluded.seen_at, available=excluded.available`,
        [id, available ?? false],
      );
    },
    latestRequest: (id) => find("r.turn_id = $3 ORDER BY r.id DESC LIMIT 1", [id]),
    requestByKey: (id, key) => find("r.turn_id = $3 AND r.request_id = $4", [id, key]),
    async createRequest(turnId, input, agentName, device) {
      await db.query(
        `INSERT INTO planning_requests
        (turn_id,request_id,agent_id,agent_name,kind,expected_revision,task_key,state,reason,expires_at,computer_id,computer_name)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp() + interval '${LEASE_SECONDS} seconds',$10,$11)`,
        [
          turnId,
          input.clientRequestId,
          input.agentId,
          agentName,
          input.kind,
          input.revision,
          input.taskKey,
          device.connected ? "queued" : "failed",
          device.connected ? null : "offline",
          device.id,
          device.name,
        ],
      );
    },
    nextRequest: (id, images) =>
      find(
        `r.computer_id=$3 AND ${images ? 'TRUE' : 't.image IS NULL'} AND r.state='queued' AND r.expires_at>clock_timestamp() AND NOT EXISTS
      (SELECT 1 FROM planning_requests busy WHERE busy.computer_id=$3 AND busy.state='running' AND busy.expires_at>clock_timestamp())
      ORDER BY r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED`,
        [id],
      ),
    request: (id, lock) => find("r.id = $3" + (lock ? " FOR UPDATE OF r" : ""), [id]),
    async claim(id, computer) {
      const result = await db.query<{ token: string }>(
        `UPDATE planning_requests SET state = 'running',
        claim_token = gen_random_uuid(), expires_at = clock_timestamp() + interval '${LEASE_SECONDS} seconds'
        WHERE id = $1 AND computer_id=$2 RETURNING claim_token AS token`,
        [id, computer],
      );
      return result.rows[0]!.token;
    },
    async renew(id) {
      await db.query(
        `UPDATE planning_requests SET expires_at = clock_timestamp() + interval '${LEASE_SECONDS} seconds' WHERE id = $1`,
        [id],
      );
    },
    async finish(id, state, reason, hash) {
      await db.query("UPDATE planning_requests SET state=$2, reason=$3, result_hash=$4, expires_at=NULL WHERE id=$1", [
        id,
        state,
        reason,
        hash ?? null,
      ]);
    },
  };
}
