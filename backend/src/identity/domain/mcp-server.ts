import { InvalidUser, type Start } from "./user.js";

// The MCP servers of an agent: outside servers its owner adds, which Claude Code has beside `ace`
// in the runs of the agent. Only the owner of the agent manages them (ownAgent in agent.ts).

/** A server of an agent as its owner sees it. `token` says only that one is saved: the token itself is never shown. */
export type McpServer = { id: number; name: string; url: string; token: boolean; createdAt: Date };

/**
 * A server as the run of its agent needs it. `authorization` is the value of the Authorization
 * header, in clear text, or null when the server has no token. It goes only to the daemon that runs the agent.
 */
export type RunMcpServer = { name: string; url: string; authorization: string | null };

/** The name of ACE's own server in the config of a run. No other server takes it. */
export const ACE_SERVER = "ace";
export const MAX_SERVER_NAME = 32;
export const MAX_SERVER_TOKEN = 2000;
/** The hosts a server may be reached on with plain `http`: this computer only. */
export const PLAIN_HTTP_HOSTS = ["localhost", "127.0.0.1"];

export const NO_SERVER_NAME = "Give the server a name.";
export const BAD_SERVER_NAME = `A server name is 1 to ${MAX_SERVER_NAME} lowercase letters, digits, - or _.`;
export const ACE_SERVER_NAME = `The name ${ACE_SERVER} is kept for ACE itself. Choose another name.`;
export const NO_SERVER_URL = "Give the address of the server.";
export const BAD_SERVER_URL = "The address must start with https://.";
export const PLAIN_HTTP_ONLY_HERE = `Only ${PLAIN_HTTP_HOSTS.join(" and ")} can use http://. Use https:// for this address.`;
export const SECRET_IN_URL = "The address can not hold a user, a password, a ? or a #. Put a secret in the Token field.";
export const BAD_SERVER_TOKEN = `A token is one word with no spaces, at most ${MAX_SERVER_TOKEN} signs. Paste it without "Bearer".`;
export const NO_SERVER_KEY =
  "This ACE server can not keep a token: it has no key to encrypt it (ACE_SECRET_KEY). Leave the token empty, or ask whoever runs ACE to set the key.";
export const BY_HAND_NO_SERVER = "ACE never starts this agent, so it gives it no MCP server. Set up the servers you want in your own tool.";

export function nameTaken(name: string): string {
  return `This agent already has a server named ${name}.`;
}

/**
 * Only an agent ACE starts (by a computer or in the cloud) gets a new server. An agent started by
 * hand keeps the servers it had, unused, until it starts another way; its owner can remove them.
 */
export function checkMayAddServer(start: Start | null): void {
  if (start === "hand") throw new InvalidUser(BY_HAND_NO_SERVER);
}

/** The name as it is saved: trimmed. `taken`: the names of the other servers of the agent. */
export function checkServerName(name: string, taken: string[]): string {
  const trimmed = name.trim();
  if (trimmed === "") throw new InvalidUser(NO_SERVER_NAME);
  if (!new RegExp(`^[a-z0-9_-]{1,${MAX_SERVER_NAME}}$`).test(trimmed)) throw new InvalidUser(BAD_SERVER_NAME);
  if (trimmed === ACE_SERVER) throw new InvalidUser(ACE_SERVER_NAME);
  if (taken.includes(trimmed)) throw new InvalidUser(nameTaken(trimmed));
  return trimmed;
}

/**
 * The address as it is saved, in its normal form. No part of it may hold a secret: the page shows
 * it and the database keeps it in clear text.
 */
export function checkServerUrl(url: string): string {
  const trimmed = url.trim();
  if (trimmed === "") throw new InvalidUser(NO_SERVER_URL);
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new InvalidUser(BAD_SERVER_URL);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new InvalidUser(BAD_SERVER_URL);
  if (parsed.protocol === "http:" && !PLAIN_HTTP_HOSTS.includes(parsed.hostname)) throw new InvalidUser(PLAIN_HTTP_ONLY_HERE);
  // An empty "?" or "#" leaves no search or hash in the parsed form, so the text is read too.
  if (parsed.username !== "" || parsed.password !== "" || /[?#]/.test(trimmed)) throw new InvalidUser(SECRET_IN_URL);
  return parsed.href;
}

/**
 * The value of the Authorization header for this token, as it is saved (before it is encrypted).
 * Null when no token is given, or only spaces: a server may need none.
 */
export function authorizationOf(token: string | undefined): string | null {
  const trimmed = (token ?? "").trim();
  if (trimmed === "") return null;
  if (/\s/.test(trimmed) || trimmed.length > MAX_SERVER_TOKEN) throw new InvalidUser(BAD_SERVER_TOKEN);
  return `Bearer ${trimmed}`;
}
