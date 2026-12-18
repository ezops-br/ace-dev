import { useQuery } from "@tanstack/react-query";
import { Navigate, useLocation, useParams } from "react-router";
import { type ProjectLinkReference, api } from "../api";
import { boardPath, cardPath, withLinkSuffix, workspacePath } from "../product-links";
import { BoardPage } from "./BoardPage";
import { CardPage } from "./CardPage";
import { HomePage } from "./home/HomePage";

/** Resolve the address first. The pages keep using their existing numeric API entry points. */
export function ProductLinkPage({ kind }: { kind: "workspace" | "board" | "card" }) {
  const { w, p, id, workspaceSlug, projectKey, cardRef } = useParams();
  const location = useLocation();
  // A cached workspace can outlive membership. Resolve it from a fresh session response.
  const me = useQuery({ queryKey: ["me"], queryFn: api.me, refetchOnMount: "always" });
  const workspace = me.data?.workspaces.find((one) =>
    workspaceSlug === undefined ? one.id === Number(w) : one.slug === workspaceSlug.toLowerCase(),
  );
  const reference: ProjectLinkReference | null = kind === "workspace" ? null
    : projectKey ? { key: projectKey, ...(cardRef && { cardRef }) }
    : kind === "board" ? { projectId: Number(p) } : { cardId: Number(id) };
  const link = useQuery({
    queryKey: ["project-link", workspace?.id, reference],
    queryFn: () => api.resolveProjectLink(workspace!.id, reference!),
    enabled: me.isFetchedAfterMount && Boolean(workspace && reference),
    refetchOnMount: "always",
  });

  const error = me.error ?? link.error;
  if (error) return <p role="alert" className="error-text p-8">{error.message}</p>;
  if (!me.isFetchedAfterMount || (workspace && reference && !link.isFetchedAfterMount)) {
    return <p role="status" className="p-8 text-muted-foreground">Opening link…</p>;
  }
  const project = link.data;
  if (!workspace || (kind !== "workspace" && !project) || (kind === "card" && project?.cardId === undefined)) {
    return <p role="alert" className="error-text p-8">Link not found.</p>;
  }
  const home = workspacePath(workspace.id, workspace.slug);
  const board = project ? boardPath(workspace.id, project.projectId, workspace.slug, project.key) : home;
  const path = project?.cardId === undefined ? board
    : cardPath(workspace.id, project.projectId, project.cardId, workspace.slug, project.key);
  if (path !== location.pathname) {
    return <Navigate replace to={withLinkSuffix(path, location)} state={location.state} />;
  }
  if (!project) return <HomePage workspaceId={workspace.id} workspaceSlug={workspace.slug} />;
  if (project.cardId !== undefined) return <CardPage workspaceId={workspace.id} cardId={project.cardId} board={board} />;
  return <BoardPage key={`${workspace.id}/${project.projectId}`} workspaceId={workspace.id} workspaceSlug={workspace.slug} projectId={project.projectId} projectKey={project.key} />;
}
