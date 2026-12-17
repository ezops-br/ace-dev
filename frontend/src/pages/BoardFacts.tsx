import { useQuery } from "@tanstack/react-query";
import { BookOpen, FolderGit2, ListTree, Pencil } from "lucide-react";
import { Link } from "react-router";
import { api } from "../api";
import { initials } from "../member";

const count = (n: number, one: string, many = `${one}s`) => (n === 0 ? `No ${many}` : `${n} ${n === 1 ? one : many}`);
const link = "inline-flex items-center gap-1.5 rounded-md hover:text-foreground";

/**
 * Under the board title: the description and the project edit button, then a line with the
 * tickets, the plans of the board, its
 * repositories and the people of the workspace. Each part that has a page links to it. A part whose
 * answer is not in yet, or failed, is left out.
 * `shown`: the tickets that pass the search and the filters. `total`: all of them.
 */
export function BoardFacts(props: {
  workspaceId: number;
  projectId: number;
  shown: number | undefined;
  total: number | undefined;
  onEditProject: () => void;
}) {
  const { workspaceId, projectId, shown, total, onEditProject } = props;
  const projects = useQuery({ queryKey: ["projects", workspaceId], queryFn: () => api.projects(workspaceId) });
  const plans = useQuery({ queryKey: ["plans", workspaceId, projectId], queryFn: () => api.plans(workspaceId, projectId) });
  const members = useQuery({ queryKey: ["members", workspaceId], queryFn: () => api.members(workspaceId) });
  const project = projects.data?.find((one) => one.id === projectId);
  const humans = members.data?.filter((member) => member.kind === "human") ?? [];

  const tickets =
    total === undefined || shown === undefined
      ? "Loading."
      : total === 0
        ? "No tickets yet"
        : shown !== total
          ? `${shown} of ${total} tickets`
          : count(total, "ticket");

  return (
    <>
      {project &&
        (project.description ? (
          <div className="mb-1.5 flex max-w-3xl items-start gap-1">
            <p className="min-w-0 text-[15px] leading-relaxed whitespace-pre-line wrap-anywhere">{project.description}</p>
            <button
              type="button"
              aria-label="Edit project"
              title="Edit project"
              className="-mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={onEditProject}
            >
              <Pencil size={15} aria-hidden="true" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="-ml-3 mb-1 inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[15px] text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={onEditProject}
          >
            <Pencil size={15} aria-hidden="true" /> Edit project
          </button>
        ))}
      <ul aria-label="About this board" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[15px] text-muted-foreground">
        <li role="status">{tickets}</li>
        {plans.data && (
          <li>
            <Link to={`/w/${workspaceId}/p/${projectId}/planning`} className={link}>
              <ListTree size={15} aria-hidden="true" /> {count(plans.data.length, "plan")}
            </Link>
          </li>
        )}
        {project && (
          <li>
            <Link to={`/w/${workspaceId}/p/${projectId}/knowledge`} className={link}>
              <BookOpen size={15} aria-hidden="true" /> Knowledge
            </Link>
          </li>
        )}
        {project && (
          <li>
            <Link to={`/w/${workspaceId}/p/${projectId}/repositories`} className={link}>
              <FolderGit2 size={15} aria-hidden="true" /> {count(project.repos.length, "repository", "repositories")}
            </Link>
          </li>
        )}
        {members.data && (
          <li>
            <Link to={`/w/${workspaceId}/people`} className={link}>
              <span aria-hidden="true" className="flex -space-x-1.5">
                {humans.slice(0, 3).map((member) => (
                  <span
                    key={member.id}
                    className="flex size-6 items-center justify-center rounded-full bg-brand text-[10px] font-semibold text-brand-foreground ring-2 ring-background"
                  >
                    {initials(member.name)}
                  </span>
                ))}
              </span>
              {count(members.data.length, "member")}
            </Link>
          </li>
        )}
      </ul>
    </>
  );
}
