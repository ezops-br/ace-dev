import type { IdentityStore, IdentityWrites, Secrets, SignupDemoLink } from "../application/ports.js";
import type { AgentToken } from "../domain/agent.js";
import type { Computer } from "../domain/computer.js";
import type { EmailLink } from "../domain/email-link.js";
import { DEFAULT_ENGINE, type Engine } from "../domain/engine.js";
import type { McpServer } from "../domain/mcp-server.js";
import type { Provider } from "../domain/sign-in.js";
import { type Role, type User, emailKey } from "../domain/user.js";

// For the tests of the use cases: identity kept in memory, and secrets a test can read. A
// transaction here runs alone and is never undone, so it proves no lock and no rollback: the
// Postgres store is checked against a real database for those.

/**
 * Identity in memory. `atomic` runs the work at once and keeps what it did. `managedAgent` is the
 * same edition setting as in the Postgres store.
 */
export function memoryIdentityStore(managedAgent = false) {
  const workspaces: string[] = [];
  const users: User[] = [];
  const managed = new Map<number, number>();
  /** The engine of each agent that has one other than the default, as the column's default gives. */
  const engines = new Map<number, Engine>();
  const preferences = new Map<string, number>();
  const members: { workspaceId: number; userId: number; role: Role }[] = [];
  const tokens: {
    id?: number;
    userId: number;
    workspaceId: number;
    tokenHash: string;
    runId?: number;
    computer?: Computer;
    own?: AgentToken;
  }[] = [];
  const sessions: { secretHash: string; userId: number; expiresAt: Date }[] = [];
  /** The link of each user that has one. */
  const links = new Map<number, EmailLink>();
  /** The Google and GitHub accounts humans sign in with. */
  const logins: { provider: Provider; providerUserId: string; userId: number; createdAt: Date }[] = [];
  const signupDemos = new Map<number, SignupDemoLink | null>();

  /** The MCP servers of the agents, with the sealed Authorization value. */
  const mcpServers: { id: number; agentId: number; name: string; url: string; authorization: string | null; createdAt: Date }[] = [];
  let mcpServerIds = 0;
  let computerIds = 0;
  let ownIds = 0;

  // As the Postgres store: `email` is in its kept form; a saved email may have its old spelling.
  const findUserByEmail = async (email: string) => users.find((u) => u.email !== null && emailKey(u.email) === email) ?? null;
  const roleOf = (userId: number, workspaceId: number) =>
    members.find((m) => m.userId === userId && m.workspaceId === workspaceId)?.role ?? null;

  const listMembers = async (workspaceId: number) =>
    members
      .filter((m) => m.workspaceId === workspaceId)
      .map((m) => users.find((u) => u.id === m.userId)!)
      .map(({ id, name, kind, ownerId, start }) => ({ id, name, kind, ownerId, start, ...(managed.get(workspaceId) === id && { managed: true }) }));
  const listPeople = async (workspaceId: number) =>
    members
      .filter((m) => m.workspaceId === workspaceId)
      .map((m) => ({ user: users.find((u) => u.id === m.userId)!, role: m.role }))
      .filter(({ user }) => user.kind === "human")
      .map(({ user, role }) => ({ id: user.id, name: user.name, email: user.email!, role }));
  /** Removes the rows that match, in place: the tests hold the arrays. */
  const drop = <T>(rows: T[], gone: (row: T) => boolean) => {
    for (const row of rows.filter(gone)) rows.splice(rows.indexOf(row), 1);
  };

  const user = (userId: number) => users.find((u) => u.id === userId) ?? null;
  const listMcpServers = async (agentId: number): Promise<McpServer[]> =>
    mcpServers
      .filter((server) => server.agentId === agentId)
      .map(({ id, name, url, authorization, createdAt }) => ({ id, name, url, token: authorization !== null, createdAt }));

  // As the Postgres store: one write for the route and the seed. It never makes ACE.
  async function saveDefaultAgent(workspaceId: number, humanId: number, agentId: number) {
    const agent = user(agentId);
    const ownOrManaged = agent?.ownerId === humanId || (managedAgent && managed.get(workspaceId) === agentId);
    if (!roleOf(agentId, workspaceId) || agent?.kind !== "agent" || !ownOrManaged) return null;
    preferences.set(workspaceId + "/" + humanId, agentId);
    return agentId;
  }

  async function setEngine(agentId: number, engine: Engine) {
    if (user(agentId)?.kind === "agent") engines.set(agentId, engine);
  }
  /** A computer of a human: not the token of a cloud sandbox. */
  const computerOf = (id: number) => tokens.find((t) => t.computer?.id === id && !t.runId)?.computer;

  const writes: IdentityWrites = {
    saveDefaultAgent,
    setEngine,
    // One change at a time already: there is nothing to wait for.
    async lockEmail() {},
    async lockUser(userId) {
      return user(userId);
    },
    findUserByEmail,
    async renameUser(userId, name) {
      user(userId)!.name = name;
    },
    async setPassword(userId, passwordHash) {
      user(userId)!.passwordHash = passwordHash;
    },
    async findLink(userId) {
      return links.get(userId) ?? null;
    },
    async findLinkOwner(secretHash) {
      return [...links].find(([, link]) => link.secretHash === secretHash)?.[0] ?? null;
    },
    async saveLink(userId, link) {
      links.set(userId, { ...link });
    },
    async markLinkUsed(userId, at) {
      links.get(userId)!.usedAt = at;
    },
    async deleteLink(userId, onlyHash) {
      if (onlyHash === undefined || links.get(userId)?.secretHash === onlyHash) links.delete(userId);
    },
    async insertSession(secretHash, userId, expiresAt) {
      sessions.push({ secretHash, userId, expiresAt });
    },
    async hasSession(userId, secretHash) {
      return sessions.some((s) => s.userId === userId && s.secretHash === secretHash);
    },
    async deleteSessions(userId, keepSecretHash) {
      drop(sessions, (s) => s.userId === userId && s.secretHash !== keepSecretHash);
    },
    async countWorkspaces(userId) {
      return members.filter((m) => m.userId === userId).length;
    },
    async registerSignupDemo(userId) {
      if (!signupDemos.has(userId)) signupDemos.set(userId, null);
    },
    async signupDemoPending(userId) {
      return signupDemos.get(userId) === null;
    },
    async completeSignupDemo(userId, workspaceId) {
      signupDemos.set(userId, { workspaceId, projectId: workspaceId });
    },
    listPeople,
    listMembers,
    async removeMembers(workspaceId, userIds) {
      const gone = (row: { workspaceId: number; userId: number }) =>
        row.workspaceId === workspaceId && userIds.includes(row.userId);
      drop(tokens, gone);
      for (const m of members.filter(m => m.workspaceId === workspaceId)) {
        const key = workspaceId + "/" + m.userId;
        if (gone(m) || userIds.includes(preferences.get(key)!)) preferences.delete(key);
      }
      drop(members, gone);
      drop(mcpServers, (server) => userIds.includes(server.agentId));
    },
    listMcpServers,
    // As the key of the table: a name is used once in an agent.
    async insertMcpServer(agentId, { name, url, authorization }, createdAt) {
      if (mcpServers.some((server) => server.agentId === agentId && server.name === name)) {
        throw new Error("duplicate key value violates unique constraint");
      }
      const row = { id: ++mcpServerIds, agentId, name, url, authorization, createdAt };
      mcpServers.push(row);
      return { id: row.id, name, url, token: authorization !== null, createdAt };
    },
    async insertWorkspace(name) {
      return workspaces.push(name);
    },
    async insertUser(user) {
      const row = { id: users.length + 1, ...user };
      users.push(row);
      return row;
    },
    async addMember(workspaceId, userId, role) {
      members.push({ workspaceId, userId, role });
    },
    async lockLoginOwner(provider, providerUserId) {
      return logins.find((l) => l.provider === provider && l.providerUserId === providerUserId)?.userId ?? null;
    },
    async loginProviders(userId) {
      return logins.filter((l) => l.userId === userId).map((l) => l.provider);
    },
    // As the keys of the table: an account signs in one human, a human has one account of a provider.
    async insertLogin(provider, providerUserId, userId, createdAt) {
      if (logins.some((l) => (l.provider === provider && l.providerUserId === providerUserId) || (l.provider === provider && l.userId === userId))) {
        throw new Error("duplicate key value violates unique constraint");
      }
      logins.push({ provider, providerUserId, userId, createdAt });
    },
  };

  async function workspaceAce(workspaceId: number) {
    if (!managedAgent) return null;
    const existing = managed.get(workspaceId);
    if (existing !== undefined) return existing;
    const id = users.length + 1;
    users.push({ id, name: "ACE", kind: "agent", email: null, passwordHash: null, ownerId: null, start: "cloud" });
    members.push({ workspaceId, userId: id, role: "member" });
    managed.set(workspaceId, id);
    return id;
  }
  const store: IdentityStore = {
    managedAgent: workspaceAce,
    async defaultAgent(workspaceId, humanId) {
      const chosen = preferences.get(workspaceId + "/" + humanId) ?? null;
      const managedAgentId = await workspaceAce(workspaceId);
      return { managedAgentId, defaultAgentId: chosen ?? managedAgentId };
    },
    saveDefaultAgent,
    async findToken(tokenHash) {
      const token = tokens.find((t) => t.tokenHash === tokenHash);
      const user = users.find((u) => u.id === token?.userId);
      const role = token && roleOf(token.userId, token.workspaceId);
      if (!token || !user || !role) return null;
      const caller = { userId: user.id, name: user.name, kind: user.kind, workspaceId: token.workspaceId, role, runId: token.runId ?? null, computerName: token.computer?.name ?? null, computerId: token.computer?.id ?? null };
      return { id: tokens.indexOf(token), computer: token.computer !== undefined, caller };
    },
    async markSeen(tokenId, at) {
      tokens[tokenId]!.computer!.lastSeenAt = at;
    },
    async findEngineCheck(computerId) {
      return computerOf(computerId)?.engines ?? null;
    },
    async saveEngineCheck(computerId, check) {
      const computer = computerOf(computerId);
      if (computer) computer.engines = check;
    },
    async deleteEngineCheck(computerId) {
      const computer = computerOf(computerId);
      if (computer) computer.engines = null;
    },
    async insertComputer(userId, workspaceId, tokenHash, name, at) {
      const computer = { id: ++computerIds, name, createdAt: at, lastSeenAt: null, engines: null };
      tokens.push({ userId, workspaceId, tokenHash, computer });
      return { ...computer };
    },
    async listComputers(userId, workspaceId) {
      return tokens
        .filter((t) => t.computer && !t.runId && t.userId === userId && t.workspaceId === workspaceId)
        .map((t) => ({ ...t.computer! }));
    },
    async deleteComputer(id, userId, workspaceId) {
      const at = tokens.findIndex(
        (t) => t.computer?.id === id && !t.runId && t.userId === userId && t.workspaceId === workspaceId,
      );
      if (at >= 0) tokens.splice(at, 1);
      return at >= 0;
    },
    findUserByEmail,
    async insertRunToken(userId, workspaceId, tokenHash, runId, computerName) {
      if (computerName === null) tokens.push({ userId, workspaceId, tokenHash, runId });
      else {
        const computer = { id: ++computerIds, name: computerName, createdAt: new Date(0), lastSeenAt: null, engines: null };
        tokens.push({ userId, workspaceId, tokenHash, runId, computer });
      }
    },
    async deleteRunTokens(runIds) {
      for (const token of tokens.filter((t) => t.runId != null && runIds.includes(t.runId))) {
        tokens.splice(tokens.indexOf(token), 1);
      }
    },
    async listOwnedAgents(ownerId, workspaceId) {
      return users
        .filter((u) => u.kind === "agent" && u.ownerId === ownerId && roleOf(u.id, workspaceId))
        .map(({ id, name, kind, ownerId, start }) => ({ id, name, kind, ownerId, start }));
    },
    async listAgents(ownerId, workspaceId) {
      return users
        .filter((u) => u.kind === "agent" && u.ownerId === ownerId && roleOf(u.id, workspaceId))
        .map(({ id, name, start }) => ({
          id,
          name,
          start: start!,
          engine: engines.get(id) ?? DEFAULT_ENGINE,
          tokens: tokens.filter((t) => t.userId === id && t.workspaceId === workspaceId && !t.runId && !t.computer).length,
        }));
    },

    async setStart(agentId, start) {
      users.find((u) => u.id === agentId)!.start = start;
    },
    setEngine,
    listMcpServers,
    async findRunMcpServers(agentId) {
      return mcpServers.filter((server) => server.agentId === agentId).map(({ name, url, authorization }) => ({ name, url, authorization }));
    },
    async deleteMcpServer(id, agentId) {
      const at = mcpServers.findIndex((server) => server.id === id && server.agentId === agentId);
      if (at >= 0) mcpServers.splice(at, 1);
      return at >= 0;
    },
    async insertAgentToken(userId, workspaceId, tokenHash, at) {
      const own = { id: ++ownIds, createdAt: at };
      tokens.push({ userId, workspaceId, tokenHash, own });
      return { ...own };
    },
    async listAgentTokens(agentId, workspaceId) {
      return tokens.filter((t) => t.own && t.userId === agentId && t.workspaceId === workspaceId).map((t) => ({ ...t.own! }));
    },
    async deleteAgentToken(id, agentId, workspaceId) {
      const at = tokens.findIndex((t) => t.own?.id === id && t.userId === agentId && t.workspaceId === workspaceId);
      if (at >= 0) tokens.splice(at, 1);
      return at >= 0;
    },
    async findSession(secretHash) {
      const session = sessions.find((s) => s.secretHash === secretHash);
      const user = users.find((u) => u.id === session?.userId);
      return session && user ? { user, expiresAt: session.expiresAt } : null;
    },
    async deleteSession(secretHash) {
      const at = sessions.findIndex((s) => s.secretHash === secretHash);
      if (at >= 0) sessions.splice(at, 1);
    },
    async findRole(userId, workspaceId) {
      return roleOf(userId, workspaceId);
    },
    async listWorkspaces(userId) {
      return members
        .filter((m) => m.userId === userId)
        .map((m) => {
          const name = workspaces[m.workspaceId - 1]!;
          return { id: m.workspaceId, name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), role: m.role };
        });
    },
    async findSignupDemo(userId) {
      const demo = signupDemos.get(userId);
      return demo && (await roleOf(userId, demo.workspaceId)) ? demo : null;
    },
    listMembers,
    listPeople,
    atomic: (work) => work(writes),
  };

  return { store, workspaces, users, members, tokens, sessions, mcpServers, links, logins };
}

/** Secrets a test can read: secret-1, secret-2, ...; a hash shows what it was made from. */
export function countingSecrets(): Secrets {
  let made = 0;
  return {
    newSecret: () => `secret-${++made}`,
    hash: (secret) => `hash(${secret})`,
    hashPassword: async (password) => `slow(${password})`,
    passwordMatches: async (password, passwordHash) => passwordHash === `slow(${password})`,
  };
}
