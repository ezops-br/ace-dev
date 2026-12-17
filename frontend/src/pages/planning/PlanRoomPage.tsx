import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, ChevronDown, Folder, Pencil } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { api, REFRESH_MS, type Plan, type PlanTask, type PlanningTarget } from "../../api";
import { Dialog } from "../../components/Dialog";
import { Shell } from "../../components/Shell";
import { PlanConversation, ProposalCard } from "./PlanConversation";
import { Fact, RevisionFact, StatusPill, ViewSwitch } from "./PlanningControls";
import { ScopeMarkdown } from "./ScopeMarkdown";
import { PlanShareMenu } from "./sharing/PlanShareMenu";
import { PlanTaskViews } from "./PlanTaskViews";
import { PlanTaskDialog } from "./PlanTaskDialog";
import { PublishPlanDialog } from "./PublishPlanDialog";
import { ScopeEditor } from "./ScopeEditor";
import { ProposalDialog, ShareScopeDialog } from "./ScopeReviewDialogs";
import { accessUnavailable } from "./planRequests";
import { intakeTurn, mcpByline, proposalSummary, waitingIntake, type ProposalTurn } from "./proposals";

type Action = { kind: "scope" } | { kind: "publish" } | { kind: "share" } | { kind: "proposal"; turn: ProposalTurn } | { kind: "add"; key: string } | { kind: "task"; task: PlanTask };

const eyebrow = "mb-1.5 text-[11px] leading-none font-semibold tracking-[0.14em] text-muted-foreground uppercase";

function Overview({ plan, reader }: { plan: Plan; reader: boolean }) {
  return (
    <details open className={`group mt-5 rounded-lg border ${reader ? "bg-background" : "bg-card"}`}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between rounded-lg px-4 py-3 text-[15px] font-semibold marker:content-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        Overview and assumptions
        <ChevronDown size={16} aria-hidden="true" className="shrink-0 transition-none group-open:rotate-180" />
      </summary>
      <div className="flex flex-col gap-3.5 px-4 pt-1 pb-4 text-[15px] leading-relaxed">
        <div>
          <h3 className={eyebrow}>{plan.visibility === "project" ? "Project brief" : "Original brief"}</h3>
          <ScopeMarkdown text={plan.brief} />
        </div>
        {plan.overview !== plan.brief && (
          <div>
            <h3 className={eyebrow}>Overview</h3>
            <ScopeMarkdown text={plan.overview || "No overview yet."} />
          </div>
        )}
        <div>
          <h3 className={eyebrow}>Assumptions</h3>
          {plan.assumptions.length ? (
            <ul className="list-disc space-y-1 pl-[18px]">{plan.assumptions.map((line, i) => <li className="whitespace-pre-wrap wrap-anywhere" key={i}>{line}</li>)}</ul>
          ) : <p className="text-muted-foreground">No assumptions recorded.</p>}
        </div>
      </div>
    </details>
  );
}

function RoomContent(props: {
  workspaceId: number;
  projectName: string;
  plan: Plan;
  onReload: () => void;
  onUpdated: (plan: Plan) => void;
}) {
  const { workspaceId, plan, projectName, onUpdated } = props;
  const [panel, setPanel] = useState<"scope" | "conversation">("scope");
  const [action, setAction] = useState<Action | null>(null);
  const [notice, setNotice] = useState("");
  const [agent, setAgent] = useState<PlanningTarget | null>(null);
  const [savingScope, setSavingScope] = useState(false);
  const creator = plan.access === "creator";
  const intake = creator ? intakeTurn(plan) : undefined;
  const intakeByline = intake && mcpByline(intake, false);
  // A room link opens the scope first, so the draft the agent brought is reachable from there too.
  const waiting = creator ? waitingIntake(plan) : undefined;
  const trigger = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const boardLink = useRef<HTMLAnchorElement>(null);
  const editing = useIsMutating({ mutationKey: ["plan-editor", workspaceId, plan.projectId, plan.id] }) > 0;
  const projectPath = `/w/${workspaceId}/p/${plan.projectId}`;
  const published = plan.status === "published";
  const open = (next: Action, from: HTMLElement) => {
    trigger.current = from;
    setNotice("");
    setAction(next);
  };
  const restoring = useRef(false);
  const close = () => {
    restoring.current = true;
    setAction(null);
  };
  // Focus moves back only after the modal dialog left the page: while it is open, the rest is inert.
  useEffect(() => {
    if (action || !restoring.current) return;
    restoring.current = false;
    const from = trigger.current;
    if (from?.isConnected) from.focus();
    else (boardLink.current ?? heading.current)?.focus();
  }, [action]);

  return (
    // From 1024px the room is as tall as the screen under the top bar, and the plan and the
    // conversation scroll on their own. Under 1024px the page scrolls, and a switch picks one.
    <div className="flex min-h-full flex-col lg:h-[calc(100dvh-58px)] lg:min-h-0">
      {creator && <div className="shrink-0 px-4 pt-3 lg:hidden">
        <ViewSwitch label="Planning view" value={panel} onChange={setPanel} choices={[
          { value: "scope", label: "Scope", panel: "plan-scope" },
          { value: "conversation", label: "Conversation", panel: "plan-conversation" },
        ]} />
      </div>}
      <div className={`grid flex-1 lg:min-h-0 lg:grid-rows-[minmax(0,1fr)] ${creator ? "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : ""}`}>
        <section id="plan-scope" aria-label="Plan scope" className={`min-w-0 lg:min-h-0 lg:overflow-y-auto ${creator ? "" : "mx-auto w-full max-w-[920px] bg-card md:border-x"} ${!creator || panel === "scope" ? "block" : "hidden lg:block"}`}>
          <div className="px-4 pt-5 pb-5 md:px-7 md:pt-6">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <Link to={`${projectPath}/planning`} className="inline-flex min-h-8 items-center gap-1.5 rounded-md text-sm font-medium text-muted-foreground hover:text-foreground">
                <ArrowLeft size={14} aria-hidden="true" /> Your plans
              </Link>
              <p className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                <Folder size={14} className="shrink-0" aria-hidden="true" /> <span className="wrap-anywhere">{projectName}</span>
              </p>
            </div>
            <h1 ref={heading} tabIndex={-1} className="font-display mt-3 mb-3 text-[26px] leading-[1.2] font-bold text-balance wrap-anywhere md:text-[30px]">{plan.title}</h1>
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill published={published} />
              <RevisionFact revision={plan.revision} />
              {!creator && <Fact plain>View only</Fact>}
              {plan.visibility === "private" && <Fact plain>Private to you</Fact>}
              {!!plan.phases?.length && <Fact plain>{plan.phases.length} {plan.phases.length === 1 ? "phase" : "phases"}</Fact>}
              <div className="ml-auto"><PlanShareMenu workspaceId={workspaceId} projectName={projectName} plan={plan} creator={creator} /></div>
            </div>
            {intakeByline && <p className="mt-3 text-sm wrap-anywhere text-muted-foreground">{intakeByline}</p>}
            {waiting && <ProposalCard plan={plan} proposal={waiting.proposal} className="mt-4" detail={`${waiting.proposal.draft.tasks.length} proposed ${waiting.proposal.draft.tasks.length === 1 ? "task" : "tasks"}. ${plan.visibility === "private" ? "Applying keeps the plan private." : "Applying updates the shared scope."}`}
              onReview={(from) => open({ kind: "proposal", turn: waiting }, from)} />}
            {creator && plan.visibility === "private" && <button type="button" className="btn-quiet mt-4" onClick={(event) => open({ kind: "share" }, event.currentTarget)}>Review and share scope</button>}
            {published ? (
              <div className="mt-4 flex flex-col gap-2.5 rounded-lg border bg-card px-[18px] py-4">
                <p role="status" className="flex items-center gap-2 font-medium">
                  <i aria-hidden className="size-2 shrink-0 rounded-full bg-success" />
                  Revision {plan.revision} added {plan.cardIds.length} {plan.cardIds.length === 1 ? "card" : "cards"} to To do.
                </p>
                {plan.cardIds.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {plan.cardIds.map((id) => (
                      <Link key={id} className="inline-flex min-h-7 items-center rounded-sm bg-muted px-2 font-mono text-xs font-medium text-primary hover:underline" to={`/w/${workspaceId}/cards/${id}`}>Card #{id}</Link>
                    ))}
                  </div>
                )}
                <div>
                  <Link ref={boardLink} className="btn-primary h-8 px-3.5 text-[13px]" to={projectPath}>Open board <ArrowRight size={14} aria-hidden="true" /></Link>
                </div>
              </div>
            ) : creator && (
              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                <button type="button" className="btn-primary" disabled={!plan.tasks.length} onClick={(event) => open({ kind: "publish" }, event.currentTarget)}>
                  Move to Development <ArrowRight size={16} aria-hidden="true" />
                </button>
                <button type="button" className="btn-quiet" onClick={(event) => open({ kind: "scope" }, event.currentTarget)}>
                  <Pencil size={15} aria-hidden="true" /> Edit scope
                </button>
              </div>
            )}
            <Overview plan={plan} reader={!creator} />
            {notice && <p role="status" className="mt-4 text-sm text-primary">{notice}</p>}
          </div>
          <PlanTaskViews plan={plan} proposedTasks={waiting?.proposal.draft.tasks.length}
            onOpen={(task, from) => open({ kind: "task", task }, from)}
            onAdd={(from) => open({ kind: "add", key: crypto.randomUUID() }, from)} />
        </section>
        {creator && <div id="plan-conversation" className={`min-w-0 border-border lg:min-h-0 lg:overflow-hidden lg:border-l ${panel === "conversation" ? "block" : "hidden lg:block"}`}>
          <PlanConversation plan={plan} workspaceId={workspaceId} onUpdated={onUpdated} agent={agent} onAgentChange={setAgent} mobileOpen={panel === "conversation"}
            onReview={(turn, from) => open({ kind: "proposal", turn }, from)} />
        </div>}
      </div>
      {creator && (action?.kind === "scope" || action?.kind === "add") && (
        <Dialog title={action.kind === "scope" ? "Edit scope" : "Add task"} wide form dismissible={!savingScope} onClose={close}>
          <ScopeEditor plan={plan} workspaceId={workspaceId} target={action.kind === "scope" ? { kind: "scope" } : { kind: "task", key: action.key, adding: true }}
            onReload={props.onReload} onSaving={setSavingScope} onCancel={close} onSaved={(updated) => {
              onUpdated(updated);
              setNotice(`${action.kind === "scope" ? "Scope saved" : "Task added"} in revision ${updated.revision}.`);
              close();
            }}
          />
        </Dialog>
      )}
      {action?.kind === "task" && (
        <PlanTaskDialog plan={plan} workspaceId={workspaceId} selected={action.task} busy={editing} agent={agent} onAgentChange={setAgent} onRelated={(task) => setAction({ kind: "task", task })}
          onUpdated={onUpdated} onReload={props.onReload} onClose={close} onRemoved={(updated) => {
            onUpdated(updated);
            setNotice(`Task removed in revision ${updated.revision}.`);
            close();
          }} />
      )}
      {creator && action?.kind === "publish" && (
        <PublishPlanDialog plan={plan} workspaceId={workspaceId} projectName={projectName} onClose={close} onReload={props.onReload}
          onPublished={(updated) => { onUpdated(updated); close(); }} />
      )}
      {creator && action?.kind === "proposal" && <ProposalDialog plan={plan} proposal={action.turn.proposal} byline={mcpByline(action.turn, true)}
        summary={proposalSummary(plan, action.turn)} workspaceId={workspaceId}
        projectName={projectName} onReload={props.onReload} onClose={close} onSaved={(updated) => {
          onUpdated(updated);
          setNotice(`Proposal applied to revision ${updated.revision}.${updated.visibility === "private" ? " The scope is still private to you." : ""}`);
          setPanel("scope");
          trigger.current = null;
          close();
        }} />}
      {creator && action?.kind === "share" && <ShareScopeDialog plan={plan} workspaceId={workspaceId} projectName={projectName}
        onReload={props.onReload} onClose={close} onSaved={(updated) => {
          onUpdated(updated); setNotice(`Scope shared with readers of ${projectName}.`); close();
        }} />}
    </div>
  );
}

function PlanRoom({ workspaceId, projectId, id }: { workspaceId: number; projectId: number; id: number }) {
  const client = useQueryClient();
  const key = ["plan", workspaceId, projectId, id] as const;
  const projects = useQuery({ queryKey: ["projects", workspaceId], queryFn: () => api.projects(workspaceId) });
  const project = projects.data?.find((one) => one.id === projectId);
  const room = useQuery({ queryKey: key, queryFn: () => api.plan(workspaceId, projectId, id), refetchInterval: REFRESH_MS });
  const error = room.error ?? projects.error;
  const unavailable = accessUnavailable(room.error) || accessUnavailable(projects.error) || (!!projects.data && !project);
  const retry = () => { void room.refetch(); if (projects.error) void projects.refetch(); };
  function update(updated: Plan) {
    void client.cancelQueries({ queryKey: key, exact: true });
    client.setQueryData<Plan>(key, (old) => old && (
      old.revision > updated.revision || (old.status === "published" && updated.status === "draft") ||
      (old.revision === updated.revision && old.updatedAt > updated.updatedAt)
    ) ? old : updated);
    void client.invalidateQueries({ queryKey: key, exact: true });
    void client.invalidateQueries({ queryKey: ["plans", workspaceId] });
    if (updated.status === "published") void client.invalidateQueries({ queryKey: ["cards", workspaceId, projectId] });
  }
  return (
    <Shell workspaceId={workspaceId} projectId={projectId} planning>
      {unavailable ? (
        <div className="space-y-3 px-4 pt-5 pb-8 md:px-8 md:pt-7">
          <h1 className="font-display text-[26px] leading-[1.2] font-bold text-balance md:text-[30px]">Plan unavailable</h1>
          <p className="text-muted-foreground">This plan could not be opened in this project.</p>
          <div className="flex flex-wrap items-center gap-2">
            {project && !projects.error && <Link to={`/w/${workspaceId}/p/${projectId}/planning`} className="btn-quiet">Back to your plans</Link>}
            <Link to="/" className={project && !projects.error ? "btn-text" : "btn-quiet"}>Back to Home</Link>
          </div>
        </div>
      ) : (
        <>
          {error && <div className="flex flex-wrap items-center gap-3 border-b px-4 py-2 md:px-7">
            <p role="alert" className="error-text">Could not refresh this plan. {error.message}</p>
            <button type="button" className="btn-quiet h-8 px-3.5 text-[13px]" onClick={retry}>Retry</button>
          </div>}
          {room.data && project ? <RoomContent key={room.data.access} plan={room.data} workspaceId={workspaceId} projectName={project.name} onReload={retry} onUpdated={update} /> :
            !error && <p role="status" className="px-4 pt-5 text-muted-foreground md:px-8 md:pt-7">Loading.</p>}
        </>
      )}
    </Shell>
  );
}

export function PlanRoomPage() {
  const { w, p, id } = useParams();
  return <PlanRoom key={`${w}/${p}/${id}`} workspaceId={Number(w)} projectId={Number(p)} id={Number(id)} />;
}
