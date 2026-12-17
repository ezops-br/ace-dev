import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useId } from "react";
import type { PlanPhase, PlanTask } from "../../api";
import { downstreamTasks } from "./planGraph";

export function PhaseFields({ phases, tasks, disabled, onChange }: {
  phases: PlanPhase[]; tasks: PlanTask[]; disabled: boolean; onChange: (phases: PlanPhase[]) => void;
}) {
  function move(index: number, offset: number) {
    const next = [...phases];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    onChange(next);
  }
  return <fieldset disabled={disabled} className="mt-4 min-w-0 space-y-2">
    <legend className="label mb-1">Phases</legend>
    {phases.map((phase, index) => {
      const count = tasks.filter((task) => task.phaseId === phase.id).length;
      return <div key={phase.id} className="flex min-w-0 flex-wrap items-center gap-1">
        <label className="min-w-32 flex-1"><span className="sr-only">Phase {index + 1} name</span>
          <input className="field" value={phase.label} required placeholder="Phase name"
            onChange={(e) => onChange(phases.map((one) => one.id === phase.id ? { ...one, label: e.target.value } : one))} />
        </label>
        <button type="button" className="btn-text size-9 shrink-0 p-0" disabled={index === 0} aria-label={`Move phase ${index + 1} up`} onClick={() => move(index, -1)}><ArrowUp size={15} /></button>
        <button type="button" className="btn-text size-9 shrink-0 p-0" disabled={index === phases.length - 1} aria-label={`Move phase ${index + 1} down`} onClick={() => move(index, 1)}><ArrowDown size={15} /></button>
        <button type="button" className="btn-text size-9 shrink-0 p-0" aria-label={`Remove phase ${index + 1}`} title={count ? `Move ${count} assigned tasks to Unphased on save` : "Remove phase"}
          onClick={() => onChange(phases.filter((one) => one.id !== phase.id))}><X size={16} /></button>
      </div>;
    })}
    {phases.some((phase) => tasks.some((task) => task.phaseId === phase.id)) &&
      <p className="text-xs text-muted-foreground">Removing a phase moves its tasks to Unphased when you save.</p>}
    <button type="button" className="btn-quiet" onClick={() => onChange([...phases, { id: crypto.randomUUID(), label: "" }])}>
      <Plus size={14} aria-hidden="true" /> Add phase
    </button>
  </fieldset>;
}

export function TaskGraphFields({ taskKey, tasks, phases, phaseId, dependsOn, disabled, onPhase, onDependencies }: {
  taskKey: string; tasks: PlanTask[]; phases: PlanPhase[]; phaseId: string | null; dependsOn: string[]; disabled: boolean;
  onPhase: (id: string | null) => void; onDependencies: (keys: string[]) => void;
}) {
  const id = useId();
  const downstream = downstreamTasks(tasks, taskKey);
  const present = new Set(tasks.map((task) => task.key));
  const missing = dependsOn.filter((key) => !present.has(key));
  return <>
    {(phases.length > 0 || phaseId) && <div className="mt-4">
      <label className="label" htmlFor={id}>Phase</label>
      <select id={id} className="field" disabled={disabled} value={phaseId ?? ""} onChange={(event) => onPhase(event.target.value || null)}>
        <option value="">Unphased</option>
        {phaseId && !phases.some((phase) => phase.id === phaseId) && <option value={phaseId}>Removed phase · {phaseId}</option>}
        {phases.map((phase) => <option key={phase.id} value={phase.id}>{phase.label}</option>)}
      </select>
    </div>}
    {(tasks.some((task) => task.key !== taskKey) || missing.length > 0) && <fieldset className="mt-4 min-w-0" disabled={disabled}>
      <legend className="label">Prerequisites</legend>
      <div className="max-h-44 space-y-1 overflow-auto rounded-lg border bg-card p-2">
        {tasks.map((task, index) => task.key !== taskKey && <label key={task.key} className="flex min-h-8 items-start gap-2 py-1 text-sm">
          <input type="checkbox" className="mt-1 size-4 shrink-0 accent-primary" checked={dependsOn.includes(task.key)} disabled={downstream.has(task.key) && !dependsOn.includes(task.key)}
            onChange={(e) => onDependencies(e.target.checked ? [...dependsOn, task.key] : dependsOn.filter((key) => key !== task.key))} />
          <span className="min-w-0 wrap-anywhere">Task {index + 1} · {task.title}
            {downstream.has(task.key) && <span className="block text-xs text-muted-foreground">Already depends on this task</span>}
          </span>
        </label>)}
        {missing.map((key) => <label key={key} className="flex min-h-8 items-center gap-2 text-sm wrap-anywhere">
          <input type="checkbox" className="size-4 shrink-0 accent-primary" checked onChange={() => onDependencies(dependsOn.filter((one) => one !== key))} /> Removed task · {key}
        </label>)}
      </div>
    </fieldset>}
  </>;
}
