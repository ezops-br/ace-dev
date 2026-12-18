import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, ClipboardList, Folder, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, type NewTurn, type PlanningTarget, type Project } from "../../api";
import { AgentPicker } from "../../components/AgentPicker";
import { Dialog } from "../../components/Dialog";
import { Shell } from "../../components/Shell";
import { Fact, RevisionFact, StatusPill } from "./PlanningControls";
import { accessUnavailable, outcomeUnknown, targetLabel, useTurnRequest } from "./planRequests";
import { updatedLabel } from "./planTime";

function NewPlanDialog({ workspaceId, project, onClose }: {
  workspaceId: number;
  project: Project;
  onClose: () => void;
}) {
  const [brief, setBrief] = useState("");
  const [agent, setAgent] = useState<PlanningTarget | null>(null);
  const submittedTo = useRef("");
  const attempt = useTurnRequest();
  const client = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: (input: NewTurn) => api.createPlan(workspaceId, project.id, { ...input, shareScope: true }),
  });
  const unconfirmed = outcomeUnknown(create.error) ? create.variables : undefined;
  const send = (input: NewTurn) => {
    create.mutate(input, {
      onSuccess: (plan) => {
        client.setQueryData(["plan", workspaceId, plan.projectId, plan.id], plan);
        void client.invalidateQueries({ queryKey: ["plans", workspaceId] });
        navigate(`/w/${workspaceId}/p/${plan.projectId}/planning/${plan.id}`);
      },
    });
  };
  const createWith = (target: PlanningTarget | null) => {
    if (!brief.trim() || create.isPending || unconfirmed || (target && (!target.connected || target.computerId === null))) return;
    submittedTo.current = targetLabel(target);
    send(attempt.forInput({ text: brief, agentId: target?.id ?? null, computerId: target?.computerId ?? null }));
  };
  return (
    <Dialog title="New plan" form wide dismissible={!create.isPending} onClose={onClose}>
      <p className="-mt-3 mb-1 flex items-center gap-2 text-sm text-muted-foreground">
        <Folder size={16} aria-hidden="true" /> <span className="wrap-anywhere">{project.name}</span>
      </p>
      <form onSubmit={(event) => {
        event.preventDefault();
        createWith(null);
      }}>
        <p className="mb-4 text-sm text-muted-foreground">People who can read the project board can read this brief and the plan scope.</p>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <label htmlFor="new-plan-brief" className="label mb-0">Brief</label>
          <AgentPicker workspaceId={workspaceId} value={agent} onChange={setAgent} disabled={create.isPending || !!unconfirmed} />
        </div>
        <textarea
          id="new-plan-brief"
          autoFocus
          required
          rows={6}
          className="field h-auto resize-y py-2.5 leading-normal"
          placeholder="Describe a feature or paste a client brief…"
          value={brief}
          readOnly={create.isPending || !!unconfirmed}
          onChange={(event) => setBrief(event.target.value)}
        />
        {create.error && <p role="alert" className="error-text mt-3">
          {unconfirmed ? "The server did not confirm this submission. Retry the original request to open the same plan." : create.error.message}
        </p>}
        <div className="dialog-footer flex-wrap">
          <button type="button" className="btn-text" disabled={create.isPending} onClick={onClose}>Cancel</button>
          {unconfirmed ? <button type="button" className="btn-primary" onClick={() => send(unconfirmed)}>
            {unconfirmed.agentId === null ? "Retry save draft" : `Retry send to ${submittedTo.current}`}
          </button> : <><button type="submit" className={agent?.connected ? "btn-quiet" : "btn-primary"} disabled={create.isPending || !brief.trim()}>
            {create.isPending && create.variables?.agentId === null ? "Saving..." : "Save draft"}
          </button>
          <button type="button" className={agent?.connected ? "btn-primary" : "btn-quiet"}
            disabled={create.isPending || !brief.trim() || !agent?.connected || !agent.computerId} onClick={() => agent && createWith(agent)}>
            {create.isPending && create.variables?.agentId != null ? "Sending..." : `Send to ${targetLabel(agent)}`}
          </button></>}
        </div>
      </form>
    </Dialog>
  );
}

function Collection({ workspaceId, projectId }: { workspaceId: number; projectId: number }) {
  const [creating, setCreating] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const projects = useQuery({ queryKey: ["projects", workspaceId], queryFn: () => api.projects(workspaceId) });
  const project = projects.data?.find((one) => one.id === projectId);
  const plans = useQuery({
    queryKey: ["plans", workspaceId, projectId],
    queryFn: () => api.plans(workspaceId, projectId),
    enabled: !!project && !accessUnavailable(projects.error),
  });
  const unavailable = accessUnavailable(projects.error) || accessUnavailable(plans.error) || (!!projects.data && !project);
  const newPlan = (
    <button ref={trigger} type="button" className="btn-primary" onClick={() => setCreating(true)}>
      <Plus size={16} aria-hidden="true" /> New plan
    </button>
  );
  const empty = plans.data?.length === 0 && !plans.error;
  return (
    <Shell workspaceId={workspaceId} projectId={projectId} planning>
      <div className="mx-auto w-full max-w-[1180px] px-4 pt-5 pb-8 md:px-8 md:pt-7 md:pb-10">
        <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-display text-[26px] leading-[1.2] font-bold text-balance md:text-[30px]">Your plans</h1>
            {project && !unavailable && (
              <p className="mt-1 flex items-center gap-1.5 text-muted-foreground">
                <Folder size={14} className="shrink-0" aria-hidden="true" />
                <span className="wrap-anywhere">{project.name}</span>
              </p>
            )}
          </div>
          {project && !unavailable && !empty && newPlan}
        </header>
        {unavailable ? (
          <div className="space-y-3">
            <p role="status" className="text-muted-foreground">This project is unavailable.</p>
            <Link className="btn-quiet" to="/">Back to Home</Link>
          </div>
        ) : projects.error ? (
          <div>
            <p role="alert" className="error-text">Could not load this project. {projects.error.message}</p>
            <button type="button" className="btn-quiet mt-3" onClick={() => void projects.refetch()}>Retry project</button>
          </div>
        ) : !projects.data ? <p role="status" className="text-muted-foreground">Loading.</p> : plans.error ? (
          <div>
            <p role="alert" className="error-text">Could not load your plans. {plans.error.message}</p>
            <button type="button" className="btn-quiet mt-3" onClick={() => void plans.refetch()}>Retry plans</button>
          </div>
        ) : !plans.data ? <p role="status" className="text-muted-foreground">Loading.</p> : empty ? (
          <div className="flex flex-col items-center gap-2.5 rounded-xl border border-dashed border-border-strong px-6 py-12 text-center">
            <span className="flex size-12 items-center justify-center rounded-md bg-brand text-brand-foreground">
              <ClipboardList size={22} aria-hidden="true" />
            </span>
            <h2 className="font-display text-2xl leading-[1.2] font-bold">No plans yet</h2>
            <p className="text-muted-foreground">Start with a brief for this project.</p>
            <div className="mt-1.5">{newPlan}</div>
          </div>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-3.5">
            {plans.data.map((plan) => (
              <li key={plan.id} className="min-w-0">
                <Link
                  to={`/w/${workspaceId}/p/${projectId}/planning/${plan.id}`}
                  className="flex h-full min-h-[150px] flex-col gap-3 rounded-lg border bg-card px-5 py-[18px] shadow-xs hover:border-border-strong"
                >
                  <div className="flex items-center justify-between gap-2">
                    <StatusPill published={plan.status === "published"} />
                    <ArrowRight size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                  </div>
                  <h2 className="font-display text-[19px] leading-[1.25] font-bold wrap-anywhere">{plan.title}</h2>
                  <div className="flex flex-wrap items-center gap-2">
                    <RevisionFact revision={plan.revision} />
                    {plan.access === "reader" && <Fact plain>View only</Fact>}
                    {plan.visibility === "private" && <Fact plain>Private to you</Fact>}
                  </div>
                  <p className="mt-auto text-[13px] text-muted-foreground">Updated {updatedLabel(plan.updatedAt)}</p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      {creating && project && !unavailable && <NewPlanDialog workspaceId={workspaceId} project={project} onClose={() => {
        setCreating(false);
        requestAnimationFrame(() => trigger.current?.focus());
      }} />}
    </Shell>
  );
}

export function PlansPage() {
  const { w, p } = useParams();
  return <Collection key={`${w}/${p}`} workspaceId={Number(w)} projectId={Number(p)} />;
}
