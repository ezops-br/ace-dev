import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, ClipboardList, Kanban, MessageSquare, Plus, Send } from "lucide-react";
import { type FormEvent, type MouseEvent, useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError, type PlanningTarget, api } from "../../api";
import { AgentPicker } from "../../components/AgentPicker";
import { rememberProject, useLastProject } from "../../lastProject";
import { NewProjectDialog, Shell } from "../../components/Shell";
import { boardPath } from "../../product-links";
import { chatPath, recentWork, whenText } from "./recent";

type StartMode = "chat" | "plan";
type StartAttempt = {
  kind: StartMode;
  clientRequestId: string;
  text: string;
  projectId: number | null;
  agentId: number | null;
  computerId: number | null;
  agentName?: string;
  computerName: string | null;
};

const planPath = (w: number, p: number, id: number) => `/w/${w}/p/${p}/planning/${id}`;
const recentLimit = 6;

/** A pill switch. Radio buttons, so the arrow keys change the mode. */
function ModePicker({ mode, disabled, onChange }: {
  mode: StartMode;
  disabled: boolean;
  onChange: (mode: StartMode) => void;
}) {
  const name = useId();
  return (
    <fieldset disabled={disabled} className="inline-flex shrink-0 gap-0.5 rounded-full border bg-surface-sunken p-[3px] disabled:opacity-60">
      <legend className="sr-only">Start mode</legend>
      {(["chat", "plan"] as const).map((choice) => (
        <label key={choice} className="cursor-pointer">
          <input
            className="peer sr-only"
            type="radio"
            name={name}
            checked={choice === mode}
            onChange={() => onChange(choice)}
          />
          <span className="flex h-[30px] items-center gap-1.5 rounded-full px-3.5 text-sm font-medium text-muted-foreground hover:text-foreground peer-checked:bg-card peer-checked:font-semibold peer-checked:text-foreground peer-checked:shadow-xs peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring">
            {choice === "chat" ? <MessageSquare size={16} aria-hidden="true" /> : <ClipboardList size={16} aria-hidden="true" />}
            {choice === "chat" ? "Chat" : "Plan"}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function LoadError({ label, retry, busy }: { label: string; retry: () => void; busy: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2">
      <p role="alert" className="error-text">Could not load {label}.</p>
      <button type="button" className="btn-text h-8 px-2 text-primary" onClick={retry} disabled={busy}>
        {busy ? "Retrying..." : `Retry ${label}`}
      </button>
    </div>
  );
}

type WorkspaceAddress = { workspaceId: number; workspaceSlug: string };

export function HomePage({ workspaceId, workspaceSlug }: WorkspaceAddress) {
  return (
    <Shell workspaceId={workspaceId} place="Home">
      <WorkspaceHome key={workspaceId} workspaceId={workspaceId} workspaceSlug={workspaceSlug} />
    </Shell>
  );
}

function WorkspaceHome({ workspaceId, workspaceSlug }: WorkspaceAddress) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<StartMode>("chat");
  const [briefing, setBriefing] = useState("");
  // The field shows the project used last. Picking one here makes it the project everywhere,
  // the board links of the side bar too. "noProject": the person picked the empty choice.
  const [noProject, setNoProject] = useState(false);
  const [target, setTarget] = useState<PlanningTarget | null>(null);
  const [newProject, setNewProject] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const briefId = useId();
  const projectFieldId = useId();
  const submitting = useRef(false);
  const projectOpener = useRef<HTMLButtonElement | null>(null);
  const projectField = useRef<HTMLSelectElement | null>(null);

  useEffect(() => {
    const opener = projectOpener.current;
    if (newProject || !opener) return;
    // Creating the first project replaces the inline button with the project field.
    (opener.isConnected ? opener : projectField.current)?.focus();
    projectOpener.current = null;
  }, [newProject]);

  const projects = useQuery({ queryKey: ["projects", workspaceId], queryFn: () => api.projects(workspaceId) });
  const conversations = useQuery({
    queryKey: ["conversations", workspaceId],
    queryFn: () => api.conversations(workspaceId),
  });
  const plans = useQuery({ queryKey: ["plans", workspaceId], queryFn: () => api.plans(workspaceId) });
  const start = useMutation({
    networkMode: "always",
    mutationFn: async ({ kind, projectId, clientRequestId, text, agentId, computerId }: StartAttempt) => {
      const input = { clientRequestId, text, agentId, computerId };
      // A chat may name a project or none. A plan always has one.
      if (kind === "chat") {
        return { kind: "chat" as const, conversation: await api.createConversation(workspaceId, { ...input, projectId }) };
      }
      if (projectId === null) throw new Error("A plan needs a project.");
      return { kind: "plan" as const, plan: await api.createPlan(workspaceId, projectId, { ...input, shareScope: true }) };
    },
    onSettled: () => { submitting.current = false; },
  });

  const usedLast = useLastProject(workspaceId);
  const projectId = noProject ? null : projects.data?.some((project) => project.id === usedLast) ? usedLast : null;
  const selectedProject = projects.data?.find((project) => project.id === projectId);
  const destination = selectedProject?.id ?? null;
  const canSave = Boolean(briefing.trim()) && !start.isPending && (mode === "chat" || destination !== null);
  const hasTarget = target?.connected === true && target.computerId !== null;
  const canSend = canSave && hasTarget;
  const lastAttempt = start.variables;
  const sameBrief = lastAttempt?.text === briefing && lastAttempt.kind === mode && lastAttempt.projectId === destination && (mode === "chat" || destination !== null);
  const failure = sameBrief ? start.error : null;
  // A lost response may have left a saved item behind. Resolve that request before saving the same brief again.
  const retryAttempt = failure && !(failure instanceof ApiError && failure.status < 500) ? lastAttempt : undefined;

  function requestFor(selection: PlanningTarget | null): StartAttempt {
    const agentId = selection?.id ?? null;
    const computerId = selection?.computerId ?? null;
    if (sameBrief && lastAttempt.agentId === agentId && lastAttempt.computerId === computerId) return lastAttempt;
    return {
      kind: mode,
      clientRequestId: crypto.randomUUID(),
      text: briefing,
      projectId: destination,
      agentId,
      computerId,
      agentName: selection?.name,
      computerName: selection?.computerName ?? null,
    };
  }

  function startWork(request: StartAttempt) {
    if (submitting.current || !canSave) return;
    submitting.current = true;
    start.mutate(request, {
      // Cache and open the result only while this page is still open.
      onSuccess: (result) => {
        if (result.kind === "chat") {
          const { conversation } = result;
          queryClient.setQueryData(["conversation", workspaceId, conversation.id], conversation);
          void queryClient.invalidateQueries({ queryKey: ["conversations", workspaceId] });
          void navigate(chatPath(workspaceId, conversation.id, conversation.projectId));
        } else {
          const { plan } = result;
          queryClient.setQueryData(["plan", workspaceId, plan.projectId, plan.id], plan);
          void queryClient.invalidateQueries({ queryKey: ["plans", workspaceId] });
          void navigate(planPath(workspaceId, plan.projectId, plan.id));
        }
      },
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (retryAttempt) startWork(retryAttempt);
    else if (canSend) startWork(requestFor(target));
  }

  function openProjectDialog(event: MouseEvent<HTMLButtonElement>) {
    projectOpener.current = event.currentTarget;
    setNewProject(true);
  }

  const projectName = (id: number) => projects.data?.find((project) => project.id === id)?.name ?? `Project #${id}`;
  const now = Date.now();
  const recent = recentWork(conversations.data ?? [], plans.data ?? [], workspaceId, projectName);
  const recentPending = conversations.isPending || plans.isPending;
  const noProjects = projects.data?.length === 0;
  const saveLabel = mode === "chat" ? "Save chat" : "Save plan";
  const progress = start.isPending
    ? lastAttempt?.agentName ? `Sending to ${lastAttempt.agentName}...` : `Saving ${mode}...`
    : "";
  const sendLabel = retryAttempt?.agentName
    ? `Retry send to ${retryAttempt.agentName}`
    : retryAttempt ? "Retry save" : target ? `Send to ${target.name}` : "Send to agent";
  // One main action: the send when it can go, the retry when it is needed, the save otherwise.
  const sendIsMain = hasTarget || Boolean(retryAttempt);
  const longButton = "h-auto min-h-10 max-w-full py-2 text-left whitespace-normal wrap-anywhere";

  return (
    <div className="mx-auto w-full max-w-[864px] px-4 pt-5 pb-10 md:px-8 md:pt-7 md:pb-12">
      <h1 id="home-title" className="mt-2 mb-[22px] text-center font-display text-[clamp(28px,4vw,38px)] leading-[1.2] font-bold text-balance">
        What would you like to work on?
      </h1>
      <form
        aria-labelledby="home-title"
        onSubmit={submit}
        className="overflow-hidden rounded-xl border bg-card shadow-xs focus-within:border-primary"
      >
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 border-b px-3.5 py-2.5">
          <ModePicker mode={mode} disabled={start.isPending} onChange={setMode} />
          {/* On a phone the project field has its own row, under the switch and the gear. */}
          <div className="order-3 flex min-w-0 basis-full items-center gap-2 sm:order-2 sm:ml-auto sm:basis-auto">
            {noProjects && mode === "chat" ? null : noProjects ? (
              <div className="flex flex-wrap items-center gap-x-1">
                <p className="text-sm text-muted-foreground">A plan needs a project.</p>
                <button type="button" className="btn-text h-8 px-2 text-primary" onClick={openProjectDialog}>
                  New project
                </button>
              </div>
            ) : (
              <>
                <label htmlFor={projectFieldId} className="text-[13px] font-medium text-muted-foreground">Project</label>
                <select
                  id={projectFieldId}
                  ref={projectField}
                  className="field h-9 min-w-0 flex-1 bg-muted py-0 text-sm disabled:opacity-60 sm:w-auto sm:max-w-[220px] sm:min-w-[180px] sm:flex-none"
                  value={selectedProject?.id ?? ""}
                  disabled={start.isPending || !projects.data}
                  aria-describedby={selectedProject ? "home-plan-audience" : undefined}
                  onChange={(event) => {
                    const id = Number(event.target.value) || null;
                    setNoProject(id === null);
                    if (id !== null) rememberProject(workspaceId, id);
                  }}
                >
                  <option value="">
                    {projects.isPending ? "Loading projects..." : projects.data ? (mode === "chat" ? "No project" : "Choose a project") : "Projects unavailable"}
                  </option>
                  {projects.data?.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              </>
            )}
          </div>
          <div className="order-2 ml-auto sm:order-3 sm:ml-0">
            <AgentPicker
              workspaceId={workspaceId}
              value={target}
              onChange={setTarget}
              disabled={start.isPending || Boolean(retryAttempt)}
            />
          </div>
        </div>
        <label htmlFor={briefId} className="sr-only">Briefing</label>
        <textarea
          id={briefId}
          rows={3}
          className="block min-h-[120px] w-full resize-y border-0 bg-transparent px-5.5 pt-[18px] pb-2.5 text-[17px] leading-normal text-foreground placeholder:text-muted-foreground focus-visible:outline-none!"
          placeholder={mode === "chat" ? "Ask a question or paste a brief." : "Describe the change you want to plan."}
          value={briefing}
          readOnly={start.isPending}
          onChange={(event) => setBriefing(event.target.value)}
        />
        <div className="flex flex-wrap items-center justify-between gap-3 px-4.5 pt-2 pb-4">
          {mode === "plan" ? selectedProject && (
            <p id="home-plan-audience" className="max-w-[420px] text-[13px] wrap-anywhere text-muted-foreground">
              Anyone who can open the board for <b className="font-semibold">{selectedProject.name}</b> can read this plan.
            </p>
          ) : (
            <p id="home-plan-audience" className="max-w-[420px] text-[13px] wrap-anywhere text-muted-foreground">
              {selectedProject
                ? <>About <b className="font-semibold">{selectedProject.name}</b> · Private to you</>
                : "Workspace chat · Private to you"}
            </p>
          )}
          <div className="ml-auto flex flex-wrap justify-end gap-2.5">
            {!retryAttempt && (
              <button
                type="button"
                className={sendIsMain ? "btn-quiet" : "btn-primary"}
                disabled={!canSave}
                onClick={() => startWork(requestFor(null))}
              >
                {start.isPending && lastAttempt?.agentId === null ? progress : saveLabel}
              </button>
            )}
            <button
              type="submit"
              className={`${sendIsMain ? "btn-primary" : "btn-quiet"} ${longButton}`}
              disabled={!(retryAttempt ? canSave : canSend)}
            >
              <Send size={16} aria-hidden="true" className="shrink-0" />
              {start.isPending && lastAttempt?.agentId != null ? progress : sendLabel}
            </button>
          </div>
        </div>
        <p role="status" className="sr-only">{progress}</p>
        {failure && (
          <div role="alert" className="error-text border-t px-4.5 py-3">
            <p>{retryAttempt ? "Could not confirm your brief was saved. Retry the same request." : failure.message}</p>
            {retryAttempt?.computerName && <p className="wrap-anywhere">Retry uses {retryAttempt.computerName}.</p>}
          </div>
        )}
      </form>

      <section aria-labelledby="recent-work-heading">
        <div className="mt-8 mb-3 flex items-center justify-between">
          <h2 id="recent-work-heading" className="font-display text-xl leading-[1.2] font-bold">Recent work</h2>
        </div>
        {recent.length > 0 && (
          <div className="overflow-hidden rounded-xl border bg-card">
            <ul id="recent-work-list" className="divide-y">
              {recent.slice(0, showAll ? undefined : recentLimit).map(({ to, kind, title, context, updatedAt }) => (
                <li key={to}>
                  <Link
                    to={to}
                    className="grid grid-cols-[34px_minmax(0,1fr)] items-center gap-x-3.5 px-4.5 py-3 hover:bg-muted sm:grid-cols-[34px_minmax(0,1fr)_auto]"
                  >
                    <span className="flex size-[34px] items-center justify-center rounded-md bg-brand text-brand-foreground">
                      {kind === "chat" ? <MessageSquare size={17} aria-hidden="true" /> : <ClipboardList size={17} aria-hidden="true" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block font-medium wrap-anywhere">{title}</span>
                      <span className="block text-sm wrap-anywhere text-muted-foreground">{context}</span>
                    </span>
                    <span className="col-start-2 text-[13px] whitespace-nowrap text-muted-foreground sm:col-start-3">
                      {whenText(updatedAt, now)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            {recent.length > recentLimit && (
              <div className="border-t px-3 py-2">
                <button
                  type="button"
                  className="inline-flex h-9 items-center rounded-full px-3 text-[13px] font-semibold text-primary hover:bg-muted"
                  aria-controls="recent-work-list"
                  aria-expanded={showAll}
                  onClick={() => setShowAll(!showAll)}
                >
                  {showAll ? "Show less" : "Show more recent work"}
                </button>
              </div>
            )}
          </div>
        )}
        {recentPending && <p role="status" className="text-sm text-muted-foreground">Loading recent work...</p>}
        {conversations.isError && <LoadError label="chats" retry={conversations.refetch} busy={conversations.isFetching} />}
        {plans.isError && <LoadError label="plans" retry={plans.refetch} busy={plans.isFetching} />}
        {conversations.isSuccess && plans.isSuccess && recent.length === 0 && (
          <p className="text-sm text-muted-foreground">No chats or plans yet.</p>
        )}
      </section>

      <section aria-labelledby="project-boards-heading">
        <div className="mt-8 mb-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
          <h2 id="project-boards-heading" className="font-display text-xl leading-[1.2] font-bold">Project boards</h2>
          <button type="button" className="btn-quiet h-8 px-3.5 text-[13px]" onClick={openProjectDialog} disabled={start.isPending}>
            <Plus size={14} aria-hidden="true" /> New project
          </button>
        </div>
        {projects.isPending && <p role="status" className="text-sm text-muted-foreground">Loading projects...</p>}
        {projects.isError && <LoadError label="projects" retry={projects.refetch} busy={projects.isFetching} />}
        {projects.isSuccess && noProjects && (
          <div className="text-sm text-muted-foreground">
            <p>No project boards yet.</p>
            <p>A project is one board. Create the first one.</p>
          </div>
        )}
        {projects.data && !noProjects && (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
            {projects.data.map((project) => (
              <li key={project.id} className="min-w-0">
                <Link
                  to={boardPath(workspaceId, project.id, workspaceSlug, project.key)}
                  className="flex items-center gap-3 rounded-lg border bg-card px-4 py-3.5 font-medium shadow-xs hover:border-border-strong"
                >
                  <Kanban size={18} aria-hidden="true" className="shrink-0" />
                  <span className="min-w-0 flex-1 wrap-anywhere">{project.name}</span>
                  <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {newProject && (
        <NewProjectDialog
          workspaceId={workspaceId}
          onClose={() => setNewProject(false)}
          onCreated={mode === "plan" || briefing !== "" ? (project) => {
            if (mode === "plan") {
              setNoProject(false);
              rememberProject(workspaceId, project.id);
            }
          } : undefined}
        />
      )}
    </div>
  );
}
