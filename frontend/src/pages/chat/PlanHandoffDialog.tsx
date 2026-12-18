import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link } from "react-router";
import { api } from "../../api";
import { Dialog } from "../../components/Dialog";
import { NewProjectDialog } from "../../components/Shell";

/**
 * The review before a chat becomes a plan: the board and its audience, and the brief the creator
 * can rewrite. The approved text becomes the shared brief.
 */
export function PlanHandoffDialog(props: {
  workspaceId: number;
  projectId: number | null;
  originalRequest: string;
  pending: boolean;
  error: string | null;
  existingPlan: string | null;
  reloading: boolean;
  onClose: () => void;
  onReload: () => void;
  onShare: (projectId: number, brief: string) => void;
}) {
  const { workspaceId, projectId, pending, error, existingPlan, onClose, onShare } = props;
  const projectFieldId = useId();
  const briefFieldId = useId();
  const [selectedId, setSelectedId] = useState<number>();
  const [brief, setBrief] = useState(props.originalRequest);
  const [newProject, setNewProject] = useState(false);
  const projects = useQuery({
    queryKey: ["projects", workspaceId],
    queryFn: () => api.projects(workspaceId),
  });
  const selected = projects.data?.find((project) => project.id === (projectId ?? selectedId));

  if (newProject) {
    return (
      <NewProjectDialog
        workspaceId={workspaceId}
        onClose={() => setNewProject(false)}
        onCreated={(created) => setSelectedId(created.id)}
      />
    );
  }

  return (
    <Dialog form wide title="Review plan brief" onClose={onClose} dismissible={!pending}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (selected && brief.trim() && !pending && !existingPlan) onShare(selected.id, brief);
      }}>
        {projectId === null ? (
          <>
            <label className="label" htmlFor={projectFieldId}>Project</label>
            <select
              id={projectFieldId}
              className="field bg-muted py-0"
              value={selected?.id ?? ""}
              onChange={(event) => setSelectedId(Number(event.target.value) || undefined)}
              disabled={pending || !projects.data?.length}
              autoFocus
            >
              <option value="">Choose a project</option>
              {projects.data?.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
            {projects.data?.length === 0 && (
              <button type="button" className="btn-text -ml-4 text-primary" onClick={() => setNewProject(true)}>
                New project
              </button>
            )}
          </>
        ) : (
          <div>
            <p className="label">Project</p>
            <p className="text-[15px] font-medium wrap-break-word">{selected?.name}</p>
          </div>
        )}
        {projects.isPending && <p role="status" className="mt-2 text-sm text-muted-foreground">Loading projects.</p>}
        {projects.isError && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <p role="alert" className="error-text">Projects could not be loaded.</p>
            <button type="button" className="btn-text" disabled={projects.isFetching} onClick={() => void projects.refetch()}>
              Reload projects
            </button>
          </div>
        )}
        {projectId !== null && projects.data && !selected && (
          <p className="text-sm text-muted-foreground">This project is unavailable.</p>
        )}
        {selected && (
          <p className="mt-2 text-sm wrap-break-word text-muted-foreground">
            Visible to everyone who can read this project’s board.
          </p>
        )}
        <label className="label mt-5" htmlFor={briefFieldId}>Plan brief</label>
        <textarea
          id={briefFieldId}
          className="field block h-auto resize-y py-2.5"
          rows={5}
          value={brief}
          readOnly={pending}
          onChange={(event) => setBrief(event.target.value)}
          autoFocus={projectId !== null}
        />
        <p className="mt-2 text-sm text-muted-foreground">Your conversation stays private.</p>
        {existingPlan ? (
          <p role="status" className="mt-3 text-sm text-muted-foreground">This chat already has a linked plan.</p>
        ) : error && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <p role="alert" className="error-text">{error}</p>
            <button type="button" className="btn-text" onClick={props.onReload} disabled={props.reloading}>
              {props.reloading ? "Loading..." : "Reload conversation"}
            </button>
          </div>
        )}
        <div className="dialog-footer flex-wrap">
          <button type="button" className="btn-text" disabled={pending} onClick={onClose}>Cancel</button>
          {existingPlan ? (
            <Link className="btn-primary" to={existingPlan}>Open existing plan</Link>
          ) : (
            <button type="submit" className="btn-primary" disabled={pending || !selected || !brief.trim()}>
              {pending ? "Sharing brief..." : "Share brief and open plan"}
            </button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
