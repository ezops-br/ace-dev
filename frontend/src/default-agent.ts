import { queryOptions } from "@tanstack/react-query";
import { api } from "./api";

// The signed-in session owns its query client. A workspace has one preference in that session.
export function defaultAgentQuery(workspaceId: number) {
  return queryOptions({
    queryKey: ["default-agent", workspaceId],
    queryFn: ({ signal }) => api.defaultAgent(workspaceId, signal),
  });
}
