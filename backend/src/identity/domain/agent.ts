import type { Engine } from "./engine.js";
import { NotAllowed } from "./people.js";
import { type Kind, type Member, type Start } from "./user.js";

// The agents of a human. Each developer makes and manages their own.

/** `engine`: what a computer starts the agent with. It matters only for an agent started by a computer. */
export type Agent = { id: number; name: string; start: Start; engine: Engine; tokens: number };

/**
 * The default agent of a human in a workspace. `managedAgentId` is the workspace's ACE agent: null
 * in an edition with no managed agent. `defaultAgentId` is null when there is no agent for new cards.
 */
export type DefaultAgent = { managedAgentId: number | null; defaultAgentId: number | null };
export const DEFAULT_AGENT_UNAVAILABLE = "Choose ACE or one of your agents in this workspace.";

/** A token of an agent, as its owner sees it. Never the token itself. */
export type AgentToken = { id: number; createdAt: Date };

/** No agent with this id in the workspace. */
export class NoSuchAgent extends Error {}

export const ONLY_ITS_OWNER = "Only the human who owns an agent can change it, remove it or make its tokens.";

/**
 * Who may manage an agent: the human who owns it, and nobody else. The role in the workspace
 * gives nothing here: an owner of the workspace can remove the person, not manage their agents.
 * `members` is the workspace as it is now. Returns the agent.
 */
export function ownAgent(actor: { userId: number; kind: Kind }, agentId: number, members: Member[]): Member {
  const agent = members.find((member) => member.id === agentId && member.kind === "agent");
  if (!agent) throw new NoSuchAgent("No such agent in this workspace.");
  if (actor.kind !== "human" || agent.ownerId !== actor.userId) throw new NotAllowed(ONLY_ITS_OWNER);
  return agent;
}
