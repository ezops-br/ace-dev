import type { Caller } from "../../identity/domain/caller.js";
import { Forbidden, Invalid } from "./errors.js";

export type ResultKind = "pull_request" | "deployment" | "aws_cost";
export type ResultFacts = {
  kind: ResultKind;
  key: string;
  title: string;
  source: string;
  url: string | null;
  status: string;
  facts: Record<string, string>;
};
export type ProjectResult = Omit<ResultFacts, "key"> & {
  id: number;
  projectId: number;
  observedAt: string;
  cardId: number | null;
  cardDeleted: boolean;
};
export type ResultScope = { workspaceId: number; projectId: number };

export function resultScope(caller: Caller, projectId: number): ResultScope {
  if (caller.kind !== "human") throw new Forbidden("Only a signed-in person can open project results.");
  return { workspaceId: caller.workspaceId, projectId };
}

export function requireRepo(repos: string[], repo: string) {
  if (!repos.includes(repo.toLowerCase())) throw new Invalid("Choose a repository linked to this project.");
}

export function reportContext(report: Pick<ProjectResult, "source" | "url" | "status" | "facts" | "observedAt">) {
  return [
    report.source,
    report.status,
    ...Object.entries(report.facts).map(([label, value]) => label + ": " + value),
    report.url,
    "Observed " + report.observedAt,
  ]
    .filter(Boolean)
    .join("\n");
}
