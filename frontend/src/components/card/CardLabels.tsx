import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type Card, type ProjectLabel } from "../../api";
import { Dialog } from "../Dialog";

export function LabelChips({ labels }: { labels?: ProjectLabel[] }) {
  if (!labels?.length) return null;
  return <ul aria-label="Applied labels" className="mt-2 flex flex-wrap gap-1.5">
    {labels.map(label => <li key={label.id} className="max-w-full rounded-sm bg-muted px-2 py-0.5 text-xs wrap-anywhere">{label.name}</li>)}
  </ul>;
}

function EditLabels({ workspaceId: w, card, close }: { workspaceId: number; card: Card; close: () => void }) {
  const cache = useQueryClient();
  const p = card.projectId;
  const queryKey = ["labels", w, p];
  const labels = useQuery({ queryKey, queryFn: () => api.projectLabels(w, p) });
  const [selected, setSelected] = useState(() => (card.labels ?? []).map(label => label.id));
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: () => api.createLabel(w, p, name),
    onSuccess: async label => {
      await cache.invalidateQueries({ queryKey });
      setSelected(ids => [...new Set([...ids, label.id])]);
      setName("");
    },
  });
  const apply = useMutation({
    mutationFn: () => api.setLabels(w, card.id, selected),
    onSuccess: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["card", w, card.id] }),
        cache.invalidateQueries({ queryKey: ["cards", w, p] }),
      ]);
      close();
    },
  });
  const busy = create.isPending || apply.isPending;
  const error = labels.error ?? create.error ?? apply.error;
  return <Dialog title="Ticket labels" form dismissible={!busy} onClose={close}>
    <fieldset disabled={busy} className="max-h-56 overflow-y-auto">
      <legend className="label mb-2">Project labels</legend>
      {labels.data?.length === 0 && <p className="text-sm text-muted-foreground">No project labels yet.</p>}
      {labels.data?.map(label => <label key={label.id} className="flex min-h-9 items-center gap-2 text-sm wrap-anywhere">
        <input type="checkbox" className="accent-primary" checked={selected.includes(label.id)} onChange={event =>
          setSelected(event.target.checked ? [...selected, label.id] : selected.filter(id => id !== label.id))} />
        {label.name}
      </label>)}
    </fieldset>
    <form className="mt-4" onSubmit={event => { event.preventDefault(); create.mutate(); }}>
      <label className="label" htmlFor="new-label">New project label</label>
      <div className="mt-1 flex items-center gap-2">
        <input id="new-label" className="field min-w-0" maxLength={80} value={name} onChange={event => setName(event.target.value)} />
        <button className="btn-quiet" disabled={busy || !name.trim()}>Create</button>
      </div>
    </form>
    {error && <p role="alert" className="error-text mt-2">{error.message}</p>}
    <div className="dialog-footer">
      <button className="btn-text" disabled={busy} onClick={close}>Cancel</button>
      <button className="btn-primary" disabled={busy || !labels.data} onClick={() => apply.mutate()}>Apply labels</button>
    </div>
  </Dialog>;
}

export function CardLabels({ workspaceId, card }: { workspaceId: number; card: Card }) {
  const [open, setOpen] = useState(false);
  return <section className="border-t py-5">
    <div className="flex items-center justify-between">
      <h2 className="text-sm font-semibold">Labels</h2>
      <button className="btn-text h-8 px-2 text-primary" onClick={() => setOpen(true)}>Edit labels</button>
    </div>
    <LabelChips labels={card.labels} />
    {open && <EditLabels workspaceId={workspaceId} card={card} close={() => setOpen(false)} />}
  </section>;
}
