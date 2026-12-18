import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Pencil, Plus } from "lucide-react";
import { useId, useState } from "react";
import { createSearchParams, Link, useParams, useSearchParams } from "react-router";
import { api, type KnowledgeEntry, type KnowledgeName } from "../api";
import { Dialog } from "../components/Dialog";
import { Shell } from "../components/Shell";

const groups = [
  { kind: "doc", label: "doc", title: "Docs" },
  { kind: "skill", label: "skill", title: "Skills" },
] as const;

function Editor({ entry, workspaceId, projectId, existing, onClose, onSave }: {
  entry: KnowledgeEntry;
  workspaceId: number;
  projectId: number;
  existing: boolean;
  onClose: () => void;
  onSave: (entry: KnowledgeEntry) => void;
}) {
  const nameId = useId();
  const markdownId = useId();
  const [name, setName] = useState(entry.name);
  const [markdown, setMarkdown] = useState(entry.markdown);
  const save = useMutation({
    mutationFn: () => existing
      ? api.editProjectKnowledge(workspaceId, projectId, entry, { name, markdown })
      : api.createProjectKnowledge(workspaceId, projectId, { kind: entry.kind, name, markdown }),
    onSuccess: onSave,
  });
  const label = entry.kind === "doc" ? "doc" : "skill";

  return (
    <Dialog title={`${existing ? "Edit" : "New"} ${label}`} form wide dismissible={!save.isPending} onClose={onClose}>
      <form className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() && !save.isPending) save.mutate();
      }}>
        <div>
          <label className="label" htmlFor={nameId}>Name</label>
          <input id={nameId} className="field" required maxLength={128} value={name} readOnly={save.isPending}
            onChange={(event) => setName(event.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor={markdownId}>Markdown</label>
          <textarea id={markdownId} className="field h-auto resize-y py-2.5 font-mono leading-normal" rows={12}
            maxLength={100_000} value={markdown} readOnly={save.isPending} onChange={(event) => setMarkdown(event.target.value)} />
        </div>
        {save.error && <p role="alert" className="error-text">{save.error.message}</p>}
        <div className="dialog-footer">
          <button type="button" className="btn-text" disabled={save.isPending} onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={!name.trim() || save.isPending}>
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

const selection = ({ kind, name }: KnowledgeName) => createSearchParams({ kind, name });

function Collection({ workspaceId, projectId }: { workspaceId: number; projectId: number }) {
  const [search, setSearch] = useSearchParams();
  const [editing, setEditing] = useState<{ entry: KnowledgeEntry; existing: boolean } | null>(null);
  const [saved, setSaved] = useState<KnowledgeName | null>(null);
  const client = useQueryClient();
  const kind = search.get("kind");
  const name = search.get("name");
  const selected = (kind === "doc" || kind === "skill") && name ? { kind, name } satisfies KnowledgeName : null;
  const listKey = ["knowledge", workspaceId, projectId] as const;
  const detailKey = (entry: KnowledgeName | null) => [...listKey, entry?.kind, entry?.name] as const;
  const projects = useQuery({ queryKey: ["projects", workspaceId], queryFn: () => api.projects(workspaceId) });
  const project = projects.data?.find((one) => one.id === projectId);
  const list = useQuery({
    queryKey: listKey, queryFn: () => api.projectKnowledge(workspaceId, projectId), enabled: !!project && !projects.error,
  });
  const detail = useQuery({
    queryKey: detailKey(selected),
    queryFn: () => api.readProjectKnowledge(workspaceId, projectId, selected!),
    enabled: !!project && !projects.error && selected !== null,
  });
  const isSaved = saved && selected?.kind === saved.kind && selected.name === saved.name;
  const entry = detail.data;

  return (
    <Shell workspaceId={workspaceId} projectId={projectId} knowledge>
      <div className="mx-auto w-full max-w-[1180px] px-4 pt-5 pb-8 md:px-8 md:pt-7">
        <header className="mb-5 space-y-2">
          <Link to={`/w/${workspaceId}/p/${projectId}`} className="inline-flex items-center gap-1.5 rounded-md text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft size={16} aria-hidden="true" /> Back to board
          </Link>
          <h1 className="font-display text-[26px] font-bold md:text-[30px]">Knowledge</h1>
        </header>
        {projects.error || list.error ? (
          <p role="alert" className="error-text">{(projects.error ?? list.error)?.message}</p>
        ) : projects.data && !project ? (
          <p role="alert" className="error-text">Project not found.</p>
        ) : !list.data ? (
          <p role="status" className="text-muted-foreground">Loading knowledge…</p>
        ) : (
          <div className="grid gap-5 md:grid-cols-[minmax(14rem,1fr)_minmax(0,2fr)]">
            <div className="space-y-4">
              {groups.map((group) => {
                const entries = list.data.filter((item) => item.kind === group.kind);
                return (
                  <section key={group.kind} className="rounded-lg border bg-card p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="font-display text-lg font-semibold">{group.title}</h2>
                      <button type="button" className="btn-quiet" onClick={() => {
                        setSaved(null);
                        setEditing({ entry: { kind: group.kind, name: "", markdown: "" }, existing: false });
                      }}>
                        <Plus size={16} aria-hidden="true" /> New {group.label}
                      </button>
                    </div>
                    {entries.length === 0 ? (
                      <p className="mt-3 text-sm text-muted-foreground">No {group.title.toLowerCase()} yet.</p>
                    ) : (
                      <ul className="mt-3 space-y-1">
                        {entries.map((item) => {
                          const open = selected?.kind === item.kind && selected.name === item.name;
                          return (
                            <li key={item.name}>
                              <Link to={{ search: selection(item).toString() }} aria-current={open ? "page" : undefined}
                                onClick={() => setSaved(null)}
                                className={`block rounded-md px-3 py-2 text-sm wrap-anywhere ${open ? "bg-brand text-brand-foreground" : "hover:bg-muted"}`}>
                                {item.name}
                              </Link>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                );
              })}
            </div>
            {selected && (
              <section className="min-w-0 self-start rounded-lg border bg-card p-4 md:p-5">
                {detail.error ? (
                  <p role="alert" className="error-text">{detail.error.message}</p>
                ) : !entry ? (
                  <p role="status" className="text-muted-foreground">Loading Markdown…</p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="min-w-0 font-display text-xl font-semibold wrap-anywhere">{entry.name}</h2>
                      <button type="button" className="btn-quiet" onClick={() => {
                        setSaved(null);
                        setEditing({ entry, existing: true });
                      }}>
                        <Pencil size={15} aria-hidden="true" /> Edit
                      </button>
                    </div>
                    {isSaved && <p role="status" className="mt-2 text-sm text-muted-foreground">Saved.</p>}
                    {entry.markdown ? (
                      <pre className="mt-4 rounded-md bg-surface-sunken p-3 font-mono text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
                        {entry.markdown}
                      </pre>
                    ) : <p className="mt-4 text-sm text-muted-foreground">No Markdown yet.</p>}
                  </>
                )}
              </section>
            )}
          </div>
        )}
      </div>
      {editing && (
        <Editor {...editing} workspaceId={workspaceId} projectId={projectId} onClose={() => setEditing(null)}
          onSave={(entry) => {
            client.setQueryData(detailKey(entry), entry);
            void client.invalidateQueries({ queryKey: listKey, exact: true });
            setSaved(entry);
            setEditing(null);
            setSearch(selection(entry), { replace: editing.existing });
          }} />
      )}
    </Shell>
  );
}

export function ProjectKnowledgePage() {
  const { w, p } = useParams();
  return <Collection key={`${w}/${p}`} workspaceId={Number(w)} projectId={Number(p)} />;
}
