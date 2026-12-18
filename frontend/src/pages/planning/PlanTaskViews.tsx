import { ChevronRight, Columns3, Expand, List, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Plan } from "../../api";
import { DependencyBoard, phaseColor, type OpenTask } from "./DependencyBoard";
import { ViewSwitch } from "./PlanningControls";
import { afterLabel, dependencyEdges, taskGroups } from "./planGraph";

function FullscreenBoard({ plan, onOpen, onClose }: { plan: Plan; onOpen: OpenTask; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [lines, setLines] = useState(true);
  const edges = dependencyEdges(plan.tasks);
  const titles = new Map(plan.tasks.map((task) => [task.key, task.title]));
  useEffect(() => { dialog.current?.showModal(); closeButton.current?.focus(); }, []);
  return <dialog ref={dialog} aria-label="Board, full screen" onClose={onClose}
    className="m-auto h-dvh max-h-dvh w-screen max-w-full overflow-hidden bg-card text-foreground shadow-xl sm:h-[min(88dvh,900px)] sm:w-[min(96vw,1440px)] sm:rounded-2xl">
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 sm:px-5 sm:py-4">
        <h2 className="min-w-0 basis-full font-display text-xl leading-tight font-bold wrap-anywhere sm:basis-auto">{plan.title}</h2>
        <span className="shrink-0 rounded-sm bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">{plan.tasks.length} {plan.tasks.length === 1 ? "task" : "tasks"}</span>
        {edges.length > 0 && <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium sm:ml-auto">
          <input type="checkbox" role="switch" className="size-4 accent-primary" checked={lines} onChange={(event) => setLines(event.target.checked)} />
          Show dependencies
        </label>}
        <button type="button" ref={closeButton} aria-label="Close full screen" onClick={() => dialog.current?.close()}
          className={`ml-auto flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground ${edges.length ? "sm:ml-0" : ""}`}>
          <X size={18} />
        </button>
      </header>
      {plan.tasks.length === 0 && <p className="px-4 pt-4 text-sm text-muted-foreground">No tasks yet.</p>}
      <DependencyBoard draft={plan} fullscreen showLines={lines && edges.length > 0} onOpen={onOpen} />
      <p className="shrink-0 border-t px-4 py-3 text-[13px] text-muted-foreground sm:px-5" role="status">
        {edges.length ? `${edges.length} ${edges.length === 1 ? "dependency" : "dependencies"} · Arrows point from a prerequisite to the task that follows.` : "No task dependencies recorded."}
      </p>
      {edges.length > 0 && <ul aria-label="Task dependencies" className="sr-only">
        {edges.map(({ from, to }) => <li key={from + to}>{titles.get(to)} comes after {titles.get(from)}.</li>)}
      </ul>}
    </div>
  </dialog>;
}

/** `proposedTasks` counts the tasks of a private draft that waits for review, so an empty saved scope does not look like an empty plan. */
export function PlanTaskViews({ plan, proposedTasks, onOpen, onAdd }: {
  plan: Plan; proposedTasks?: number; onOpen: OpenTask; onAdd: (from: HTMLButtonElement) => void;
}) {
  const preference = `ace:planning:view:${plan.projectId}`;
  const [view, setView] = useState<"list" | "board">(() => {
    try { return localStorage.getItem(preference) === "board" ? "board" : "list"; }
    catch { return "list"; }
  });
  const [full, setFull] = useState(false);
  const fullButton = useRef<HTMLButtonElement>(null);
  const numbers = new Map(plan.tasks.map((task, index) => [task.key, index + 1]));
  const phased = !!plan.phases?.length;
  return <section aria-label="Tasks" className="min-w-0 px-4 pt-2 pb-8 md:px-7">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <h2 className="flex items-center gap-2.5 font-display text-xl leading-tight font-bold">
        Tasks <span className="font-mono text-[13px] font-normal text-muted-foreground">{plan.tasks.length}</span>
      </h2>
      <div className="flex flex-wrap items-center gap-2">
        <ViewSwitch label="Task view" value={view} onChange={(next) => {
          setView(next);
          try { localStorage.setItem(preference, next); } catch { /* The current view works without persistent storage. */ }
        }} choices={[{ value: "list", label: "List", icon: <List size={15} aria-hidden="true" /> }, { value: "board", label: "Board", icon: <Columns3 size={15} aria-hidden="true" /> }]} />
        {view === "board" && <button ref={fullButton} type="button" className="btn-quiet h-9 px-4" onClick={() => setFull(true)}>
          <Expand size={14} aria-hidden="true" /> Full screen
        </button>}
        {plan.status === "draft" && plan.access === "creator" && <button type="button" className="btn-quiet h-9 px-4" onClick={(e) => onAdd(e.currentTarget)}>
          <Plus size={14} aria-hidden="true" /> Add task
        </button>}
      </div>
    </div>
    {plan.tasks.length === 0 && <p className="mb-4 text-sm text-muted-foreground">{proposedTasks ?
      `No tasks saved yet. The private proposal above has ${proposedTasks} ${proposedTasks === 1 ? "task" : "tasks"}. Review it to add them.` :
      `No tasks yet.${plan.access === "creator" ? " Add a task to prepare this revision for Development." : ""}`}</p>}
    {view === "board" ? ((plan.tasks.length > 0 || phased) && <DependencyBoard draft={plan} onOpen={onOpen} />) :
      taskGroups(plan).map((group, index) => {
        const label = group.phase?.label ?? "Unphased";
        return <div key={group.phase?.id ?? ""} className="mt-4 first:mt-0">
          {phased && <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold wrap-anywhere">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: phaseColor(group.phase ? index : null) }} />
            {label}<span className="font-mono text-[13px] font-normal text-muted-foreground">{group.tasks.length}</span>
          </h3>}
          {group.tasks.length ? <ol aria-label={phased ? label + " task list" : "Task list"} className="space-y-2">
            {group.tasks.map((task) => {
              const after = afterLabel(plan.tasks, task);
              return <li key={task.key}>
                <button type="button" onClick={(e) => onOpen(task, e.currentTarget)}
                  className={`flex w-full items-center gap-3 rounded-lg border px-3.5 py-3 text-left hover:border-border-strong ${plan.access === "reader" ? "bg-background" : "bg-card"}`}>
                  <span className="w-[52px] shrink-0 font-mono text-[13px] text-muted-foreground">Task {numbers.get(task.key)}</span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-3">
                    <span className="min-w-0 flex-1 text-[15px] leading-snug font-medium wrap-anywhere">{task.title}</span>
                    {after && <span className="text-[13px] text-muted-foreground sm:whitespace-nowrap">{after}</span>}
                  </span>
                  <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                </button>
              </li>;
            })}
          </ol> : <p className="text-[13px] text-muted-foreground">No tasks in this phase.</p>}
        </div>;
      })}
    {full && <FullscreenBoard plan={plan} onOpen={onOpen} onClose={() => { setFull(false); requestAnimationFrame(() => fullButton.current?.focus()); }} />}
  </section>;
}
