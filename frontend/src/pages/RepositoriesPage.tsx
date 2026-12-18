import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { useParams } from "react-router";
import { type Project, api } from "../api";
import { Shell } from "../components/Shell";

/**
 * "/w/:w/p/:p/repositories": the GitHub repositories of a project. An owner adds and removes
 * them, and each change saves the whole list at once. A member sees the list only: the server
 * would refuse them. The server sends the list sorted, so it does not jump between loads.
 */
export function RepositoriesPage() {
  const params = useParams();
  const workspaceId = Number(params.w);
  const projectId = Number(params.p);
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const me = useQuery({ queryKey: ["me"], queryFn: api.me });
  // The list comes with the projects the header already loads.
  const projects = useQuery({ queryKey: ["projects", workspaceId], queryFn: () => api.projects(workspaceId) });
  const owner = me.data?.workspaces.find((one) => one.id === workspaceId)?.role === "owner";
  const project = projects.data?.find((one) => one.id === projectId);
  // `removed`: the repository a remove takes out. Null for an add.
  const save = useMutation({
    mutationFn: (change: { repos: string[]; removed: string | null }) =>
      api.setRepos(workspaceId, projectId, change.repos),
    onSuccess: (saved, change) => {
      queryClient.setQueryData<Project[]>(["projects", workspaceId], (list) =>
        list?.map((one) => (one.id === saved.id ? saved : one)),
      );
      if (change.removed === null) setText("");
      // After an add the next one can be typed. After a remove its button is gone: the focus
      // goes here, not to the next Remove, where a second Enter would remove a second one.
      input.current?.focus();
    },
  });
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (project) save.mutate({ repos: [...project.repos, text], removed: null });
  };
  const running = (removed: string | null) => save.isPending && save.variables.removed === removed;

  return (
    <Shell workspaceId={workspaceId} projectId={projectId} repositories>
      <div className="px-4 pt-5 pb-6 md:px-8 md:pt-7 md:pb-8">
        <div className="mb-5">
          <h1 className="font-display text-[26px] leading-[1.2] font-bold text-balance md:text-[30px]">Repositories</h1>
          <p className="mt-1 text-[15px] text-muted-foreground">
            The agents of this project work in these GitHub repositories. A computer gets them with its own git
            login.
            {!owner && " Only an owner of the workspace can change them."}
          </p>
        </div>

        {projects.error && <p role="alert" className="error-text">{projects.error.message}</p>}
        {!projects.data && !projects.error && <p className="text-muted-foreground">Loading.</p>}
        {projects.data && !project && <p className="text-muted-foreground">This project is not in this workspace.</p>}
        {project && (
          <div className="max-w-[1010px] rounded-xl border bg-card">
            {project.repos.length === 0 ? (
              <p className="px-4 py-4 text-sm text-muted-foreground md:px-6">
                No repository yet. The agents of this project start in an empty folder.
              </p>
            ) : (
              <ul>
                {project.repos.map((repo, index) => (
                  <li key={repo} className={`flex items-center gap-3 px-4 py-4 md:px-6 ${index > 0 ? "border-t" : ""}`}>
                    <span className="min-w-0 flex-1 font-mono text-sm wrap-break-word">{repo}</span>
                    {owner && (
                      <button
                        type="button"
                        aria-label={`Remove ${repo}`}
                        className="-my-1 h-8 shrink-0 rounded-full px-3 text-sm font-semibold hover:bg-muted disabled:opacity-60"
                        // Each change sends the whole list: two at once would undo each other.
                        disabled={save.isPending}
                        onClick={() => save.mutate({ repos: project.repos.filter((one) => one !== repo), removed: repo })}
                      >
                        {running(repo) ? "Removing..." : "Remove"}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {owner && (
              <form className="border-t px-4 py-4 md:px-6" onSubmit={add}>
                <label className="label" htmlFor="repository">
                  Add a repository
                </label>
                <div className="flex gap-2">
                  <input
                    id="repository"
                    ref={input}
                    className={`field min-w-0 flex-1 bg-muted ${save.isError && save.variables.removed === null ? "border-destructive!" : ""}`}
                    placeholder="owner/name"
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                  />
                  <button type="submit" className="btn-primary shrink-0" disabled={save.isPending}>
                    {running(null) ? "Adding..." : "Add"}
                  </button>
                </div>
                <p className="mt-1.5 text-sm text-muted-foreground">Write owner/name, or paste the GitHub address.</p>
                {save.error && (
                  <p role="alert" className="error-text mt-2">
                    {save.error.message}
                  </p>
                )}
              </form>
            )}
          </div>
        )}
      </div>
    </Shell>
  );
}
