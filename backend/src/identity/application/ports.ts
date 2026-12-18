import type { Agent, AgentToken, DefaultAgent } from "../domain/agent.js";
import type { Caller } from "../domain/caller.js";
import type { Computer } from "../domain/computer.js";
import type { EmailLink } from "../domain/email-link.js";
import type { Engine, EngineCheck } from "../domain/engine.js";
import type { GitHubPerson } from "../domain/github.js";
import type { McpServer, RunMcpServer } from "../domain/mcp-server.js";
import type { Person } from "../domain/people.js";
import type { Provider } from "../domain/sign-in.js";
import type { Member, NewUser, Role, Start, User } from "../domain/user.js";

/** One workspace a user belongs to. */
export type Membership = { id: number; name: string; slug: string; role: Role };
export type SignupDemoLink = { workspaceId: number; projectId: number };

/**
 * The writes of one use case. They are saved together or not at all. Locks are taken in one
 * order: a provider account, then an email, then a user.
 */
export interface IdentityWrites {
  /** Makes every other change for this email (in its kept form) wait until this one is saved. */
  lockEmail(email: string): Promise<void>;
  /** The user, locked until this change is saved. Null when there is none. */
  lockUser(userId: number): Promise<User | null>;
  /** `email` is in its kept form. */
  findUserByEmail(email: string): Promise<User | null>;
  renameUser(userId: number, name: string): Promise<void>;
  setPassword(userId: number, passwordHash: string): Promise<void>;
  /** The link of a user, used or not. Null when they have none. */
  findLink(userId: number): Promise<EmailLink | null>;
  /** The user whose link has this secret hash. Null when no link has it. */
  findLinkOwner(secretHash: string): Promise<number | null>;
  /** Saves the link of a user, in the place of the one they had. */
  saveLink(userId: number, link: EmailLink): Promise<void>;
  markLinkUsed(userId: number, at: Date): Promise<void>;
  /** Deletes the link of a user; with `onlyHash`, only when it is still that link. */
  deleteLink(userId: number, onlyHash?: string): Promise<void>;
  insertSession(secretHash: string, userId: number, expiresAt: Date): Promise<void>;
  hasSession(userId: number, secretHash: string): Promise<boolean>;
  /** Deletes every session of a user but the one given (none with null). */
  deleteSessions(userId: number, keepSecretHash: string | null): Promise<void>;
  /** How many workspaces the user is a member of. */
  countWorkspaces(userId: number): Promise<number>;
  /** Records a newly confirmed human who has yet to enter. The caller holds the user lock. */
  registerSignupDemo(userId: number): Promise<void>;
  signupDemoPending(userId: number): Promise<boolean>;
  /** Copies the current demo and finishes the pending receipt in this transaction. */
  completeSignupDemo(userId: number, workspaceId: number): Promise<void>;
  /** Returns the new workspace id. */
  insertWorkspace(name: string): Promise<number>;
  insertUser(user: NewUser): Promise<User>;
  addMember(workspaceId: number, userId: number, role: Role): Promise<void>;
  /** The human members of one workspace, ordered by id. They can not change until the writes are saved. */
  listPeople(workspaceId: number): Promise<Person[]>;
  listMembers(workspaceId: number): Promise<Member[]>;
  /** Ends the membership of these users in the workspace and deletes their scoped tokens and agent MCP servers. */
  removeMembers(workspaceId: number, userIds: number[]): Promise<void>;
  /** The MCP servers of an agent, ordered by id. */
  listMcpServers(agentId: number): Promise<McpServer[]>;
  /** Saves an MCP server of an agent. `authorization` is sealed, or null when the server has no token. */
  insertMcpServer(agentId: number, server: RunMcpServer, at: Date): Promise<McpServer>;
  /** Locks this provider identity, even on first sign-in, and reads its current owner. */
  lockLoginOwner(provider: Provider, providerUserId: string): Promise<number | null>;
  /** The providers a human signs in with: none, one or both. */
  loginProviders(userId: number): Promise<Provider[]>;
  insertLogin(provider: Provider, providerUserId: string, userId: number, at: Date): Promise<void>;
  /** The same as `IdentityStore.saveDefaultAgent`, in this transaction. */
  saveDefaultAgent(workspaceId: number, humanId: number, agentId: number): Promise<number | null>;
  /** The same as `IdentityStore.setEngine`, in this transaction. */
  setEngine(agentId: number, engine: Engine): Promise<void>;
}

export interface IdentityStore {
  /**
   * The stable ACE member, created once for each workspace on first use. Null in an edition with
   * no managed agent: then nothing is created.
   */
  managedAgent(workspaceId: number): Promise<number | null>;
  /** The agent new cards of this human start with, and the workspace's ACE. Never creates ACE in an edition with no managed agent. */
  defaultAgent(workspaceId: number, humanId: number): Promise<DefaultAgent>;
  /**
   * Saves the agent this human chose for new cards: an agent of their own in the workspace, or,
   * with a managed agent, the workspace's ACE. Returns the agent saved, or null when it may not
   * be chosen. Never creates ACE.
   */
  saveDefaultAgent(workspaceId: number, humanId: number, agentId: number): Promise<number | null>;
  /**
   * The token, with its user in its workspace. `computer` says it was made for a daemon. Null when
   * the hash is unknown or the user is not a member.
   */
  findToken(tokenHash: string): Promise<{ id: number; computer: boolean; caller: Caller } | null>;
  /** Notes when a computer token signed in. */
  markSeen(tokenId: number, at: Date): Promise<void>;
  /** The engine check kept for a computer token. Null when none is kept. */
  findEngineCheck(computerId: number): Promise<EngineCheck | null>;
  /** Keeps this check for a computer token, in the place of the one before. */
  saveEngineCheck(computerId: number, check: EngineCheck): Promise<void>;
  /** Drops the check kept for a computer token, if any. */
  deleteEngineCheck(computerId: number): Promise<void>;
  /** Saves a computer token: one made for a daemon, with the name its human gave it. */
  insertComputer(userId: number, workspaceId: number, tokenHash: string, name: string, at: Date): Promise<Computer>;
  /** The computers of one human in one workspace, with their kept engine checks, ordered by id. Never the token of a cloud sandbox. */
  listComputers(userId: number, workspaceId: number): Promise<Computer[]>;
  /** Deletes the computer and its token. False when this human has no such computer in the workspace. */
  deleteComputer(id: number, userId: number, workspaceId: number): Promise<boolean>;
  /** `email` is in its kept form. */
  findUserByEmail(email: string): Promise<User | null>;
  /**
   * Saves a token made for one run. With no computer name it is the token the agent uses during
   * the run. With one it is the token of the run's cloud sandbox, for the owner of the agent.
   */
  insertRunToken(
    userId: number,
    workspaceId: number,
    tokenHash: string,
    runId: number,
    computerName: string | null,
  ): Promise<void>;
  /** Deletes the tokens made for these runs. */
  deleteRunTokens(runIds: number[]): Promise<void>;
  /** The agents this human owns that are members of the workspace, ordered by id. */
  listOwnedAgents(ownerId: number, workspaceId: number): Promise<Member[]>;
  /** The same agents as their owner sees them, with the number of tokens of each. */
  listAgents(ownerId: number, workspaceId: number): Promise<Agent[]>;
  setStart(agentId: number, start: Start): Promise<void>;
  setEngine(agentId: number, engine: Engine): Promise<void>;
  /** The MCP servers of an agent, ordered by id. */
  listMcpServers(agentId: number): Promise<McpServer[]>;
  /** The MCP servers of an agent as its runs need them, ordered by id, with `authorization` still sealed. */
  findRunMcpServers(agentId: number): Promise<RunMcpServer[]>;
  /** False when this agent has no such server. */
  deleteMcpServer(id: number, agentId: number): Promise<boolean>;
  /** Saves a token of an agent's own. */
  insertAgentToken(agentId: number, workspaceId: number, tokenHash: string, at: Date): Promise<AgentToken>;
  /** The tokens of an agent's own in one workspace, ordered by id. Never a run token. */
  listAgentTokens(agentId: number, workspaceId: number): Promise<AgentToken[]>;
  /** False when this agent has no such token of its own in the workspace. */
  deleteAgentToken(id: number, agentId: number, workspaceId: number): Promise<boolean>;
  /** The session's user and expiry, expired or not. Null when the hash is unknown. */
  findSession(secretHash: string): Promise<{ user: User; expiresAt: Date } | null>;
  deleteSession(secretHash: string): Promise<void>;
  /** Null when the user is not a member of the workspace, or the workspace does not exist. */
  findRole(userId: number, workspaceId: number): Promise<Role | null>;
  /** The workspaces of one user, ordered by id. */
  listWorkspaces(userId: number): Promise<Membership[]>;
  findSignupDemo(userId: number): Promise<SignupDemoLink | null>;
  /** The users of one workspace, humans and agents, ordered by id. Empty when it does not exist. */
  listMembers(workspaceId: number): Promise<Member[]>;
  /** The human members of one workspace, ordered by id. */
  listPeople(workspaceId: number): Promise<Person[]>;
  atomic<T>(work: (writes: IdentityWrites) => Promise<T>): Promise<T>;
}

export interface Secrets {
  /** A new random secret: a token, a session secret or a first password. */
  newSecret(): string;
  /** For random secrets only. The same secret always gives the same hash. */
  hash(secret: string): string;
  /** Slow and salted, for passwords. The same password gives a new hash each time. */
  hashPassword(password: string): Promise<string>;
  passwordMatches(password: string, passwordHash: string): Promise<boolean>;
}

/** Sends the emails of identity. */
export interface Mailer {
  /** Sends the link to choose a password, with this secret, to this email. Throws when it could not be sent. */
  sendPasswordLink(to: string, secret: string): Promise<void>;
}

/** Google's side of a sign-in with Google's button. */
export interface GoogleIdTokens {
  /**
   * The claims of an ID token whose signature is Google's. Null when it is not a token Google
   * signed: a bad form, another algorithm, an unknown key or a bad signature. Throws
   * `GoogleUnreachable` (domain/google.ts) when Google's keys could not be read.
   */
  claims(idToken: string): Promise<Record<string, unknown> | null>;
}

/** GitHub's side of a sign-in, served by the GitHub App of step 22 (src/github). Plain data only. */
export interface GitHubSignIn {
  /** The address of GitHub's sign-in page of the App, with this state. */
  authorizeUrl(state: string): string;
  /**
   * Who the person is, from the code GitHub gave back. The user token lives only in this call.
   * `refused`: GitHub does not take the code (used, expired or wrong). `unreachable`: GitHub gave
   * no answer ACE can use.
   */
  person(code: string): Promise<GitHubPerson | "refused" | "unreachable">;
  /** The humans who linked this GitHub account for cloud runs (step 22). */
  linkedHumans(githubUserId: number): Promise<number[]>;
}

/** Keeps a secret that must be read again later, such as an MCP server authorization. Only this server can open what it seals. */
export interface Vault {
  /** The same text gives a new sealed value each time. */
  seal(text: string): string;
  open(sealed: string): string;
}
