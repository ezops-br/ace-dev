export function workspacePath(id: number, slug?: string) {
  return slug ? `/workspaces/${slug}` : `/w/${id}`;
}

export function boardPath(workspaceId: number, projectId: number, slug?: string, key?: string) {
  return slug && key ? `${workspacePath(workspaceId, slug)}/projects/${key}` : `/w/${workspaceId}/p/${projectId}`;
}

export function cardPath(workspaceId: number, projectId: number, cardId: number, slug?: string, key?: string) {
  return slug && key
    ? `${boardPath(workspaceId, projectId, slug, key)}/cards/${key}-${String(cardId).padStart(3, "0")}`
    : `/w/${workspaceId}/cards/${cardId}`;
}

export function withLinkSuffix(pathname: string, { search, hash }: { search: string; hash: string }) {
  return { pathname, search, hash };
}

/** Only the three workspace product pages can return to a readable address after sign-in. */
export function requestedProductLink(path: string): string | null {
  const match = /^\/workspaces\/[a-z0-9-]+(?:\/projects\/[a-z][a-z0-9]{1,9}(?:\/cards\/[a-z][a-z0-9]{1,9}-\d+)?)?\/?(?:[?#][^\r\n]*)?$/i;
  return match.test(path) ? path : null;
}
