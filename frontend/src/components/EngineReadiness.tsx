import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";
import { api, type Engine, REFRESH_MS } from "../api";
import { defaultAgentQuery } from "../default-agent";
import { ENGINE_NAMES, engineReadiness } from "../engines";

export function useComputers(workspaceId: number) {
  return useQuery({
    queryKey: ["computers", workspaceId],
    queryFn: () => api.computers(workspaceId),
    refetchInterval: REFRESH_MS,
  });
}

export function BackToSetupCard({ workspaceId }: { workspaceId: number }) {
  const cardId = useLocation().state?.setupCardId;
  return Number.isSafeInteger(cardId) && cardId > 0
    ? <Link className="btn-text" to={`/w/${workspaceId}/cards/${cardId}`}>Back to card #{cardId}</Link> : null;
}

export function EngineReadiness(props: {
  workspaceId: number;
  engine: Engine;
  cardId?: number;
  view: "empty-board" | "saved-card" | "queued" | "settings";
}) {
  const computers = useComputers(props.workspaceId);
  if (computers.isError) return <p role="status">Could not check computer readiness. Retrying…</p>;
  if (!computers.data) return null;
  const result = engineReadiness(props.engine, computers.data);
  if (result.ready && props.view !== "settings") return null;
  const linkClass = "relative z-10 font-medium text-primary hover:underline";
  const setupAgent = props.view === "empty-board" && result.next !== "connect";
  const setupLink = setupAgent ? "agents" : "computers";
  const action = !setupAgent && result.next === "provider"
    ? <a className={linkClass} href="https://code.claude.com/docs/en/quickstart" target="_blank" rel="noreferrer">{result.action}</a>
    : <Link className={linkClass} to={`/w/${props.workspaceId}/${setupLink}`} state={{ setupCardId: props.cardId }}>
        {setupAgent ? "Set up your engine" : result.action}
      </Link>;
  return <p role="status" className="mt-2 text-sm text-muted-foreground">
    {props.view === "queued" && `This card will run when ${ENGINE_NAMES[props.engine]} is ready on a connected computer. `}
    {result.text}{" "}
    {result.action && action}
  </p>;
}

/** Before queueing, follow the saved assignee (or the default on an empty board). */
export function AgentSetup(props: { workspaceId: number; agentId?: number; cardId?: number }) {
  const preference = useQuery({ ...defaultAgentQuery(props.workspaceId), enabled: props.agentId === undefined });
  const agents = useQuery({ queryKey: ["agents", props.workspaceId], queryFn: () => api.agents(props.workspaceId) });
  const selected = agents.data?.find(agent => agent.id === (props.agentId ?? preference.data?.defaultAgentId));
  if (selected?.start === "computer") return <EngineReadiness {...props} engine={selected.engine} view={props.cardId === undefined ? "empty-board" : "saved-card"} />;
  if (!props.agentId && preference.data && agents.data && !selected && !preference.data.defaultAgentId) {
    return <Link className="btn-text" to={`/w/${props.workspaceId}/agents`} state={{ setupCardId: props.cardId }}>Choose a default agent</Link>;
  }
  return null;
}
