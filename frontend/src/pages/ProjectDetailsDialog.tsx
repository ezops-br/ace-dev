import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { MAX_PROJECT_DESCRIPTION, type Project, api } from "../api";
import { Dialog } from "../components/Dialog";
import { boardPath, withLinkSuffix } from "../product-links";

export function ProjectDetailsDialog(props: { workspaceId: number; workspaceSlug: string; project: Project; onClose: () => void }) {
  const { workspaceId, workspaceSlug, project } = props;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [name, setName] = useState(project.name);
  const [key, setKey] = useState(project.key);
  const [text, setText] = useState(project.description);
  const details = {
    ...(name.trim() !== project.name && { name: name.trim() }),
    ...(key.trim().toUpperCase() !== project.key && { key: key.trim().toUpperCase() }),
    ...(text !== project.description && { description: text }),
  };
  const save = useMutation({
    mutationFn: () => api.updateProject(workspaceId, project.id, details),
    onSuccess: async (saved) => {
      await queryClient.cancelQueries({ queryKey: ["projects", workspaceId] });
      queryClient.setQueryData<Project[]>(["projects", workspaceId], (old) => old?.map((one) => one.id === saved.id ? saved : one));
      props.onClose();
      if (saved.key !== project.key) {
        void queryClient.invalidateQueries({ queryKey: ["project-link", workspaceId], refetchType: "none" });
        navigate(withLinkSuffix(boardPath(workspaceId, project.id, workspaceSlug, saved.key), location), { replace: true });
      }
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!save.isPending) save.mutate();
  };

  return (
    <Dialog form title="Edit project" dismissible={!save.isPending} onClose={props.onClose}>
      <form onSubmit={submit}>
        <label className="label" htmlFor="project-name-edit">Name</label>
        <input id="project-name-edit" className="field" autoFocus required value={name} readOnly={save.isPending} onChange={(event) => setName(event.target.value)} />
        <label className="label mt-4" htmlFor="project-key-edit">Project key</label>
        <input
          id="project-key-edit"
          className="field font-mono"
          aria-describedby="project-key-help"
          value={key}
          maxLength={10}
          required
          readOnly={save.isPending}
          onChange={(event) => setKey(event.target.value.toUpperCase())}
        />
        <p id="project-key-help" className="my-2 text-sm text-muted-foreground">Used in board and card links. Older links will still open.</p>
        <label className="label" htmlFor="project-description-edit">
          Description
        </label>
        <textarea
          id="project-description-edit"
          className="field h-auto min-h-28 resize-y bg-muted py-2.5"
          rows={4}
          maxLength={MAX_PROJECT_DESCRIPTION}
          placeholder="It shows on the board, under its name."
          value={text}
          readOnly={save.isPending}
          onChange={(event) => setText(event.target.value)}
        />
        <p className="mt-1.5 text-right font-mono text-[13px] text-muted-foreground">
          {text.length} / {MAX_PROJECT_DESCRIPTION}
        </p>
        {save.error && <p role="alert" className="error-text mt-2">{save.error.message}</p>}
        <div className="dialog-footer">
          <button type="button" className="btn-text" disabled={save.isPending} onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={save.isPending || Object.keys(details).length === 0}>
            {save.isPending ? "Saving..." : "Save"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
