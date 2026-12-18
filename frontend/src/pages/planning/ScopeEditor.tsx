import { useMutation } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { ApiError, api, type Plan, type PlanDraft, type PlanPhase } from "../../api";
import { PhaseFields, TaskGraphFields } from "./GraphFields";
import { downstreamTasks, releaseRemovedPhases } from "./planGraph";

type Target = { kind: "scope" } | { kind: "task"; key: string; adding?: boolean };

function fields(plan: Plan, target: Target) {
  const phases = plan.phases ?? [];
  if (target.kind === "scope") {
    return { title: plan.title, body: plan.overview, assumptions: plan.assumptions.join("\n"), phases, phaseId: null, dependsOn: [] as string[] };
  }
  const task = plan.tasks.find((one) => one.key === target.key);
  return { title: task?.title ?? "", body: task?.description ?? "", assumptions: "", phases,
    phaseId: task?.phaseId ?? null, dependsOn: task?.dependsOn ?? [] };
}

function samePhases(a: PlanPhase[], b: PlanPhase[]) {
  return a.length === b.length && a.every((phase, i) => phase.id === b[i].id && phase.label === b[i].label);
}

function mergePhases(base: PlanPhase[], edits: PlanPhase[], latest: PlanPhase[]) {
  if (samePhases(base, edits)) return latest;
  const before = new Map(base.map((phase) => [phase.id, phase]));
  const current = new Map(latest.map((phase) => [phase.id, phase]));
  const merged = edits.flatMap((phase) => {
    const original = before.get(phase.id);
    if (!original || phase.label !== original.label) return [phase];
    const saved = current.get(phase.id);
    return saved ? [saved] : [];
  });
  const editIds = new Set(edits.map((phase) => phase.id));
  const addedByOthers = latest.filter((phase) => !before.has(phase.id) && !editIds.has(phase.id));
  const localOrder = edits.filter((phase) => before.has(phase.id)).map((phase) => phase.id);
  const baseOrder = base.filter((phase) => editIds.has(phase.id)).map((phase) => phase.id);
  if (!sameKeys(localOrder, baseOrder)) return [...merged, ...addedByOthers];
  // A local rename or addition should preserve a concurrent reorder of the saved phases.
  const byId = new Map([...merged, ...addedByOthers].map((phase) => [phase.id, phase]));
  const ordered = latest.flatMap((phase) => byId.has(phase.id) ? [byId.get(phase.id)!] : []);
  for (const [i, phase] of merged.entries()) {
    if (ordered.some((one) => one.id === phase.id)) continue;
    const next = merged.slice(i + 1).find((one) => ordered.some((item) => item.id === one.id));
    const at = next ? ordered.findIndex((one) => one.id === next.id) : ordered.length;
    ordered.splice(at, 0, phase);
  }
  return ordered;
}

const sameKeys = (a: string[], b: string[]) => a.length === b.length && a.every((key, i) => key === b[i]);

export function ScopeEditor(props: {
  workspaceId: number;
  plan: Plan;
  target: Target;
  onReload: () => void;
  onSaved: (plan: Plan) => void;
  onCancel: () => void;
  /** Tells the dialog around the editor when a save runs, so it can stay open. */
  onSaving: (saving: boolean) => void;
}) {
  const { plan, target, onSaving } = props;
  // The editor belongs to the revision the person opened, including its original task order.
  const [base, setBase] = useState(plan);
  const [values, setValues] = useState(() => fields(plan, target));
  const original = fields(base, target);
  const latest = fields(plan, target);
  const changed = values.title !== original.title || values.body !== original.body || values.assumptions !== original.assumptions ||
    !samePhases(values.phases, original.phases) || values.phaseId !== original.phaseId || !sameKeys(values.dependsOn, original.dependsOn);
  const save = useMutation({
    mutationKey: ["plan-editor", props.workspaceId, plan.projectId, plan.id],
    mutationFn: (draft: PlanDraft) => api.savePlan(props.workspaceId, plan.projectId, plan.id, base.revision, draft),
  });
  useEffect(() => onSaving(save.isPending), [save.isPending, onSaving]);
  const conflict = save.error instanceof ApiError && save.error.status === 409;
  const newer = plan.revision !== base.revision;
  const published = plan.status === "published";
  const removed = target.kind === "task" && !target.adding && !plan.tasks.some((task) => task.key === target.key);
  const downstream = target.kind === "task" ? downstreamTasks(base.tasks, target.key) : new Set<string>();
  const invalidGraph = target.kind === "task" && (
    (values.phaseId !== null && !base.phases?.some((phase) => phase.id === values.phaseId)) ||
    values.dependsOn.some((key) => downstream.has(key) || !base.tasks.some((task) => task.key === key))
  );
  const blocked = published || newer || conflict || save.isPending || !changed || !values.title.trim() ||
    values.phases.some((phase) => !phase.label.trim()) || invalidGraph;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (blocked) return;
    const draft: PlanDraft = { title: base.title, overview: base.overview, assumptions: base.assumptions, tasks: base.tasks, phases: base.phases };
    if (target.kind === "scope") {
      draft.title = values.title.trim();
      draft.overview = values.body;
      if (values.assumptions !== original.assumptions) {
        draft.assumptions = values.assumptions.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      }
      if (!samePhases(values.phases, original.phases)) {
        draft.phases = values.phases.map((phase) => ({ ...phase, label: phase.label.trim() }));
        draft.tasks = releaseRemovedPhases(base.tasks, draft.phases);
      }
    } else {
      const existing = base.tasks.find((task) => task.key === target.key);
      const edited = { ...existing, key: target.key, title: values.title.trim(), description: values.body };
      if (values.phaseId !== original.phaseId) edited.phaseId = values.phaseId;
      if (!sameKeys(values.dependsOn, original.dependsOn)) edited.dependsOn = values.dependsOn;
      draft.tasks = base.tasks.some((task) => task.key === target.key)
        ? base.tasks.map((task) => task.key === target.key ? edited : task)
        : [...base.tasks, edited];
    }
    save.mutate(draft, {
      onSuccess: props.onSaved,
      onError: (error) => {
        if (error instanceof ApiError && error.status === 409) props.onReload();
      },
    });
  }

  function keepEdits() {
    // Adopt untouched fields from the server. Rebuild the write from its complete, latest scope.
    setValues({
      title: values.title === original.title ? latest.title : values.title,
      body: values.body === original.body ? latest.body : values.body,
      assumptions: values.assumptions === original.assumptions ? latest.assumptions : values.assumptions,
      phases: mergePhases(original.phases, values.phases, latest.phases),
      phaseId: values.phaseId === original.phaseId ? latest.phaseId : values.phaseId,
      dependsOn: [...latest.dependsOn.filter((key) => !original.dependsOn.includes(key) || values.dependsOn.includes(key)),
        ...values.dependsOn.filter((key) => !original.dependsOn.includes(key) && !latest.dependsOn.includes(key))],
    });
    setBase(plan);
    save.reset();
  }

  return (
    <form onSubmit={submit}>
      <p className="mb-4 text-sm text-muted-foreground">Editing revision {base.revision}</p>
      <label className="label" htmlFor="scope-edit-title">{target.kind === "scope" ? "Plan title" : "Task title"}</label>
      <input id="scope-edit-title" className="field" autoFocus required value={values.title} readOnly={save.isPending}
        onChange={(event) => setValues({ ...values, title: event.target.value })} />
      <label className="label mt-4" htmlFor="scope-edit-body">{target.kind === "scope" ? "Overview" : "Description"}</label>
      <textarea id="scope-edit-body" className="field block h-auto resize-y py-2.5" rows={5} value={values.body} readOnly={save.isPending}
        onChange={(event) => setValues({ ...values, body: event.target.value })} />
      {target.kind === "scope" && (
        <>
          <label className="label mt-4" htmlFor="scope-assumptions">Assumptions <span className="font-normal text-muted-foreground">(one per line)</span></label>
          <textarea id="scope-assumptions" className="field block h-auto resize-y py-2.5" rows={3} value={values.assumptions} readOnly={save.isPending}
            onChange={(event) => setValues({ ...values, assumptions: event.target.value })} />
          <PhaseFields phases={values.phases} tasks={base.tasks} disabled={save.isPending} onChange={(phases) => setValues({ ...values, phases })} />
        </>
      )}
      {target.kind === "task" && <TaskGraphFields taskKey={target.key} tasks={base.tasks} phases={base.phases ?? []}
        phaseId={values.phaseId} dependsOn={values.dependsOn} disabled={save.isPending}
        onPhase={(phaseId) => setValues({ ...values, phaseId })} onDependencies={(dependsOn) => setValues({ ...values, dependsOn })} />}
      {invalidGraph && <p role="alert" className="error-text mt-2">Choose a current phase and remove missing or circular prerequisites before saving.</p>}
      {(newer || conflict || published) && (
        <div className="mt-4 space-y-2 rounded-lg border bg-surface-sunken p-3 text-sm">
          <p role="alert" className="font-medium">
            {published ? `Revision ${plan.revision} was published. Your edits are available here to copy.`
              : newer ? `Revision ${plan.revision} is newer. Your edits are still in the fields above.`
              : "The saved scope changed. Reload the latest revision to compare your edits."}
          </p>
          {newer && (
            removed ? <p>This task was removed from the latest scope.</p> : (
              <details open>
                <summary className="w-fit cursor-pointer rounded-sm py-1 font-medium">Saved in revision {plan.revision}</summary>
                {target.kind === "task" && target.adding && !latest.title ? <p className="mt-1">Your new task has not been added.</p> : (
                  <div className="mt-1 max-h-44 space-y-1.5 overflow-auto rounded-lg border bg-card p-2.5">
                    <p className="font-medium wrap-anywhere">{latest.title}</p>
                    <p className="whitespace-pre-wrap wrap-anywhere">{latest.body}</p>
                    {latest.assumptions && <p className="whitespace-pre-wrap wrap-anywhere">Assumptions{"\n"}{latest.assumptions}</p>}
                    {target.kind === "scope" && latest.phases.length > 0 && <p>Phases · {latest.phases.map((phase) => phase.label).join(", ")}</p>}
                    {target.kind === "task" && <p>Phase · {latest.phases.find((phase) => phase.id === latest.phaseId)?.label ?? "Unphased"}<br />
                      Prerequisites · {plan.tasks.filter((task) => latest.dependsOn.includes(task.key)).map((task) => task.title).join(", ") || "None"}</p>}
                  </div>
                )}
              </details>
            )
          )}
          {!published && !newer && <button type="button" className="btn-quiet" onClick={props.onReload}>Reload latest revision</button>}
          {!published && newer && !removed && <button type="button" className="btn-quiet" onClick={keepEdits}>Keep my edits for revision {plan.revision}</button>}
        </div>
      )}
      {save.error && !conflict && <p role="alert" className="error-text mt-3">{save.error.message}</p>}
      <div className="dialog-footer">
        <button type="button" className="btn-text" disabled={save.isPending} onClick={props.onCancel}>Cancel</button>
        <button type="submit" className="btn-primary" disabled={blocked}>{save.isPending ? "Saving..." : "Save changes"}</button>
      </div>
    </form>
  );
}
