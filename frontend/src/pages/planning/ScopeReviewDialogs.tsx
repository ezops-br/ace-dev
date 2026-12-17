import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, type Plan, type PlanDraft, type PlanProposal } from "../../api";
import { Dialog } from "../../components/Dialog";
import { PhaseFields, TaskGraphFields } from "./GraphFields";
import { proposalScope, releaseRemovedPhases } from "./planGraph";
import { ScopeMarkdown } from "./ScopeMarkdown";
import type { CreatorPlan } from "./planRequests";

type ReviewProps = {
  plan: CreatorPlan; workspaceId: number; projectName: string;
  onClose: () => void; onReload: () => void; onSaved: (plan: Plan) => void;
};

function DraftPreview({ draft }: { draft: PlanDraft }) {
  return (
    <div className="space-y-3 rounded-lg border bg-surface-sunken p-3 text-sm">
      <div><h3 className="font-semibold">Plan title</h3><p className="wrap-anywhere">{draft.title}</p></div>
      <div><h3 className="font-semibold">Overview</h3><ScopeMarkdown text={draft.overview || "No overview."} /></div>
      <div><h3 className="font-semibold">Assumptions</h3>{draft.assumptions.length ?
        <ul className="list-disc pl-5">{draft.assumptions.map((line, i) => <li key={i} className="whitespace-pre-wrap wrap-anywhere">{line}</li>)}</ul> :
        <p>No assumptions recorded.</p>}</div>
      {!!draft.phases?.length && <div><h3 className="font-semibold">Phases</h3>
        <ol className="list-decimal pl-5">{draft.phases.map((phase) => <li key={phase.id} className="wrap-anywhere">{phase.label}</li>)}</ol>
      </div>}
      <div><h3 className="font-semibold">Tasks ({draft.tasks.length})</h3>
        {draft.tasks.length ? <ol className="list-decimal space-y-2 pl-5">{draft.tasks.map((task) => (
          <li key={task.key}><span className="font-medium wrap-anywhere">{task.title}</span><ScopeMarkdown text={task.description} />
            {!!draft.phases?.length && <p className="mt-1 text-xs wrap-anywhere">Phase · {draft.phases.find((phase) => phase.id === task.phaseId)?.label ?? "Unphased"}</p>}
            {task.dependsOn !== undefined && <p className="text-xs wrap-anywhere">Comes after · {draft.tasks.filter((one) => task.dependsOn?.includes(one.key)).map((one) => one.title).join(", ") || "None"}</p>}
          </li>
        ))}</ol> : <p>No tasks.</p>}
      </div>
    </div>
  );
}

export function ProposalDialog(props: ReviewProps & { proposal: PlanProposal; byline?: string; summary?: string }) {
  const { plan, proposal } = props;
  const top = useRef<HTMLParagraphElement>(null);
  // With no field to start in, the browser would focus Close at the bottom and scroll past the summary.
  useEffect(() => { requestAnimationFrame(() => top.current?.focus()); }, []);
  const apply = useMutation({ mutationFn: () => api.savePlan(props.workspaceId, plan.projectId, plan.id, proposal.revision, proposal.draft) });
  const stale = plan.revision !== proposal.revision || (apply.error instanceof ApiError && apply.error.status === 409);
  const shared = plan.visibility === "project";
  const task = proposal.draft.tasks.find((one) => one.key === proposal.taskKey);
  const preview = proposal.revision === plan.revision ? proposalScope(proposal.draft, plan) : proposal.draft;
  const savedTask = !stale && plan.tasks.find((one) => one.key === proposal.taskKey);
  const proposedTask = preview.tasks.find((one) => one.key === proposal.taskKey);
  const changes: string[] = [];
  if (savedTask && proposedTask) {
    if ((savedTask.phaseId ?? null) !== (proposedTask.phaseId ?? null)) {
      changes.push(`Phase changes from ${plan.phases?.find((p) => p.id === savedTask.phaseId)?.label ?? "Unphased"} to ${preview.phases?.find((p) => p.id === proposedTask.phaseId)?.label ?? "Unphased"}.`);
    }
    for (const group of [
      { label: "Added prerequisites", tasks: preview.tasks.filter((one) => proposedTask.dependsOn?.includes(one.key) && !savedTask.dependsOn?.includes(one.key)) },
      { label: "Removed prerequisites", tasks: plan.tasks.filter((one) => savedTask.dependsOn?.includes(one.key) && !proposedTask.dependsOn?.includes(one.key)) },
    ]) if (group.tasks.length) changes.push(`${group.label} · ${group.tasks.map((one) => one.title).join(", ")}`);
  }
  return (
    <Dialog title="Review private proposal" wide form dismissible={!apply.isPending} onClose={props.onClose}>
      <p ref={top} tabIndex={-1} className="mb-1 text-sm font-medium wrap-anywhere focus:outline-none">{plan.title} · Based on revision {proposal.revision}</p>
      {props.byline && <p className="mb-1 text-sm wrap-anywhere text-muted-foreground">{props.byline}</p>}
      <p className="mb-2 text-sm font-medium wrap-anywhere">{task ? `Refinement for “${task.title}”` : "Proposed scope"}</p>
      {props.summary && <section aria-label="Proposal summary" className="my-3 rounded-lg border px-3.5 py-3 text-sm">
        <h3 className="font-semibold">Summary and open questions</h3>
        <ScopeMarkdown text={props.summary} />
        <p className="mt-2 text-[13px] text-muted-foreground">Only you see this summary. Applying or sharing the scope does not share it.</p>
      </section>}
      {changes.length > 0 && <div className="my-3 space-y-1.5 rounded-lg bg-surface-sunken px-3.5 py-3 text-sm">
        {changes.map((line) => <p key={line} className="wrap-anywhere">{line}</p>)}
      </div>}
      <p className="mb-4 text-sm text-muted-foreground">
        {shared ? `Applying these fields updates the scope visible to people who can read the board for ${props.projectName}.` :
          "Applying these fields updates your private scope."}
      </p>
      <DraftPreview draft={preview} />
      {plan.status === "published" ? <p role="status" className="mt-3 text-sm">Revision {plan.revision} is published. Its scope is read-only.</p> :
        stale ? <p role="alert" className="error-text mt-3">This proposal is for an earlier revision. Review revision {plan.revision} before requesting another proposal.</p> :
        apply.error && <p role="alert" className="error-text mt-3">{apply.error.message}</p>}
      <div className="dialog-footer flex-wrap">
        <button type="button" className="btn-text" disabled={apply.isPending} onClick={props.onClose}>Close</button>
        <button type="button" className="btn-primary" disabled={stale || plan.status === "published" || apply.isPending}
          onClick={() => apply.mutate(undefined, { onSuccess: props.onSaved, onError: props.onReload })}>
          {apply.isPending ? "Applying..." : shared ? "Apply to shared scope" : "Apply to private scope"}
        </button>
      </div>
    </Dialog>
  );
}

export function ShareScopeDialog(props: ReviewProps) {
  const { plan } = props;
  const [base, setBase] = useState(plan);
  const [brief, setBrief] = useState(base.brief);
  const [title, setTitle] = useState(base.title);
  const [overview, setOverview] = useState(base.overview);
  const [assumptions, setAssumptions] = useState(base.assumptions.join("\n"));
  const [tasks, setTasks] = useState(base.tasks);
  const [phases, setPhases] = useState(base.phases ?? []);
  const frozen = plan.status === "published";
  const share = useMutation({
    mutationFn: () => api.sharePlan(props.workspaceId, plan.projectId, plan.id, base.revision, brief, {
      title, overview, tasks, phases: base.phases !== undefined || phases.length > 0 ? phases : undefined,
      assumptions: assumptions === base.assumptions.join("\n") ? base.assumptions : assumptions.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
    }),
  });
  const stale = base.revision !== plan.revision || base.status !== plan.status || (share.error instanceof ApiError && share.error.status === 409);
  const readOnly = frozen || share.isPending;
  const blocked = share.isPending || stale || plan.visibility === "project" || !brief.trim() || !title.trim() ||
    phases.some((phase) => !phase.label.trim()) || tasks.some((task) => !task.title.trim());
  function reviewLatest() {
    // A previously private plan is only ever shared with fields the creator has seen.
    setTitle(plan.title);
    setOverview(plan.overview);
    setAssumptions(plan.assumptions.join("\n"));
    setTasks(plan.tasks);
    setPhases(plan.phases ?? []);
    setBase(plan);
    share.reset();
    props.onReload();
  }
  return (
    <Dialog title="Review and share scope" wide form dismissible={!share.isPending} onClose={props.onClose}>
      <p className="mb-4 text-sm text-muted-foreground">
        People who can read the board for <strong>{props.projectName}</strong> will see the brief and every scope field below. Your conversations stay private.
        {frozen && " The published scope is fixed. You can revise the project brief before sharing."}
      </p>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!blocked) share.mutate(undefined, { onSuccess: props.onSaved, onError: props.onReload });
      }}>
        <label className="label" htmlFor="share-brief">Project brief</label>
        <textarea id="share-brief" className="field h-auto resize-y py-2.5" autoFocus rows={3} value={brief} readOnly={share.isPending} onChange={(e) => setBrief(e.target.value)} />
        <label className="label mt-3" htmlFor="share-title">Plan title</label>
        <input id="share-title" className="field" value={title} readOnly={readOnly} onChange={(e) => setTitle(e.target.value)} />
        <label className="label mt-3" htmlFor="share-overview">Overview</label>
        <textarea id="share-overview" className="field h-auto resize-y py-2.5" rows={3} value={overview} readOnly={readOnly} onChange={(e) => setOverview(e.target.value)} />
        <label className="label mt-3" htmlFor="share-assumptions">Assumptions (one per line)</label>
        <textarea id="share-assumptions" className="field h-auto resize-y py-2.5" rows={2} value={assumptions} readOnly={readOnly} onChange={(e) => setAssumptions(e.target.value)} />
        {frozen ? phases.length > 0 && <div className="mt-4 text-sm"><h3 className="font-semibold">Phases</h3>
          <ol className="list-decimal pl-5">{phases.map((phase) => <li key={phase.id} className="wrap-anywhere">{phase.label}</li>)}</ol></div> :
          <PhaseFields phases={phases} tasks={tasks} disabled={share.isPending} onChange={(next) => {
            setPhases(next); setTasks(releaseRemovedPhases(tasks, next));
          }} />}
        <h3 className="mt-4 text-sm font-semibold">Tasks ({tasks.length})</h3>
        {tasks.map((task, i) => (
          <fieldset key={task.key} className="mt-2 space-y-2 rounded-lg border bg-surface-sunken p-3">
            <label className="block text-sm font-medium">Task {i + 1} title
              <input className="field mt-1" value={task.title} readOnly={readOnly} onChange={(e) => setTasks(tasks.map((one) => one.key === task.key ? { ...one, title: e.target.value } : one))} />
            </label>
            <label className="block text-sm font-medium">Task {i + 1} description
              <textarea className="field mt-1 h-auto resize-y py-2.5" rows={2} value={task.description} readOnly={readOnly} onChange={(e) => setTasks(tasks.map((one) => one.key === task.key ? { ...one, description: e.target.value } : one))} />
            </label>
            {frozen ? <>
              {phases.length > 0 && <p className="text-sm wrap-anywhere">Phase · {phases.find((one) => one.id === task.phaseId)?.label ?? "Unphased"}</p>}
              {!!task.dependsOn?.length && <p className="text-sm wrap-anywhere">Comes after · {tasks.filter((one) => task.dependsOn?.includes(one.key)).map((one) => one.title).join(", ")}</p>}
            </> : <TaskGraphFields taskKey={task.key} tasks={tasks} phases={phases} phaseId={task.phaseId ?? null} dependsOn={task.dependsOn ?? []} disabled={share.isPending}
              onPhase={(phaseId) => setTasks(tasks.map((one) => one.key === task.key ? { ...one, phaseId } : one))}
              onDependencies={(dependsOn) => setTasks(tasks.map((one) => one.key === task.key ? { ...one, dependsOn } : one))} />}
          </fieldset>
        ))}
        {plan.visibility === "project" ? <p role="status" className="mt-3 text-sm">The scope is already shared.</p> : stale ? (
          <div className="mt-3 rounded-lg border bg-surface-sunken p-3 text-sm">
            <p role="alert">The scope changed. Your reviewed fields are still above. Reloading replaces those fields and keeps your project brief.</p>
            <button className="btn-quiet mt-2" type="button" onClick={reviewLatest}>Load revision {plan.revision} for review</button>
          </div>
        ) : share.error && <p role="alert" className="error-text mt-3">{share.error.message}</p>}
        <div className="dialog-footer">
          <button type="button" className="btn-text" disabled={share.isPending} onClick={props.onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={blocked}>{share.isPending ? "Sharing..." : "Share reviewed scope"}</button>
        </div>
      </form>
    </Dialog>
  );
}
