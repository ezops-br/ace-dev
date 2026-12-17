import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { type Agent, type AgentToken, type Engine, type Start, api } from "../api";
import { BackToSetupCard, EngineReadiness } from "../components/EngineReadiness";
import { Shell } from "../components/Shell";
import {
  ChangeEngineDialog,
  ChangeStartDialog,
  DeleteTokenDialog,
  NewAgentDialog,
  NewTokenDialog,
  RemoveAgentDialog,
} from "../components/agents/AgentDialogs";
import { McpServersPart, useMcpServers } from "../components/agents/McpServersPart";
import { STARTS, agentsSubtitle, defaultAgentPlaceholder, pickedDefaultAgent, rowButton, when } from "../components/agents/agents";
import { defaultAgentQuery } from "../default-agent";
import { ENGINE_HELPER, ENGINE_NAMES, OFFERED_ENGINES } from "../engines";
import { useLastProject } from "../lastProject";
import { boardPath } from "../product-links";

function AgentPanel(props: { workspaceId: number; agent: Agent; starts: Start[] }) {
  const { workspaceId, agent } = props;
  const queryClient = useQueryClient();
  const [removing, setRemoving] = useState(false);
  const [deleting, setDeleting] = useState<AgentToken | null>(null);
  // The way to start that was picked and waits for a yes. The select shows the saved way until then.
  const [startTo, setStartTo] = useState<Start | null>(null);
  const [engineTo, setEngineTo] = useState<Engine | null>(null);
  const byHand = agent.start === "hand";
  // An agent started by a computer or in the cloud needs no token. Tokens it still has stay in view, to delete.
  const showTokens = byHand || agent.tokens > 0;
  const tokens = useQuery({
    queryKey: ["agent-tokens", workspaceId, agent.id],
    queryFn: () => api.agentTokens(workspaceId, agent.id),
    enabled: showTokens,
  });
  const add = useMutation({
    mutationFn: () => api.addAgentToken(workspaceId, agent.id),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const tokensError = tokens.error ?? add.error;
  const servers = useMcpServers(workspaceId, agent.id);

  return (
    <section aria-labelledby={`agent-${agent.id}`} className="rounded-xl border bg-card">
      <div className="flex items-center gap-3 px-4 py-4 md:px-6">
        <h2
          id={`agent-${agent.id}`}
          className="font-display min-w-0 flex-1 truncate text-[22px] leading-[1.2] font-bold"
        >
          {agent.name}
        </h2>
        <button type="button" className={rowButton(true)} onClick={() => setRemoving(true)}>
          Remove
        </button>
      </div>
      {/* Under 768px: the label and the select in one line, the sentence under them. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t px-4 py-4 md:flex-nowrap md:px-6">
        <label className="text-sm text-muted-foreground md:w-[84px] md:shrink-0" htmlFor={`start-${agent.id}`}>
          Starts
        </label>
        <select
          id={`start-${agent.id}`}
          className="field min-w-0 flex-1 bg-muted md:w-[200px] md:flex-none"
          value={agent.start}
          onChange={(event) => setStartTo(event.target.value as Start)}
        >
          {!props.starts.includes(agent.start) && <option value={agent.start} disabled>{agent.start} (unavailable)</option>}
          {STARTS.filter(way => props.starts.includes(way.value)).map((way) => (
            <option key={way.value} value={way.value}>
              {way.label}
            </option>
          ))}
        </select>
        <p className="w-full text-sm text-muted-foreground md:w-auto md:min-w-0 md:flex-1">
          {STARTS.filter(way => props.starts.includes(way.value)).find((way) => way.value === agent.start)?.sentence}
          {agent.start === "computer" && (
            <>
              {" "}
              <Link to={`/w/${workspaceId}/computers`} className="font-medium text-primary hover:underline">
                My computers
              </Link>
            </>
          )}
        </p>
      </div>
      {agent.start === "computer" && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t px-4 py-4 md:flex-nowrap md:px-6">
          <label className="text-sm text-muted-foreground md:w-[84px] md:shrink-0" htmlFor={`engine-${agent.id}`}>
            Engine
          </label>
          {OFFERED_ENGINES.length > 1 ? (
            <>
              <select
                id={`engine-${agent.id}`}
                className="field min-w-0 flex-1 bg-muted md:w-[200px] md:flex-none"
                value={agent.engine}
                onChange={(event) => setEngineTo(event.target.value as Engine)}
              >
                {!OFFERED_ENGINES.includes(agent.engine) && (
                  <option value={agent.engine} disabled>{ENGINE_NAMES[agent.engine]} (unavailable)</option>
                )}
                {OFFERED_ENGINES.map((engine) => (
                  <option key={engine} value={engine}>
                    {ENGINE_NAMES[engine]}
                  </option>
                ))}
              </select>
              <p className="w-full text-sm text-muted-foreground md:w-auto md:min-w-0 md:flex-1">{ENGINE_HELPER}</p>
            </>
          ) : (
            // One engine offered: it is shown, with no choice.
            <output id={`engine-${agent.id}`} className="min-w-0 flex-1 text-[15px]">
              {ENGINE_NAMES[agent.engine]}
            </output>
          )}
          <EngineReadiness workspaceId={workspaceId} engine={agent.engine} view="settings" />
        </div>
      )}

      {showTokens && (
        <>
          <div className="flex min-h-14 items-center gap-2 border-t px-4 py-3 md:px-6">
            <h3 className="text-base font-semibold">Tokens</h3>
            <span className="font-mono text-[13px] text-muted-foreground tabular-nums">{agent.tokens}</span>
            {byHand && (
              <button
                type="button"
                className={`${rowButton()} ml-auto`}
                disabled={add.isPending}
                onClick={() => add.mutate()}
              >
                <Plus size={16} aria-hidden /> {add.isPending ? "Creating..." : "New token"}
              </button>
            )}
          </div>
          {tokensError && (
            <p role="alert" className="error-text border-t px-4 py-3 md:px-6">
              {tokensError.message}
            </p>
          )}
          {tokens.data?.length === 0 && (
            <p className="border-t px-4 py-3 text-sm text-muted-foreground md:px-6">No token yet.</p>
          )}
          {tokens.data?.map((token) => (
            <div key={token.id} className="flex items-center gap-2 border-t px-4 py-3 md:px-6">
              <p className="flex-1 text-sm">Made {when(token.createdAt)}</p>
              <button type="button" className={rowButton(true)} onClick={() => setDeleting(token)}>
                Delete
              </button>
            </div>
          ))}
        </>
      )}

      <McpServersPart workspaceId={workspaceId} agent={agent} servers={servers} />

      {add.data &&<NewTokenDialog token={add.data.token} mcpUrl={add.data.mcpUrl} onClose={add.reset} />}
      {deleting && (
        <DeleteTokenDialog workspaceId={workspaceId} agent={agent} token={deleting} onClose={() => setDeleting(null)} />
      )}
      {removing && (
        <RemoveAgentDialog
          workspaceId={workspaceId}
          agent={agent}
          servers={servers.data?.length ?? 0}
          onClose={() => setRemoving(false)}
        />
      )}
      {startTo && (
        <ChangeStartDialog workspaceId={workspaceId} agent={agent} to={startTo} onClose={() => setStartTo(null)} />
      )}
      {engineTo && (
        <ChangeEngineDialog workspaceId={workspaceId} agent={agent} to={engineTo} onClose={() => setEngineTo(null)} />
      )}
    </section>
  );
}

/** "/w/:w/agents": the agents of the signed in human, and the way to make one and connect it. */
export function AgentsPage() {
  const workspaceId = Number(useParams().w);
  return <AgentsSettings key={workspaceId} workspaceId={workspaceId} />;
}

function AgentsSettings({ workspaceId }: { workspaceId: number }) {
  const [creating, setCreating] = useState(false);
  const queryClient = useQueryClient();
  const preferenceQuery = defaultAgentQuery(workspaceId);
  const preference = useQuery(preferenceQuery);
  const mutationKey = preferenceQuery.queryKey;
  const savingPreference = useIsMutating({ mutationKey }) > 0;
  const savePreference = useMutation({
    mutationKey,
    mutationFn: (agentId: number) => api.setDefaultAgent(workspaceId, agentId),
    onSuccess: async (saved) => {
      await queryClient.cancelQueries({ queryKey: preferenceQuery.queryKey, exact: true });
      queryClient.setQueryData(preferenceQuery.queryKey, saved);
    },
  });
  const agents = useQuery({ queryKey: ["agents", workspaceId], queryFn: () => api.agents(workspaceId) });
  const { managedAgentId, defaultAgentId } = preference.data ?? {};
  const list = agents.data?.filter((agent) => agent.id !== managedAgentId)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  const missingDefault = typeof defaultAgentId === "number" && defaultAgentId !== managedAgentId &&
    !list?.some((agent) => agent.id === defaultAgentId);
  const placeholder = defaultAgentPlaceholder(preference.data, preference.isError);
  const me = useQuery({ queryKey: ["me"], queryFn: api.me }).data;
  const starts = me?.writableStarts ?? [];
  const workspace = me?.workspaces.find((one) => one.id === workspaceId);
  const projects = useQuery({ queryKey: ["projects", workspaceId], queryFn: () => api.projects(workspaceId) }).data;
  const lastProjectId = useLastProject(workspaceId);
  const project = projects?.find((one) => one.id === lastProjectId) ?? projects?.[0];

  return (
    <Shell workspaceId={workspaceId} place="My agents">
      <div className="px-4 pt-5 pb-6 md:px-8 md:pt-7 md:pb-8">
        <BackToSetupCard workspaceId={workspaceId} />
        <div className="mb-5">
          <h1 className="font-display text-[26px] leading-[1.2] font-bold text-balance md:text-[30px]">My agents</h1>
          <p className="mt-1 text-[15px] text-muted-foreground">{agentsSubtitle(managedAgentId)}</p>
        </div>

        <div className="flex max-w-[1010px] flex-col gap-4">
          <div className="rounded-xl border bg-card px-4 py-4 md:px-6">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div>
                <label htmlFor="default-agent" className="font-display text-lg font-bold">Default agent</label>
                <p id="default-agent-hint" className="mt-1 text-sm text-muted-foreground">New cards you create in this workspace start with this agent.</p>
              </div>
              <select
                id="default-agent"
                className="field bg-muted md:w-[275px]"
                aria-describedby="default-agent-hint"
                disabled={savingPreference || !preference.data || agents.isPending}
                value={defaultAgentId ?? ""}
                onChange={(event) => {
                  const agentId = pickedDefaultAgent(event.target.value);
                  if (agentId !== null) savePreference.mutate(agentId);
                }}
              >
                {placeholder !== null && <option value="">{placeholder}</option>}
                {typeof managedAgentId === "number" && <option value={managedAgentId}>ACE</option>}
                {missingDefault && <option value={defaultAgentId} disabled>{agents.isPending ? "Loading…" : "Unavailable agent"}</option>}
                {list?.map((agent) => (
                  <option key={agent.id} value={agent.id}>{agent.name.trim().toUpperCase() === "ACE" ? `${agent.name} (personal agent)` : agent.name}</option>
                ))}
              </select>
            </div>
            {savingPreference && <p role="status" className="sr-only">Saving default agent…</p>}
            {savePreference.error && <p role="alert" className="error-text mt-2">{savePreference.error.message}</p>}
            {preference.error && (
              <div className="mt-2 flex items-center gap-2">
                <p role="alert" className="error-text">Couldn’t load your default agent.</p>
                <button type="button" className="btn-text" disabled={preference.isFetching} onClick={() => void preference.refetch()}>Try again</button>
              </div>
            )}
          </div>

          {typeof managedAgentId === "number" && (
            <section aria-labelledby="managed-agent" className="rounded-xl border bg-card px-4 py-4 md:px-6">
              <h2 id="managed-agent" className="font-display text-[22px] leading-[1.2] font-bold">ACE</h2>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">Available to everyone in this workspace.</p>
                {project && <Link className="btn-primary" to={boardPath(workspaceId, project.id, workspace?.slug, project.key)}>Open board</Link>}
              </div>
            </section>
          )}

          <section aria-labelledby="personal-agents" className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="personal-agents" className="font-display text-xl font-bold">Personal agents</h2>
              <button type="button" className="btn-quiet" disabled={!starts.length} onClick={() => setCreating(true)}>
                <Plus size={16} aria-hidden /> Add personal agent
              </button>
            </div>
            {agents.error && <p role="alert" className="error-text">{agents.error.message}</p>}
            {agents.isPending && <p className="text-[15px] text-muted-foreground">Loading.</p>}
            {list?.length === 0 && (
              <div className="rounded-xl border bg-card">
                <p className="px-4 py-5 text-sm text-muted-foreground md:px-6">No personal agents yet.</p>
              </div>
            )}
            {list?.map((agent) => (
              <AgentPanel starts={starts} key={agent.id} workspaceId={workspaceId} agent={agent} />
            ))}
          </section>
        </div>
      </div>

      {creating && <NewAgentDialog starts={starts} workspaceId={workspaceId} onClose={() => setCreating(false)} />}
    </Shell>
  );
}
