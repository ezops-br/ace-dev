import { pullKey, pullOf } from "../../github/domain/pull.js";
import { GitHubDown } from "../../github/domain/access.js";
import type { Caller } from "../../identity/domain/caller.js";
import { checkTitle } from "../domain/card.js";
import { Invalid } from "../domain/errors.js";
import { projectNotFound } from "../domain/project.js";
import { requireRepo, resultScope, type ResultScope } from "../domain/result.js";
import type { CodeHost, ProjectStore, ResultStore } from "./ports.js";

export function projectResults(store: ResultStore, projects: ProjectStore, host: CodeHost | null) {
  async function project(scope: ResultScope) {
    const current = await projects.find(scope.projectId);
    if (!current || current.workspaceId !== scope.workspaceId) throw projectNotFound(scope.projectId);
    return current;
  }
  return {
    async list(caller: Caller, projectId: number) {
      const scope = resultScope(caller, projectId);
      await project(scope);
      return store.list(scope);
    },
    read: (caller: Caller, projectId: number, id: number) => store.read(resultScope(caller, projectId), id),
    async pull(caller: Caller, projectId: number, url: string) {
      const scope = resultScope(caller, projectId);
      const current = await project(scope);
      const pull = pullOf(url.trim());
      if (!pull) throw new Invalid("Enter a GitHub pull request URL.");
      requireRepo(current.repos, pull.repo);
      if (!host?.pullReport) throw new Invalid("Connect the GitHub App to read pull requests.");
      let report;
      try {
        report = await host.pullReport(scope.workspaceId, pull.repo, pull.number);
      } catch (error) {
        if (!(error instanceof GitHubDown)) throw error;
        throw new Invalid("GitHub could not provide the pull request. Check access and try again.");
      }
      if (!report) throw new Invalid("The workspace installation cannot read this pull request.");
      return store.save(
        scope,
        {
          ...report,
          kind: "pull_request",
          key: pullKey(pull),
          source: pullKey(pull),
          url: "https://github.com/" + pull.repo + "/pull/" + pull.number,
        },
        pull.repo,
      );
    },
    async deployment(caller: Caller, projectId: number, repository: string) {
      const scope = resultScope(caller, projectId),
        repo = repository.trim().toLowerCase();
      requireRepo((await project(scope)).repos, repo);
      if (!host?.deploymentReport) throw new Invalid("Connect the GitHub App to read deployments.");
      let read;
      try {
        read = await host.deploymentReport(scope.workspaceId, repo);
      } catch (error) {
        if (!(error instanceof GitHubDown)) throw error;
        throw new Invalid(
          "GitHub could not read deployments. Check the installation's Deployments read permission and try again.",
        );
      }
      if (!read.accessible)
        throw new Invalid("The workspace installation cannot read deployments for this repository.");
      const deployment = read.deployment;
      if (!deployment) return { result: null };
      const facts: Record<string, string> = {
        Repository: repo,
        Environment: deployment.environment,
        Ref: deployment.ref,
        Revision: deployment.sha,
        Created: deployment.createdAt,
      };
      if (deployment.statusAt) facts["Status reported"] = deployment.statusAt;
      if (deployment.logUrl) facts["Deployment log"] = deployment.logUrl;
      const source = repo + " deployment #" + deployment.id;
      const result = await store.save(
        scope,
        {
          kind: "deployment",
          key: repo + "#" + deployment.id,
          source,
          title: deployment.environment + " deployment",
          status: deployment.status,
          url: "https://api.github.com/repos/" + repo + "/deployments/" + deployment.id,
          facts,
        },
        repo,
      );
      return { result };
    },
    discuss: (caller: Caller, projectId: number, id: number) =>
      store.discuss(resultScope(caller, projectId), id, caller.userId),
    card: (caller: Caller, projectId: number, id: number, title: string, description: string) =>
      store.card(resultScope(caller, projectId), id, checkTitle(title), description),
  };
}
