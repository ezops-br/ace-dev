import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { type Agent, type McpServer, api } from "../../api";
import { AddMcpServerDialog, RemoveMcpServerDialog } from "./AgentDialogs";
import { rowButton } from "./agents";

/** The MCP servers of an agent. The part lists them, and the remove-agent confirm says whether there are any. */
export function useMcpServers(workspaceId: number, agentId: number) {
  return useQuery({
    queryKey: ["agent-mcp-servers", workspaceId, agentId],
    queryFn: () => api.mcpServers(workspaceId, agentId),
  });
}

/**
 * The outside MCP servers of an agent, which Claude Code has beside ACE in each run ACE starts. An
 * agent started by hand gets none: the servers it kept stay in view, unused, to remove. The token of
 * a server is never on the page: the row says only whether one is saved.
 */
export function McpServersPart(props: {
  workspaceId: number;
  agent: Agent;
  servers: ReturnType<typeof useMcpServers>;
}) {
  const { workspaceId, agent, servers } = props;
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<McpServer | null>(null);
  const byHand = agent.start === "hand";
  const list = servers.data?.toSorted((a, b) => a.name.localeCompare(b.name));
  const line = "border-t px-4 py-3 text-sm text-muted-foreground md:px-6";
  const fact = (server: McpServer) => (server.token ? "Token saved" : "No token");

  return (
    <>
      <div className="flex min-h-14 items-center gap-2 border-t px-4 py-3 md:px-6">
        <h3 className="text-base font-semibold">MCP servers</h3>
        {list && (!byHand || list.length > 0) && (
          <span className="font-mono text-[13px] text-muted-foreground tabular-nums">{list.length}</span>
        )}
        {!byHand && (
          <button type="button" className={`${rowButton()} ml-auto`} onClick={() => setAdding(true)}>
            <Plus size={16} aria-hidden /> Add server
          </button>
        )}
      </div>
      {servers.isPending && <p className={line}>Loading.</p>}
      {servers.error && <p role="alert" className="error-text border-t px-4 py-3 md:px-6">{servers.error.message}</p>}
      {list?.length === 0 && (
        <p className={line}>
          {byHand
            ? "ACE never starts this agent, so it gives it no MCP server. Set up the servers you want in your own tool."
            : "No server yet. A server gives this agent the tools of another service in every run ACE starts."}
        </p>
      )}
      {byHand && list && list.length > 0 && (
        <p className={line}>ACE never starts this agent, so these servers are not used. Set up servers in your own tool.</p>
      )}
      {list?.map((server) => (
        <div key={server.id} className="flex items-start gap-3 border-t px-4 py-3 md:items-center md:px-6">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium wrap-anywhere">{server.name}</p>
            <p className="mt-0.5 font-mono text-[13px] break-all text-muted-foreground">{server.url}</p>
            {/* Under 768px the fact is a third line, so the address keeps the width. */}
            <p className="mt-0.5 text-sm text-muted-foreground md:hidden">{fact(server)}</p>
          </div>
          <p className="hidden w-24 shrink-0 text-sm text-muted-foreground md:block">{fact(server)}</p>
          <button
            type="button"
            className={rowButton(true)}
            aria-label={`Remove the server ${server.name}`}
            onClick={() => setRemoving(server)}
          >
            Remove
          </button>
        </div>
      ))}
      {adding && <AddMcpServerDialog workspaceId={workspaceId} agent={agent} onClose={() => setAdding(false)} />}
      {removing && (
        <RemoveMcpServerDialog
          workspaceId={workspaceId}
          agent={agent}
          server={removing}
          onClose={() => setRemoving(null)}
        />
      )}
    </>
  );
}
