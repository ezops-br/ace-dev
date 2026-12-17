import { useMutation } from "@tanstack/react-query";
import { ArrowUpRight, MessageSquarePlus, Pencil } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { ApiError, api, type Plan, type PlanTask } from "../../api";
import { Dialog } from "../../components/Dialog";
import { PlanNoteForm } from "./PlanConversation";
import { ScopeEditor } from "./ScopeEditor";
import { ScopeMarkdown } from "./ScopeMarkdown";
import { TaskShareMenu } from "./sharing/PlanShareMenu";
import type { AgentSelection } from "./planRequests";

const eyebrow = "mb-2 text-[11.5px] font-semibold tracking-[0.14em] text-muted-foreground uppercase";

export function PlanTaskDialog(props: AgentSelection & {
  workspaceId: number;
  plan: Plan;
  selected: PlanTask;
  busy: boolean;
  onUpdated: (plan: Plan) => void;
  onReload: () => void;
  onClose: () => void;
  onRemoved: (plan: Plan) => void;
  onRelated: (task: PlanTask) => void;
}) {
  const { plan, selected, workspaceId } = props;
  const index = plan.tasks.findIndex((task) => task.key === selected.key);
  const task = plan.tasks[index] ?? selected;
  const [mode, setMode] = useState<"detail" | "edit" | "refine" | "remove">("detail");
  const [removal, setRemoval] = useState(plan);
  const remove = useMutation({
    mutationFn: () => api.savePlan(workspaceId, removal.projectId, removal.id, removal.revision, {
      title: removal.title, overview: removal.overview, assumptions: removal.assumptions,
      phases: removal.phases,
      tasks: removal.tasks.filter((one) => one.key !== selected.key).map((one) =>
        one.dependsOn?.includes(selected.key) ? { ...one, dependsOn: one.dependsOn.filter((key) => key !== selected.key) } : one),
    }),
  });
  const removalStale = plan.status === "published" || plan.revision !== removal.revision ||
    (remove.error instanceof ApiError && remove.error.status === 409);
  const [refine, setRefine] = useState({ key: task.key, title: task.title, number: index + 1, revision: plan.revision });
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const refineButton = useRef<HTMLButtonElement>(null);
  const detail = () => {
    const focus = mode === "refine" ? refineButton : editButton;
    setMode("detail");
    requestAnimationFrame(() => focus.current?.focus());
  };
  const content = useRef<HTMLDivElement>(null);
  const phase = plan.phases?.find((one) => one.id === task.phaseId);
  const before = plan.tasks.filter((one) => one.key !== task.key && task.dependsOn?.includes(one.key));
  const after = plan.tasks.filter((one) => one.key !== task.key && one.dependsOn?.includes(task.key));
  const neighbors = index >= 0 && (before.length > 0 || after.length > 0);
  const numbers = new Map(plan.tasks.map((one, i) => [one.key, i + 1]));
  function related(next: PlanTask) {
    setNotice("");
    props.onRelated(next);
    requestAnimationFrame(() => {
      const dialog = content.current?.closest("dialog");
      const title = dialog?.querySelector("h2");
      if (title) { title.tabIndex = -1; title.focus({ preventScroll: true }); }
      dialog?.scrollTo(0, 0);
    });
  }
  return (
    <Dialog title={mode === "edit" ? "Edit task" : mode === "refine" ? "Refine task" : mode === "remove" ? "Remove task from this plan?" : task.title}
      wide form dismissible={!(mode === "edit" ? editing : props.busy || remove.isPending)} onClose={props.onClose}>
      {mode === "edit" ? (
        <ScopeEditor plan={plan} workspaceId={workspaceId} target={{ kind: "task", key: selected.key }}
          onReload={props.onReload} onSaving={setEditing} onCancel={detail} onSaved={(updated) => {
            props.onUpdated(updated);
            setNotice(`Task saved in revision ${updated.revision}.`);
            detail();
          }}
        />
      ) : mode === "refine" && plan.access === "creator" ? (
        <>
          <p className="mb-3 text-sm font-medium wrap-anywhere">Task {refine.number} · {refine.title} · Revision {refine.revision}</p>
          <PlanNoteForm workspaceId={workspaceId} plan={plan} agent={props.agent} onAgentChange={props.onAgentChange}
            onUpdated={props.onUpdated} target={refine} onCancel={detail} onSaved={(sent) => {
            setNotice(`${sent ? "Refinement request" : "Refinement note"} for “${refine.title}” saved in the private plan conversation.`);
            detail();
          }} />
        </>
      ) : mode === "remove" ? (
        <>
          <p className="font-medium wrap-anywhere">{removal.tasks.find((one) => one.key === selected.key)?.title}</p>
          <p className="mt-2 text-sm text-muted-foreground">Remove this task from revision {removal.revision} and save the revised scope.</p>
          {removal.tasks.some((one) => one.dependsOn?.includes(selected.key)) && <p className="mt-2 text-sm wrap-anywhere">
            This also removes it as a prerequisite from {removal.tasks.filter((one) => one.dependsOn?.includes(selected.key)).map((one) => one.title).join(", ")}.
          </p>}
          {removalStale ? <p role="alert" className="error-text mt-3">The scope changed. Review the saved task before removing it.</p> :
            remove.error && <p role="alert" className="error-text mt-3">{remove.error.message}</p>}
          <div className="dialog-footer">
            <button type="button" className="btn-text" disabled={remove.isPending} onClick={detail}>{removalStale ? "Review task" : "Keep task"}</button>
            <button type="button" className="btn-danger" disabled={remove.isPending || removalStale}
              onClick={() => remove.mutate(undefined, { onSuccess: props.onRemoved, onError: props.onReload })}>
              {remove.isPending ? "Removing..." : "Remove task"}
            </button>
          </div>
        </>
      ) : (
        <>
          <div ref={content} className="-mt-3 mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <p className="min-w-0 text-sm wrap-anywhere text-muted-foreground">{index >= 0 && `Task ${index + 1} · `}{phase && `${phase.label} · `}Revision {plan.revision}</p>
            {index >= 0 && <TaskShareMenu plan={plan} taskKey={task.key} />}
          </div>
          {index < 0 && <p className="mb-3 text-sm" role="status">This task was removed in a newer revision.</p>}
          {notice && <p className="mb-4 text-sm text-primary" role="status">{notice}</p>}
          <div className={neighbors ? "grid items-start gap-5 sm:grid-cols-[minmax(0,1fr)_200px]" : "min-w-0"}>
            <div className="min-w-0"><h3 className={eyebrow}>Description</h3>
              <ScopeMarkdown text={task.description || "No description yet."} className="text-[15px] leading-relaxed" />
            </div>
            {neighbors && <aside aria-label="Task links" className="min-w-0 space-y-3.5 border-t pt-3 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-5">
              {[{ label: "Comes after", tasks: before }, { label: "Leads to", tasks: after }].map((group) => group.tasks.length > 0 &&
                <div key={group.label}><h3 className={eyebrow}>{group.label}</h3>
                  <ul className="space-y-1.5">{group.tasks.map((one) => <li key={one.key}>
                    <button type="button" className="min-h-9 w-full rounded-md border bg-card px-2.5 py-2 text-left text-[13.5px] wrap-anywhere hover:bg-muted"
                      onClick={() => related(one)}>Task {numbers.get(one.key)} · {one.title}</button>
                  </li>)}</ul>
                </div>)}
            </aside>}
          </div>
          {index >= 0 && plan.status === "draft" && plan.access === "creator" && (
            <div className="dialog-footer flex-wrap">
              <button type="button" className="btn-text mr-auto text-destructive-text" onClick={() => {
                setRemoval(plan);
                remove.reset();
                setMode("remove");
              }}>Remove task</button>
              <button ref={editButton} type="button" className="btn-quiet" onClick={() => { setNotice(""); setMode("edit"); }}>
                <Pencil size={15} aria-hidden="true" /> Edit task
              </button>
              <button ref={refineButton} type="button" className="btn-quiet" onClick={() => {
                setRefine({ key: task.key, title: task.title, number: index + 1, revision: plan.revision });
                setNotice("");
                setMode("refine");
              }}>
                <MessageSquarePlus size={15} aria-hidden="true" /> Refine task
              </button>
            </div>
          )}
          {plan.status === "published" && plan.cardIds[index] && (
            <div className="dialog-footer">
              <Link to={`/w/${workspaceId}/cards/${plan.cardIds[index]}`} className="btn-quiet">
                Open card #{plan.cardIds[index]} <ArrowUpRight size={15} aria-hidden="true" />
              </Link>
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}
