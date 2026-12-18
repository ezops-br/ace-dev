import type { Log } from "../../log/domain/line.js";
import { type Agent, type AgentToken, DEFAULT_AGENT_UNAVAILABLE, type DefaultAgent, ownAgent } from "../domain/agent.js";
import type { Caller } from "../domain/caller.js";
import { type Computer, type Door, computerName, isConnected, opens } from "../domain/computer.js";
import { DEFAULT_ENGINE, type Engine, type EngineCheck, type EngineReport, checkOf, isCurrentCheck, replacesCheck } from "../domain/engine.js";
import {
  type McpServer,
  NO_SERVER_KEY,
  type RunMcpServer,
  authorizationOf,
  checkMayAddServer,
  checkServerName,
  checkServerUrl,
} from "../domain/mcp-server.js";
import { isExpired, sessionExpiry } from "../domain/session.js";
import { WRONG_LOGIN, changeSaves, checkCurrentPassword, samePassword, signsIn } from "../domain/password.js";
import { type Person, NotAllowed, checkMayManagePeople, checkNotMember, checkRemoval, leaving } from "../domain/people.js";
import { addPersonChange } from "../domain/sign-up.js";
import { InvalidUser, type Member, type Start, type User, checkPassword, emailKey, newAgent, newHuman, pickWorkspace } from "../domain/user.js";
import type { IdentityStore, Membership, Secrets, SignupDemoLink, Vault } from "./ports.js";
import { firstEntry } from "./sign-up.js";

export type Identity = ReturnType<typeof identity>;

export type SeedInput = {
  workspace: string;
  human: { name: string; email: string };
  agent: string;
};

/**
 * A computer as its human sees it. Never the token. `engines.current`: the check still tells the
 * truth now (domain/engine.ts).
 */
export type ShownComputer = Omit<Computer, "engines"> & { connected: boolean; engines: (EngineCheck & { current: boolean }) | null };

/**
 * `vault` is null when the server has no key to encrypt with: MCP authorizations require it. `log` gets a line for each sign in, refused sign-in and sign out.
 */
export function identity(store: IdentityStore, secrets: Secrets, now: () => Date, vault: Vault | null, log: Log, hostedRuns = false) {
  const writableStarts: readonly Start[] = hostedRuns ? ["computer", "cloud", "hand"] : ["computer", "hand"];
  function checkWritableStart(start: Start) {
    if (!writableStarts.includes(start)) throw new InvalidUser("Choose a supported agent start: " + writableStarts.join(" or ") + ".");
  }
  async function sessionUser(sessionSecret: string): Promise<User | null> {
    const session = await store.findSession(secrets.hash(sessionSecret));
    return session && !isExpired(session.expiresAt, now()) ? session.user : null;
  }

  /** Saves a new computer token. Returns it, the only time it exists in clear text. */
  async function newComputer(userId: number, workspaceId: number, name: string) {
    const token = secrets.newSecret();
    const computer = await store.insertComputer(userId, workspaceId, secrets.hash(token), computerName(name), now());
    return { computer: shown(computer), token };
  }

  const shown = (computer: Computer): ShownComputer => {
    const connected = isConnected(computer.lastSeenAt, now());
    const { engines } = computer;
    return { ...computer, connected, engines: engines && { ...engines, current: isCurrentCheck(engines, connected, now()) } };
  };

  return {
    writableStarts,
    /**
     * The caller of a token at one door. Null for an unknown token and for a token that does not
     * open this door (domain/computer.ts). A computer that signs in is noted as seen now.
     */
    async authenticate(token: string, door: Door): Promise<Caller | null> {
      const found = await store.findToken(secrets.hash(token));
      if (!found || !opens(found, door)) return null;
      if (found.computer) await store.markSeen(found.id, now());
      return found.caller;
    },

    /**
     * Keeps what the daemon of a computer reported with its take, for its human to see. The time is
     * the server's, moved back by the report's age. A take with no report comes from an older
     * daemon: the check kept before is dropped, even a fresh one.
     */
    async reportEngines(computerId: number, report: EngineReport | null): Promise<void> {
      if (report === null) return store.deleteEngineCheck(computerId);
      const check = checkOf(report, now());
      if (replacesCheck(await store.findEngineCheck(computerId), check)) await store.saveEngineCheck(computerId, check);
    },

    /**
     * Starts a session and returns its secret, the only time it exists in clear text. Null for an
     * unknown email, a human with no password yet and a wrong password alike (domain/password.ts).
     * The password is checked before the lock; the session is saved only if it is still the one
     * saved, so a login can not outlive a reset that ended every session.
     */
    async login(email: string, password: string): Promise<string | null> {
      const user = await store.findUserByEmail(emailKey(email));
      const checked = user?.passwordHash ?? null;
      const matched = checked !== null && (await secrets.passwordMatches(password, checked));
      const refused = () => {
        log.info("Sign-in refused", { userId: user?.id, reason: WRONG_LOGIN });
        return null;
      };
      if (!signsIn(user, matched)) return refused();
      const sessionSecret = secrets.newSecret();
      const saved = await store.atomic(async (writes) => {
        const locked = await writes.lockUser(user!.id);
        if (!samePassword(checked!, locked)) return false;
        await firstEntry(writes, locked!);
        await writes.insertSession(secrets.hash(sessionSecret), user!.id, sessionExpiry(now()));
        return true;
      });
      if (!saved) return refused();
      log.info("Signed in", { userId: user!.id });
      return sessionSecret;
    },

    async logout(sessionSecret: string): Promise<void> {
      const hash = secrets.hash(sessionSecret);
      const session = await store.findSession(hash);
      await store.deleteSession(hash);
      log.info("Signed out", { userId: session?.user.id });
    },

    /** The signed in user and their workspaces. Null when the session is unknown or expired. */
    async me(sessionSecret: string): Promise<{ user: User; workspaces: Membership[]; signupDemo?: SignupDemoLink } | null> {
      const user = await sessionUser(sessionSecret);
      if (!user) return null;
      const [workspaces, signupDemo] = await Promise.all([store.listWorkspaces(user.id), store.findSignupDemo(user.id)]);
      return { user, workspaces, ...(signupDemo ? { signupDemo } : {}) };
    },

    /** The caller a session gives in one workspace: the same Caller a token gives. */
    async callerIn(
      sessionSecret: string,
      workspaceId: number,
    ): Promise<Caller | "signed_out" | "not_a_member"> {
      const user = await sessionUser(sessionSecret);
      if (!user) return "signed_out";
      const role = await store.findRole(user.id, workspaceId);
      if (!role) return "not_a_member";
      return { userId: user.id, name: user.name, kind: user.kind, workspaceId, role, runId: null, computerName: null, computerId: null };
    },

    async defaultAgent(caller: Caller) {
      if (caller.kind !== "human") throw new NotAllowed("Only a person can choose a default agent.");
      return store.defaultAgent(caller.workspaceId, caller.userId);
    },

    /** Saves the agent new cards of the caller start with. The answer is read after the write, which never makes ACE. */
    async saveDefaultAgent(caller: Caller, agentId: number): Promise<DefaultAgent> {
      if (caller.kind !== "human") throw new NotAllowed("Only a person can choose a default agent.");
      const saved = await store.saveDefaultAgent(caller.workspaceId, caller.userId, agentId);
      if (saved === null) throw new InvalidUser(DEFAULT_AGENT_UNAVAILABLE);
      return { managedAgentId: await store.managedAgent(caller.workspaceId), defaultAgentId: saved };
    },

    /** The members of a workspace. With a managed agent, ACE is made first if it is missing. */
    async workspaceRoster(workspaceId: number) {
      await store.managedAgent(workspaceId);
      return store.listMembers(workspaceId);
    },

    async members(workspaceId: number): Promise<Member[]> {
      return store.listMembers(workspaceId);
    },

    /** The human members of a workspace. */
    async people(workspaceId: number): Promise<Person[]> {
      return store.listPeople(workspaceId);
    },

    /**
     * Adds a human to the caller's workspace, as a member (domain/sign-up.ts). An email with no
     * user, or whose account is not confirmed, gets this name and first password: `created` is
     * true. A confirmed account becomes a member too, and its name and password stay as they are:
     * `created` is false.
     */
    async addPerson(
      caller: Caller,
      input: { name: string; email: string; password: string },
    ): Promise<{ person: Person; created: boolean }> {
      checkMayManagePeople(caller);
      const human = newHuman(input.name, input.email, await secrets.hashPassword(checkPassword(input.password)));
      const email = human.email!;
      return store.atomic(async (writes) => {
        const people = await writes.listPeople(caller.workspaceId);
        const role = people.find(person => person.id === caller.userId)?.role ?? "member";
        checkMayManagePeople({ kind: caller.kind, role });
        await writes.lockEmail(email);
        const found = await writes.findUserByEmail(email);
        const existing = found && (await writes.lockUser(found.id));
        const change = addPersonChange(existing, existing !== null && (await writes.loginProviders(existing.id)).length > 0);
        let user: User;
        if (change === "create") user = await writes.insertUser(human);
        else if (change === "replace") {
          user = { ...existing!, name: human.name, passwordHash: human.passwordHash };
          await writes.renameUser(user.id, user.name);
          await writes.setPassword(user.id, human.passwordHash!);
          // Its link would set another password: the owner's first password is the one now.
          await writes.deleteLink(user.id);
        } else {
          user = existing!;
          checkNotMember(user, people);
        }
        await writes.addMember(caller.workspaceId, user.id, "member");
        if (change !== "join") await writes.registerSignupDemo(user.id);
        return { person: { id: user.id, name: user.name, email: user.email!, role: "member" }, created: change !== "join" };
      });
    },

    /**
     * Removes a human from the caller's workspace (domain/people.ts). Returns the users who left:
     * the human and the agents they own there.
     */
    async removePerson(caller: Caller, personId: number): Promise<number[]> {
      checkMayManagePeople(caller);
      return store.atomic(async (writes) => {
        checkRemoval(caller.userId, personId, await writes.listPeople(caller.workspaceId));
        const gone = leaving(personId, await writes.listMembers(caller.workspaceId));
        await writes.removeMembers(caller.workspaceId, gone);
        return gone;
      });
    },

    /**
     * Changes the password of the signed in human. Every other session of that user ends. False
     * when the session is unknown or expired, or ended while the passwords were checked (a reset).
     * The decisions are in domain/password.ts.
     */
    async changePassword(sessionSecret: string, current: string, next: string): Promise<boolean> {
      const user = await sessionUser(sessionSecret);
      if (!user?.passwordHash) return false;
      const checked = user.passwordHash;
      checkCurrentPassword(await secrets.passwordMatches(current, checked));
      const nextHash = await secrets.hashPassword(checkPassword(next));
      const keep = secrets.hash(sessionSecret);
      return store.atomic(async (writes) => {
        const locked = await writes.lockUser(user.id);
        if (!changeSaves(checked, locked, await writes.hasSession(user.id, keep))) return false;
        await writes.setPassword(user.id, nextHash);
        await writes.deleteSessions(user.id, keep);
        return true;
      });
    },

    /** The agents a human owns in one workspace. */
    async ownedAgents(ownerId: number, workspaceId: number): Promise<Member[]> {
      return store.listOwnedAgents(ownerId, workspaceId);
    },

    /** The agents the caller owns in the caller's workspace. */
    async agents(caller: Caller): Promise<Agent[]> {
      return store.listAgents(caller.userId, caller.workspaceId);
    },

    /** Makes an agent of the caller, a member of the caller's workspace. It has no token yet. */
    async createAgent(caller: Caller, input: { name: string; start?: Start; engine?: Engine }): Promise<Agent> {
      if (input.start !== undefined) checkWritableStart(input.start);
      const agent = newAgent(input.name, { id: caller.userId, kind: caller.kind }, input.start);
      const engine = input.engine ?? DEFAULT_ENGINE;
      return store.atomic(async (writes) => {
        const user = await writes.insertUser(agent);
        if (engine !== DEFAULT_ENGINE) await writes.setEngine(user.id, engine);
        await writes.addMember(caller.workspaceId, user.id, "member");
        return { id: user.id, name: user.name, start: agent.start!, engine, tokens: 0 };
      });
    },

    /**
     * Changes how an agent of the caller starts and/or its engine (domain/agent.ts). What is not
     * given stays as it is. A new engine applies to the runs queued after it: a run keeps the engine
     * it was queued with.
     */
    async changeAgent(caller: Caller, agentId: number, change: { start?: Start; engine?: Engine }): Promise<void> {
      ownAgent(caller, agentId, await store.listMembers(caller.workspaceId));
      if (change.start !== undefined) checkWritableStart(change.start);
      if (change.start !== undefined) await store.setStart(agentId, change.start);
      if (change.engine !== undefined) await store.setEngine(agentId, change.engine);
    },

    /** The MCP servers of an agent of the caller. Never a token: only whether one is saved. */
    async mcpServers(caller: Caller, agentId: number): Promise<McpServer[]> {
      ownAgent(caller, agentId, await store.listMembers(caller.workspaceId));
      return store.listMcpServers(agentId);
    },

    /**
     * Adds an MCP server to an agent of the caller that ACE starts (domain/mcp-server.ts). Its token
     * is saved encrypted, as the value of the Authorization header. No answer ever holds it.
     */
    async addMcpServer(caller: Caller, agentId: number, input: { name: string; url: string; token?: string }): Promise<McpServer> {
      return store.atomic(async (writes) => {
        ownAgent(caller, agentId, await writes.listMembers(caller.workspaceId));
        // Two adds to one agent, and a change of how it starts, wait for each other.
        const agent = await writes.lockUser(agentId);
        checkMayAddServer(agent!.start);
        const name = checkServerName(input.name, (await writes.listMcpServers(agentId)).map((server) => server.name));
        const url = checkServerUrl(input.url);
        const authorization = authorizationOf(input.token);
        if (authorization !== null && vault === null) throw new InvalidUser(NO_SERVER_KEY);
        return writes.insertMcpServer(agentId, { name, url, authorization: authorization && vault!.seal(authorization) }, now());
      });
    },

    /** Deletes an MCP server of an agent of the caller. False when the agent has no such server. */
    async removeMcpServer(caller: Caller, agentId: number, serverId: number): Promise<boolean> {
      ownAgent(caller, agentId, await store.listMembers(caller.workspaceId));
      return store.deleteMcpServer(serverId, agentId);
    },

    /**
     * The MCP servers of an agent with the Authorization value in clear text, for the daemon that
     * runs it. Never for a route or a tool. A server whose token can not be opened (the server has
     * no key now) goes without it.
     */
    async runMcpServers(agentId: number): Promise<RunMcpServer[]> {
      return (await store.findRunMcpServers(agentId)).map((server) => ({
        ...server,
        authorization: server.authorization === null || vault === null ? null : vault.open(server.authorization),
      }));
    },

    /**
     * Removes an agent of the caller from the caller's workspace, as a removed person's agent
     * leaves it: its membership ends, and its tokens and MCP servers are deleted. Returns the users who left.
     */
    async removeAgent(caller: Caller, agentId: number): Promise<number[]> {
      return store.atomic(async (writes) => {
        const agent = ownAgent(caller, agentId, await writes.listMembers(caller.workspaceId));
        await writes.removeMembers(caller.workspaceId, [agent.id]);
        return [agent.id];
      });
    },

    /** The tokens of an agent of the caller. Run tokens are not among them. */
    async agentTokens(caller: Caller, agentId: number): Promise<AgentToken[]> {
      ownAgent(caller, agentId, await store.listMembers(caller.workspaceId));
      return store.listAgentTokens(agentId, caller.workspaceId);
    },

    /**
     * Makes a token for an agent of the caller. It opens the MCP tools, as the agent. Returns it,
     * the only time it exists in clear text.
     */
    async addAgentToken(caller: Caller, agentId: number): Promise<AgentToken & { token: string }> {
      ownAgent(caller, agentId, await store.listMembers(caller.workspaceId));
      const token = secrets.newSecret();
      const made = await store.insertAgentToken(agentId, caller.workspaceId, secrets.hash(token), now());
      return { ...made, token };
    },

    /** Deletes a token of an agent of the caller: it signs nobody in after this. False when the agent has no such token. */
    async removeAgentToken(caller: Caller, agentId: number, tokenId: number): Promise<boolean> {
      ownAgent(caller, agentId, await store.listMembers(caller.workspaceId));
      return store.deleteAgentToken(tokenId, agentId, caller.workspaceId);
    },

    /** The caller's own computers in the caller's workspace. */
    async computers(caller: Caller): Promise<ShownComputer[]> {
      return (await store.listComputers(caller.userId, caller.workspaceId)).map(shown);
    },

    /** Adds a computer of the caller. Returns its token, the only time it exists in clear text. */
    async addComputer(caller: Caller, name: string): Promise<{ computer: ShownComputer; token: string }> {
      return newComputer(caller.userId, caller.workspaceId, name);
    },

    /** Removes a computer of the caller: its token signs nobody in after this. False when it is not theirs. */
    async removeComputer(caller: Caller, id: number): Promise<boolean> {
      return store.deleteComputer(id, caller.userId, caller.workspaceId);
    },

    /**
     * Adds a computer for a human found by email, for a machine with no browser. A token works in
     * one workspace: with no workspace id, the human's only workspace is used. Null for an unknown
     * email. The human's workspaces when none can be picked.
     */
    async computerToken(
      email: string,
      name: string,
      workspaceId?: number,
    ): Promise<{ token: string } | { workspaces: Membership[] } | null> {
      const user = await store.findUserByEmail(emailKey(email));
      if (!user) return null;
      const workspaces = await store.listWorkspaces(user.id);
      const picked = pickWorkspace(workspaces, workspaceId);
      if (picked === null) return { workspaces };
      return { token: (await newComputer(user.id, picked, name)).token };
    },

    /** Makes the token a user (an agent) uses during one run. It lives until `endRunTokens`. */
    async runToken(runId: number, userId: number, workspaceId: number): Promise<string> {
      const token = secrets.newSecret();
      await store.insertRunToken(userId, workspaceId, secrets.hash(token), runId, null);
      return token;
    },

    /** Deletes the tokens of these runs. After this they sign nobody in. */
    async endRunTokens(runIds: number[]): Promise<void> {
      await store.deleteRunTokens(runIds);
    },

    /**
     * Creates one workspace, its human owner and one agent of that human, which new cards of the
     * owner start with. Returns the owner's password, the only time it exists in clear text. Null
     * when the human already exists. It makes no token: the agent's page makes them.
     */
    async seed(input: SeedInput): Promise<{ password: string } | null> {
      const password = checkPassword(secrets.newSecret());
      const human = newHuman(input.human.name, input.human.email, await secrets.hashPassword(password));
      return store.atomic(async (writes) => {
        // The same lock as sign up and Add a person, so a sign up for this email waits for the seed.
        await writes.lockEmail(human.email!);
        if (await writes.findUserByEmail(human.email!)) return null;
        const workspaceId = await writes.insertWorkspace(input.workspace);
        const owner = await writes.insertUser(human);
        await writes.addMember(workspaceId, owner.id, "owner");
        const agent = await writes.insertUser(newAgent(input.agent, owner));
        await writes.addMember(workspaceId, agent.id, "member");
        await writes.saveDefaultAgent(workspaceId, owner.id, agent.id);
        return { password };
      });
    },
  };
}
