import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, REFRESH_MS, STATUSES, type Card } from "../../api";

type TaskDraft = { title: string; description: string; clientRequestId: string };

export function StoryPanel({ workspaceId, card, myId }: { workspaceId: number; card: Card; myId?: number }) {
  const client = useQueryClient();
  const cardKey = ["card", workspaceId, card.id];
  const tasksKey = ["story-tasks", workspaceId, card.id];
  const tasks = useQuery({
    queryKey: tasksKey, queryFn: () => api.storyTasks(workspaceId, card.id),
    enabled: card.isStory, refetchInterval: REFRESH_MS,
  });
  const [draft, setDraft] = useState<TaskDraft | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const promote = useMutation({
    mutationFn: () => api.promoteStory(workspaceId, card.id),
    onSuccess: () => client.invalidateQueries({ queryKey: cardKey }),
  });
  const create = useMutation({
    mutationFn: (input: TaskDraft) =>
      api.createCard(workspaceId, card.projectId, { ...input, parentId: card.id }),
    onSuccess: () => { setDraft(null); return client.invalidateQueries({ queryKey: tasksKey }); },
  });
  const approve = useMutation({
    mutationFn: (input: { coordinatorId: number; pairs: { taskId: number; agentId: number }[] }) =>
      api.approveTasks(workspaceId, card.id, input.coordinatorId, input.pairs),
    onSuccess: saved => { client.setQueryData(tasksKey, saved); setSelected([]); },
    onError: () => client.invalidateQueries({ queryKey: tasksKey }),
  });
  const cardUrl = (id: number) => `/w/${workspaceId}/cards/${id}`;
  if (card.parentId !== null) return (
    <Link to={cardUrl(card.parentId)} className="mt-4 inline-block text-sm font-semibold text-primary hover:underline">
      Open Story #{card.parentId}
    </Link>
  );
  if (!card.isStory) return (
    <div className="mt-4">
      <button type="button" className="btn-quiet" disabled={promote.isPending} onClick={() => promote.mutate()}>Use as Story</button>
      {promote.error && <p role="alert" className="error-text">{promote.error.message}</p>}
    </div>
  );

  const coordinator = card.assignee?.kind === "agent" && card.assignee.start !== "hand" ? card.assignee : null;
  const open = card.status !== "done";
  const taskRows = tasks.data ?? [];
  const pairKey = (taskId: number, agentId: number) => `${coordinator?.id}/${taskId}/${agentId}`;
  const eligible = (t: typeof taskRows[number]) => open && coordinator && !t.approval && t.assignee?.start === "computer" &&
    t.assignee.ownerId === myId && t.status !== "done" && t.status !== "review";
  const pairs = taskRows.filter(t => eligible(t) && selected.includes(pairKey(t.id, t.assignee!.id)))
    .map(t => ({ taskId: t.id, agentId: t.assignee!.id }));
  return (
    <section className="mt-4 rounded-xl border bg-card p-5 md:p-6" aria-label="Story Tasks">
      <h2 className="font-semibold">Tasks</h2>
      {tasks.error && <p role="alert" className="error-text">{tasks.error.message}</p>}
      {tasks.data && !taskRows.length && <p className="mt-2 text-sm text-muted-foreground">No Tasks yet.</p>}
      <ul className="divide-y">
        {taskRows.map(task => {
          const key = pairKey(task.id, task.assignee?.id ?? 0);
          return (
            <li className="py-3" key={task.id}>
              <Link to={cardUrl(task.id)} className="font-semibold text-primary hover:underline">#{task.id} {task.title}</Link>
              <p className="mt-1 text-sm text-muted-foreground">
                {STATUSES.find(s => s.value === task.status)?.label} · {task.assignee?.name ?? "Unassigned"}
                {task.approval && (task.approval.runId ? ` · Run #${task.approval.runId}` : " · Approved for dispatch")}
              </p>
              {open && coordinator && !task.assignee && task.status !== "done" && (
                <p className="mt-1 text-sm text-muted-foreground">Open this Task to assign a worker.</p>
              )}
              {task.evidence && <blockquote className="mt-2 max-h-60 overflow-y-auto border-l-2 pl-3 text-sm wrap-break-word whitespace-pre-wrap">
                <strong>{task.evidence.author}</strong> · {task.evidence.body}
              </blockquote>}
              {eligible(task) && <label className="mt-2 flex items-center gap-2 text-sm">
                <input type="checkbox" checked={selected.includes(key)} disabled={approve.isPending}
                  onChange={e => setSelected(e.target.checked ? [...selected, key] : selected.filter(x => x !== key))} />
                Allow {coordinator?.name} to dispatch {task.assignee?.name} on Task #{task.id}
              </label>}
            </li>
          );
        })}
      </ul>
      {open && taskRows.length > 0 && !coordinator && (
        <p className="my-2 text-sm text-muted-foreground">Assign this Story to a coordinator agent to approve workers.</p>
      )}
      {coordinator && card.status === "todo" && taskRows.some(t => t.approval) && (
        <p className="my-2 text-sm text-muted-foreground">
          {coordinator.ownerId === myId ? "Move this Story to In progress" : "Ask the coordinator’s owner to move this Story to In progress"}
          {taskRows.every(t => t.status === "review" || t.status === "done")
            ? ` so ${coordinator.name} can review the Task evidence.`
            : ` when ${coordinator.name} should dispatch approved Tasks or check their progress.`}
        </p>
      )}
      {taskRows.some(eligible) && <button type="button" className="btn-primary my-2" disabled={!pairs.length || approve.isPending}
        onClick={() => coordinator && approve.mutate({ coordinatorId: coordinator.id, pairs })}>Approve selected workers</button>}
      {approve.error && <p role="alert" className="error-text">{approve.error.message}</p>}
      {open && (draft === null ? (
        <div className="mt-2"><button type="button" className="btn-quiet" onClick={() => setDraft({ title: "", description: "", clientRequestId: crypto.randomUUID() })}>Add Task</button></div>
      ) : (
        <form className="mt-3 grid gap-3" onSubmit={e => { e.preventDefault(); create.mutate(draft); }}>
          <label className="text-sm font-semibold">Task title
            <input className="field mt-1" autoFocus required value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} />
          </label>
          <label className="text-sm font-semibold">Task description
            <textarea className="field mt-1 h-auto py-2" rows={3} value={draft.description}
              onChange={e => setDraft({ ...draft, description: e.target.value })} />
          </label>
          {create.error && <p role="alert" className="error-text">{create.error.message}</p>}
          <div className="flex gap-2"><button className="btn-primary" disabled={!draft.title.trim() || create.isPending}>Create Task</button>
            <button type="button" className="btn-text" disabled={create.isPending} onClick={() => setDraft(null)}>Cancel</button>
          </div>
        </form>
      ))}
    </section>
  );
}
