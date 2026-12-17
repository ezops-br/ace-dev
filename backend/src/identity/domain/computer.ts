import type { EngineCheck } from "./engine.js";

// A computer: a token made for a daemon, with the name its human gave it.

export type Computer = {
  id: number;
  name: string;
  createdAt: Date;
  /** The last time its token signed in on a daemon route. Null when it never did. */
  lastSeenAt: Date | null;
  /** The last engine check its daemon reported. Null when none: never taken, or an older daemon. */
  engines: EngineCheck | null;
};

/** A wrong input for a computer. The message is for the human. */
export class InvalidComputer extends Error {}

export const MAX_COMPUTER_NAME = 60;

/** The name of a new computer, trimmed. */
export function computerName(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") throw new InvalidComputer("Give the computer a name.");
  if (trimmed.length > MAX_COMPUTER_NAME) {
    throw new InvalidComputer(`A computer name has at most ${MAX_COMPUTER_NAME} characters.`);
  }
  return trimmed;
}

/** The two ways in for a token: the daemon routes, and the MCP tools. */
export type Door = "daemon" | "mcp";

/**
 * A computer token opens the daemon routes and nothing else. So does the token of a cloud sandbox:
 * it is a computer made for one run. Every other token (an agent's own token, a run token) opens
 * the MCP tools and never the daemon routes.
 */
export function opens(token: { computer: boolean }, door: Door): boolean {
  return token.computer === (door === "daemon");
}

/** A daemon asks ACE every few seconds. A computer not seen for this long is offline. */
export const CONNECTED_SECONDS = 30;

export function isConnected(lastSeenAt: Date | null, now: Date): boolean {
  return lastSeenAt !== null && now.getTime() - lastSeenAt.getTime() <= CONNECTED_SECONDS * 1000;
}

/** The computer name of the token ACE makes for the cloud sandbox of one run. No human sees it in their list. */
export const SANDBOX_COMPUTER = "Cloud sandbox";
