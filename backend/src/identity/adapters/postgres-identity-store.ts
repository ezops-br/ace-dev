import { SANDBOX_COMPUTER } from "../domain/computer.js";
import type { Pool, PoolClient } from "pg";
import type { IdentityStore, IdentityWrites, Membership, SignupDemoLink } from "../application/ports.js";
import type { Agent, AgentToken } from "../domain/agent.js";
import type { Caller } from "../domain/caller.js";
import type { Computer } from "../domain/computer.js";
import type { EmailLink } from "../domain/email-link.js";
import type { Engine, EngineCheck, EngineStatus } from "../domain/engine.js";
import type { McpServer, RunMcpServer } from "../domain/mcp-server.js";
import type { Person } from "../domain/people.js";
import type { Provider } from "../domain/sign-in.js";
import type { Kind, Member, Role, Start, User } from "../domain/user.js";

type UserRow = {
  id: number;
  name: string;
  kind: Kind;
  email: string | null;
  password_hash: string | null;
  suspended: boolean;
  owner_id: number | null;
  start: Start | null;
};

function toUser(row: UserRow): User {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    email: row.email,
    passwordHash: row.password_hash,
    ...(row.suspended && { suspended: true }),
    ownerId: row.owner_id,
    start: row.start,
  };
}

// The kept form of the saved email, which may have its old spelling. The unique index
// users_email_kept is on the same words.
const EMAIL_KEPT = "lower(btrim(email))";

async function findUserByEmail(db: Pool | PoolClient, email: string): Promise<User | null> {
  const { rows } = await db.query<UserRow>(`SELECT * FROM users WHERE ${EMAIL_KEPT} = $1`, [email]);
  return rows[0] ? toUser(rows[0]) : null;
}

// Separate namespaces for transaction locks on emails and provider accounts.
const EMAIL_LOCK = 2301;
const LOGIN_LOCK = 2302;

const LINK = `secret_hash AS "secretHash", created_at AS "createdAt", expires_at AS "expiresAt", used_at AS "usedAt"`;

async function listMembers(db: Pool | PoolClient, workspaceId: number): Promise<Member[]> {
  const { rows } = await db.query<Member>(
    `SELECT u.id, u.name, u.kind, u.owner_id AS "ownerId", u.start, u.managed_workspace_id = m.workspace_id AS managed FROM workspace_members m
     JOIN users u ON u.id = m.user_id
     WHERE m.workspace_id = $1 ORDER BY u.id`,
    [workspaceId],
  );
  return rows.map(({ managed, ...member }) => managed ? { ...member, managed: true } : member);
}

// "authorization" is a reserved word of SQL: it is always quoted.
const MCP_SERVER = `id, name, url, "authorization" IS NOT NULL AS token, created_at AS "createdAt"`;

async function listMcpServers(db: Pool | PoolClient, agentId: number): Promise<McpServer[]> {
  const { rows } = await db.query<McpServer>(`SELECT ${MCP_SERVER} FROM agent_mcp_servers WHERE agent_id = $1 ORDER BY id`, [agentId]);
  return rows;
}

const PEOPLE = `SELECT u.id, u.name, u.email, m.role FROM workspace_members m
  JOIN users u ON u.id = m.user_id
  WHERE m.workspace_id = $1 AND u.kind = 'human' ORDER BY u.id`;

// A computer of a human: not the token of a cloud sandbox, which is made for one run.
const A_COMPUTER = "computer_name IS NOT NULL AND run_id IS NULL";

// A token of an agent's own: not made for a run and not a computer.
const OWN_TOKEN = "run_id IS NULL AND computer_name IS NULL";

const COMPUTER = `id, computer_name AS name, created_at AS "createdAt", last_seen_at AS "lastSeenAt"`;

type EngineRow = { claude: EngineStatus; codex: EngineStatus; checked_at: Date };
const toCheck = ({ claude, codex, checked_at }: EngineRow): EngineCheck => ({ statuses: { claude, codex }, checkedAt: checked_at });

async function setEngine(db: Pool | PoolClient, agentId: number, engine: Engine) {
  await db.query("UPDATE users SET engine = $2 WHERE id = $1 AND kind = 'agent'", [agentId, engine]);
}

/**
 * The one write of a human's default agent, for the route (on the pool) and the seed (in its
 * transaction). Only an agent of this human that is a member of the workspace may be chosen; with
 * a managed agent, the workspace's ACE too. The saved agent, or null. It never creates ACE.
 */
async function saveDefaultAgent(db: Pool | PoolClient, managedAgent: boolean, workspaceId: number, humanId: number, agentId: number) {
  const { rows } = await db.query<{ agentId: number }>(
    `WITH choice AS (
       SELECT u.id FROM users u
       JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = $1
       WHERE u.id = $3 AND u.kind = 'agent' AND (u.owner_id = $2 OR ($4 AND u.managed_workspace_id = $1))
       FOR KEY SHARE OF m
     )
     INSERT INTO default_agents (workspace_id, human_id, agent_id) SELECT $1,$2,id FROM choice
     ON CONFLICT (workspace_id, human_id) DO UPDATE SET agent_id = excluded.agent_id
     RETURNING agent_id AS "agentId"`,
    [workspaceId, humanId, agentId, managedAgent]);
  return rows[0]?.agentId ?? null;
}

export type SignupDemoSeed = (client: PoolClient, workspaceId: number) => Promise<{
  projectId: number;
  version: number;
  cardIds: Record<string, number>;
}>;

function writesOn(client: PoolClient, seedSignupDemo: SignupDemoSeed | undefined, managedAgent: boolean): IdentityWrites {
  return {
    saveDefaultAgent: (workspaceId, humanId, agentId) => saveDefaultAgent(client, managedAgent, workspaceId, humanId, agentId),
    setEngine: (agentId, engine) => setEngine(client, agentId, engine),

    // Ends with the transaction. Two emails may share a key: then they only wait for each other.
    async lockEmail(email) {
      await client.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [EMAIL_LOCK, email]);
    },

    async lockUser(userId) {
      const { rows } = await client.query<UserRow>("SELECT * FROM users WHERE id = $1 FOR UPDATE", [userId]);
      return rows[0] ? toUser(rows[0]) : null;
    },
    async registerSignupDemo(userId) {
      if (!seedSignupDemo) return;
      await client.query("INSERT INTO signup_demos (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    },
    async signupDemoPending(userId) {
      if (!seedSignupDemo) return false;
      const result = await client.query("SELECT 1 FROM signup_demos WHERE user_id = $1 AND template_version IS NULL", [userId]);
      return result.rowCount === 1;
    },
    async completeSignupDemo(userId, workspaceId) {
      if (!seedSignupDemo) throw new Error("The signup demo writer is missing.");
      const { projectId, version, cardIds } = await seedSignupDemo(client, workspaceId);
      const saved = await client.query(
        "UPDATE signup_demos SET project_id = $2, template_version = $3, card_ids = $4 WHERE user_id = $1 AND template_version IS NULL",
        [userId, projectId, version, cardIds],
      );
      if (saved.rowCount !== 1) throw new Error("The signup demo receipt could not be completed.");
    },

    findUserByEmail: (email) => findUserByEmail(client, email),

    async renameUser(userId, name) {
      await client.query("UPDATE users SET name = $2 WHERE id = $1", [userId, name]);
    },

    async setPassword(userId, passwordHash) {
      await client.query("UPDATE users SET password_hash = $2 WHERE id = $1", [userId, passwordHash]);
    },

    async findLink(userId) {
      const { rows } = await client.query<EmailLink>(`SELECT ${LINK} FROM email_links WHERE user_id = $1`, [userId]);
      return rows[0] ?? null;
    },

    async findLinkOwner(secretHash) {
      const { rows } = await client.query<{ user_id: number }>("SELECT user_id FROM email_links WHERE secret_hash = $1", [
        secretHash,
      ]);
      return rows[0]?.user_id ?? null;
    },

    async saveLink(userId, { secretHash, createdAt, expiresAt, usedAt }) {
      await client.query(
        `INSERT INTO email_links (user_id, secret_hash, created_at, expires_at, used_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id) DO UPDATE SET secret_hash = EXCLUDED.secret_hash, created_at = EXCLUDED.created_at,
           expires_at = EXCLUDED.expires_at, used_at = EXCLUDED.used_at`,
        [userId, secretHash, createdAt, expiresAt, usedAt],
      );
    },

    async markLinkUsed(userId, at) {
      await client.query("UPDATE email_links SET used_at = $2 WHERE user_id = $1", [userId, at]);
    },

    async deleteLink(userId, onlyHash) {
      await client.query("DELETE FROM email_links WHERE user_id = $1 AND ($2::text IS NULL OR secret_hash = $2)", [
        userId,
        onlyHash ?? null,
      ]);
    },

    async insertSession(secretHash, userId, expiresAt) {
      await client.query("INSERT INTO sessions (secret_hash, user_id, expires_at) VALUES ($1, $2, $3)", [
        secretHash,
        userId,
        expiresAt,
      ]);
    },

    async hasSession(userId, secretHash) {
      const { rowCount } = await client.query("SELECT 1 FROM sessions WHERE user_id = $1 AND secret_hash = $2", [
        userId,
        secretHash,
      ]);
      return rowCount === 1;
    },

    async deleteSessions(userId, keepSecretHash) {
      await client.query("DELETE FROM sessions WHERE user_id = $1 AND secret_hash IS DISTINCT FROM $2", [
        userId,
        keepSecretHash,
      ]);
    },

    async countWorkspaces(userId) {
      const { rows } = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM workspace_members WHERE user_id = $1",
        [userId],
      );
      return rows[0]!.count;
    },

    async insertWorkspace(name) {
      const { rows } = await client.query<{ id: number }>(
        "INSERT INTO workspaces (name) VALUES ($1) RETURNING id",
        [name],
      );
      return rows[0]!.id;
    },

    async insertUser(user) {
      const { rows } = await client.query<UserRow>(
        `INSERT INTO users (name, email, password_hash, kind, owner_id, start)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [user.name, user.email, user.passwordHash, user.kind, user.ownerId, user.start],
      );
      return toUser(rows[0]!);
    },

    async addMember(workspaceId, userId, role) {
      await client.query(
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)",
        [workspaceId, userId, role],
      );
    },

    // The lock makes two changes of the people of one workspace wait for each other.
    async listPeople(workspaceId) {
      await client.query("SELECT id FROM workspaces WHERE id=$1 FOR NO KEY UPDATE", [workspaceId]);
      return (await client.query<Person>(`${PEOPLE} FOR UPDATE OF m`, [workspaceId])).rows;
    },

    listMembers: (workspaceId) => listMembers(client, workspaceId),

    async removeMembers(workspaceId, userIds) {
      await client.query("DELETE FROM tokens WHERE workspace_id = $1 AND user_id = ANY($2::int[])", [
        workspaceId,
        userIds,
      ]);
      await client.query("DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = ANY($2::int[])", [
        workspaceId,
        userIds,
      ]);
      await client.query("DELETE FROM agent_mcp_servers WHERE agent_id = ANY($1::int[])", [userIds]);
    },

    listMcpServers: (agentId) => listMcpServers(client, agentId),

    async insertMcpServer(agentId, { name, url, authorization }, at) {
      const { rows } = await client.query<McpServer>(
        `INSERT INTO agent_mcp_servers (agent_id, name, url, "authorization", created_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${MCP_SERVER}`,
        [agentId, name, url, authorization, at],
      );
      return rows[0]!;
    },

    async lockLoginOwner(provider, providerUserId) {
      // On first sign-in there is no logins row to lock. Read the owner after any earlier writer commits.
      await client.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [LOGIN_LOCK, `${provider}:${providerUserId}`]);
      const { rows } = await client.query<{ user_id: number }>(
        "SELECT user_id FROM logins WHERE provider = $1 AND provider_user_id = $2",
        [provider, providerUserId],
      );
      return rows[0]?.user_id ?? null;
    },

    async loginProviders(userId) {
      const { rows } = await client.query<{ provider: Provider }>("SELECT provider FROM logins WHERE user_id = $1 ORDER BY provider", [
        userId,
      ]);
      return rows.map((row) => row.provider);
    },

    async insertLogin(provider, providerUserId, userId, at) {
      await client.query("INSERT INTO logins (provider, provider_user_id, user_id, created_at) VALUES ($1, $2, $3, $4)", [
        provider,
        providerUserId,
        userId,
        at,
      ]);
    },
  };
}

/**
 * `managedAgent` says the edition has the ACE agent of each workspace (domain/agent.ts). With it, a
 * human with no chosen agent gets ACE, made on first use. Without it, ACE is never made.
 */
export function postgresIdentityStore(pool: Pool, seedSignupDemo?: SignupDemoSeed, managedAgent = false): IdentityStore {
  return {
    async managedAgent(workspaceId) {
      if (!managedAgent) return null;
      const { rows } = await pool.query<{ id: number }>("SELECT workspace_ace($1) AS id", [workspaceId]);
      return rows[0]!.id;
    },
    async defaultAgent(workspaceId, humanId) {
      const { rows } = await pool.query<{ managedAgentId: number | null; defaultAgentId: number | null }>(
        managedAgent
          ? `SELECT workspace_ace($1) AS "managedAgentId", coalesce(chosen_card_agent($1,$2), workspace_ace($1)) AS "defaultAgentId"`
          : `SELECT NULL::integer AS "managedAgentId", chosen_card_agent($1,$2) AS "defaultAgentId"`,
        [workspaceId, humanId]);
      return rows[0]!;
    },
    saveDefaultAgent: (workspaceId, humanId, agentId) => saveDefaultAgent(pool, managedAgent, workspaceId, humanId, agentId),
    async findToken(tokenHash) {
      const { rows } = await pool.query<Caller & { tokenId: number; computer: boolean }>(
        `SELECT t.id AS "tokenId", t.computer_name IS NOT NULL AS computer,
                u.id AS "userId", u.name, u.kind, t.workspace_id AS "workspaceId", m.role, t.run_id AS "runId",
                t.computer_name AS "computerName",
                CASE WHEN t.computer_name IS NOT NULL THEN t.id END AS "computerId"
         FROM tokens t
         JOIN users u ON u.id = t.user_id
         JOIN workspace_members m ON m.user_id = t.user_id AND m.workspace_id = t.workspace_id
         JOIN users owner ON owner.id = coalesce(u.owner_id,u.id)
         LEFT JOIN runs r ON r.id=t.run_id
         WHERE t.token_hash = $1 AND NOT owner.suspended
           AND ((r.managed_by IS NULL AND u.managed_workspace_id IS NULL) OR EXISTS (
             SELECT FROM managed_run_authority a WHERE a.run_id=r.id AND a.workspace_id=t.workspace_id
               AND a.token_hash IS NOT NULL AND ((t.computer_name IS NULL AND t.user_id=a.agent_id AND r.state='running')
                 OR (t.computer_name=$2 AND t.user_id=a.human_id))))`,
        [tokenHash, SANDBOX_COMPUTER],
      );
      if (!rows[0]) return null;
      const { tokenId, computer, ...caller } = rows[0];
      return { id: tokenId, computer, caller };
    },

    async markSeen(tokenId, at) {
      await pool.query("UPDATE tokens SET last_seen_at = $2 WHERE id = $1", [tokenId, at]);
    },

    async findEngineCheck(computerId) {
      const { rows } = await pool.query<EngineRow>("SELECT claude, codex, checked_at FROM computer_engines WHERE computer_id = $1", [computerId]);
      return rows[0] ? toCheck(rows[0]) : null;
    },

    async saveEngineCheck(computerId, { statuses, checkedAt }) {
      // Only a computer token: never the token of a run or of a cloud sandbox.
      await pool.query(
        `INSERT INTO computer_engines (computer_id, claude, codex, checked_at)
         SELECT id, $2, $3, $4 FROM tokens WHERE id = $1 AND ${A_COMPUTER}
         ON CONFLICT (computer_id) DO UPDATE SET claude = EXCLUDED.claude, codex = EXCLUDED.codex, checked_at = EXCLUDED.checked_at`,
        [computerId, statuses.claude, statuses.codex, checkedAt],
      );
    },

    async deleteEngineCheck(computerId) {
      await pool.query("DELETE FROM computer_engines WHERE computer_id = $1", [computerId]);
    },

    async insertComputer(userId, workspaceId, tokenHash, name, at) {
      const { rows } = await pool.query<Omit<Computer, "engines">>(
        `INSERT INTO tokens (user_id, workspace_id, token_hash, computer_name, created_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${COMPUTER}`,
        [userId, workspaceId, tokenHash, name, at],
      );
      return { ...rows[0]!, engines: null };
    },

    async listComputers(userId, workspaceId) {
      const { rows } = await pool.query<Omit<Computer, "engines"> & { claude: EngineStatus | null } & Omit<EngineRow, "claude">>(
        `SELECT ${COMPUTER}, e.claude, e.codex, e.checked_at FROM tokens
         LEFT JOIN computer_engines e ON e.computer_id = tokens.id
         WHERE user_id = $1 AND workspace_id = $2 AND ${A_COMPUTER} ORDER BY id`,
        [userId, workspaceId],
      );
      return rows.map(({ claude, codex, checked_at, ...computer }) => ({
        ...computer,
        engines: claude === null ? null : toCheck({ claude, codex, checked_at }),
      }));
    },

    async deleteComputer(id, userId, workspaceId) {
      const { rowCount } = await pool.query(
        `DELETE FROM tokens WHERE id = $1 AND user_id = $2 AND workspace_id = $3 AND ${A_COMPUTER}`,
        [id, userId, workspaceId],
      );
      return rowCount === 1;
    },

    findUserByEmail: (email) => findUserByEmail(pool, email),

    async insertRunToken(userId, workspaceId, tokenHash, runId, computerName) {
      // Lock in the responder's order: first the human, then the live run. A late launch
      // cannot issue a fresh credential for a stopped run, including after access is restored.
      const made = await pool.query(
        `WITH owner AS MATERIALIZED (SELECT staff_active_human(coalesce((SELECT managed_by FROM runs WHERE id=$4),$1)) AS allowed)
         INSERT INTO tokens (user_id, workspace_id, token_hash, run_id, computer_name)
         SELECT $1,$2,$3,r.id,$5 FROM owner CROSS JOIN LATERAL (
           SELECT id FROM runs WHERE owner.allowed AND id=$4 AND state IN ('queued','running') FOR SHARE
         ) r`,
        [userId, workspaceId, tokenHash, runId, computerName],
      );
      if (!made.rowCount) throw new Error("Run is unavailable.");
    },

    async deleteRunTokens(runIds) {
      await pool.query("DELETE FROM tokens WHERE run_id = ANY($1::int[])", [runIds]);
    },

    async listOwnedAgents(ownerId, workspaceId) {
      const { rows } = await pool.query<Member>(
        `SELECT u.id, u.name, u.kind, u.owner_id AS "ownerId", u.start FROM users u
         JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = $2
         WHERE u.owner_id = $1 AND u.kind = 'agent' ORDER BY u.id`,
        [ownerId, workspaceId],
      );
      return rows;
    },

    async listAgents(ownerId, workspaceId) {
      const { rows } = await pool.query<Agent>(
        `SELECT u.id, u.name, u.start, u.engine,
                (SELECT count(*)::int FROM tokens t
                 WHERE t.user_id = u.id AND t.workspace_id = $2 AND ${OWN_TOKEN}) AS tokens
         FROM users u
         JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = $2
         WHERE u.owner_id = $1 AND u.kind = 'agent' ORDER BY u.id`,
        [ownerId, workspaceId],
      );
      return rows;
    },

    async setStart(agentId, start) {
      await pool.query("UPDATE users SET start = $2 WHERE id = $1 AND kind = 'agent'", [agentId, start]);
    },

    setEngine: (agentId, engine) => setEngine(pool, agentId, engine),

    listMcpServers: (agentId) => listMcpServers(pool, agentId),

    async findRunMcpServers(agentId) {
      const { rows } = await pool.query<RunMcpServer>(
        `SELECT name, url, "authorization" FROM agent_mcp_servers WHERE agent_id = $1 ORDER BY id`,
        [agentId],
      );
      return rows;
    },

    async deleteMcpServer(id, agentId) {
      const { rowCount } = await pool.query("DELETE FROM agent_mcp_servers WHERE id = $1 AND agent_id = $2", [id, agentId]);
      return rowCount === 1;
    },

    async insertAgentToken(agentId, workspaceId, tokenHash, at) {
      const { rows } = await pool.query<AgentToken>(
        `INSERT INTO tokens (user_id, workspace_id, token_hash, created_at)
         VALUES ($1, $2, $3, $4) RETURNING id, created_at AS "createdAt"`,
        [agentId, workspaceId, tokenHash, at],
      );
      return rows[0]!;
    },

    async listAgentTokens(agentId, workspaceId) {
      const { rows } = await pool.query<AgentToken>(
        `SELECT id, created_at AS "createdAt" FROM tokens
         WHERE user_id = $1 AND workspace_id = $2 AND ${OWN_TOKEN} ORDER BY id`,
        [agentId, workspaceId],
      );
      return rows;
    },

    async deleteAgentToken(id, agentId, workspaceId) {
      const { rowCount } = await pool.query(
        `DELETE FROM tokens WHERE id = $1 AND user_id = $2 AND workspace_id = $3 AND ${OWN_TOKEN}`,
        [id, agentId, workspaceId],
      );
      return rowCount === 1;
    },

    async findSession(secretHash) {
      const { rows } = await pool.query<UserRow & { expires_at: Date }>(
        `SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.secret_hash = $1 AND NOT u.suspended`,
        [secretHash],
      );
      return rows[0] ? { user: toUser(rows[0]), expiresAt: rows[0].expires_at } : null;
    },

    async deleteSession(secretHash) {
      await pool.query("DELETE FROM sessions WHERE secret_hash = $1", [secretHash]);
    },

    async findRole(userId, workspaceId) {
      const { rows } = await pool.query<{ role: Role }>(
        "SELECT role FROM workspace_members WHERE user_id = $1 AND workspace_id = $2",
        [userId, workspaceId],
      );
      return rows[0]?.role ?? null;
    },

    async listWorkspaces(userId) {
      const { rows } = await pool.query<Membership>(
        `SELECT w.id, w.name, w.slug, m.role FROM workspace_members m
         JOIN workspaces w ON w.id = m.workspace_id
         WHERE m.user_id = $1 ORDER BY w.id`,
        [userId],
      );
      return rows;
    },
    async findSignupDemo(userId) {
      if (!seedSignupDemo) return null;
      const { rows } = await pool.query<SignupDemoLink>(
        `SELECT p.workspace_id AS "workspaceId", p.id AS "projectId" FROM signup_demos d
         JOIN projects p ON p.id = d.project_id
         JOIN workspace_members m ON m.workspace_id = p.workspace_id AND m.user_id = d.user_id
         WHERE d.user_id = $1`,
        [userId],
      );
      return rows[0] ?? null;
    },

    listMembers: (workspaceId) => listMembers(pool, workspaceId),

    async listPeople(workspaceId) {
      return (await pool.query<Person>(PEOPLE, [workspaceId])).rows;
    },

    async atomic(work) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await work(writesOn(client, seedSignupDemo, managedAgent));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
