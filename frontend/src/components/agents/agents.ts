// The words of the My agents page, kept in one place so the page and its dialogs say the same.

import type { DefaultAgent, Member, Start } from "../../api";

/** The three ways an agent starts, with the sentence that explains each. */
export const STARTS: { value: Start; label: string; sentence: string }[] = [
  {
    value: "computer",
    label: "By a computer",
    sentence: "For Claude Code cards, install Claude Code and sign in on your connected computer. The daemon uses that login to start the card.",
  },
  {
    value: "cloud",
    label: "In the cloud",
    sentence: "ACE starts it in a cloud sandbox for the cards given to it. No computer of yours has to be on.",
  },
  {
    value: "hand",
    label: "By hand",
    sentence: "Open your tool yourself and sign in with its provider. For the Grok Build setup template, choose New token. Use the ACE token to read the assigned card and add a result comment through MCP. ACE skips the computer readiness check, run claim and terminal.",
  },
];

/** The way as it reads inside a sentence: "by a computer", "in the cloud", "by hand". */
export function startWords(start: Start) {
  const label = STARTS.find((way) => way.value === start)?.label ?? "";
  return label.charAt(0).toLowerCase() + label.slice(1);
}

/**
 * How each tool adds ACE as a remote MCP server with the token in the Authorization header.
 * Each form is the one in the tool's own docs:
 * - Claude Code: https://code.claude.com/docs/en/mcp
 * - Codex: https://developers.openai.com/codex/mcp
 * - Grok Build Agents Window: https://docs.grok.com/build/agents-window/mcp
 */
export const TOOLS: { name: string; lines: (mcpUrl: string, token: string) => string; where: string }[] = [
  {
    name: "Claude Code",
    lines: (mcpUrl, token) =>
      `claude mcp add --transport http ace ${mcpUrl} \\\n  --header "Authorization: Bearer ${token}"`,
    where: "Run this in a terminal, in your project folder.",
  },
  {
    name: "Codex",
    lines: (mcpUrl, token) =>
      `[mcp_servers.ace]\nurl = "${mcpUrl}"\nhttp_headers = { "Authorization" = "Bearer ${token}" }`,
    where: "Add these lines to ~/.codex/config.toml.",
  },
  {
    name: "Grok Build",
    lines: (mcpUrl) =>
      JSON.stringify({ mcpServers: { ace: { url: mcpUrl, headers: { Authorization: "Bearer <ACE_AGENT_TOKEN>" } } } }, null, 2),
    where: "For the Grok Build Agents Window, edit your personal ~/.cursor/mcp.json. Add ace under mcpServers, replace <ACE_AGENT_TOKEN> with the token shown above, save and restart Grok Build. To disconnect, remove the ace entry and restart. To revoke access, close this dialog and choose Delete beside the token in My agents.",
  },
];

/** A date and time, as "11 Nov 2026, 23:55". */
export const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

/** A small text button in a panel row. `danger`: the way in to a removal, in the danger text color. */
export const rowButton = (danger = false) =>
  `inline-flex h-8 items-center gap-1 rounded-full px-3 text-sm font-semibold whitespace-nowrap hover:bg-muted disabled:opacity-60 ${danger ? "text-destructive-text" : ""}`;

/** The muted sentence of a dialog. */
export const sentence = "text-[15px] text-muted-foreground";

/** The line under "My agents". It names ACE only when the server has the workspace's ACE agent. */
export function agentsSubtitle(managedAgentId: number | null | undefined) {
  return typeof managedAgentId === "number" ? "Assign cards to ACE or to an agent you manage." : "Add and manage agents for your cards.";
}

/**
 * The empty option of "Default agent": "Loading…" until the preference is in, "Choose a default
 * agent" when none is chosen. Null when an agent is chosen: then there is no empty option.
 */
export function defaultAgentPlaceholder(preference: DefaultAgent | undefined, failed: boolean): string | null {
  if (preference === undefined) return failed ? "Unavailable" : "Loading…";
  return preference.defaultAgentId === null ? "Choose a default agent" : null;
}

/** The agent a pick of "Default agent" saves. The empty option is only a placeholder: null, and nothing is saved. */
export function pickedDefaultAgent(value: string): number | null {
  return value === "" ? null : Number(value);
}

/**
 * Whether the list of members must be read again because it does not hold the default agent yet
 * (another session may have just made it). With no default agent (null) there is nothing to wait for.
 */
export function waitsForDefault(defaultId: number | null | undefined, members: Member[] | undefined) {
  return typeof defaultId === "number" && !members?.some((member) => member.id === defaultId);
}
