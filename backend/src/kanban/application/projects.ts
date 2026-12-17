import { type Actor, checkMay } from "../domain/permission.js";
import { type Project, type ProjectDetails, type ProjectLinkReference, checkDescription, checkName, checkProjectKey, inWorkspace, projectLinkLookup, projectNotFound } from "../domain/project.js";
import { checkRepos } from "../domain/repo.js";
import { NotFound } from "../domain/errors.js";
import type { ProjectStore } from "./ports.js";

export type Projects = ReturnType<typeof projects>;

/** Every use case takes the caller's workspace id first and stays inside that workspace. */
export function projects(store: ProjectStore) {
  return {
    async create(workspaceId: number, actor: Actor, name: string, description = ""): Promise<Project> {
      checkMay(actor, "createProject");
      return store.insert({ workspaceId, name: checkName(name), description: checkDescription(description) });
    },

    async list(workspaceId: number): Promise<Project[]> {
      return store.list(workspaceId);
    },

    async resolveLink(workspaceId: number, reference: ProjectLinkReference) {
      const lookup = projectLinkLookup(reference);
      const link = await store.resolveLink(workspaceId, lookup);
      if (!link) throw new NotFound("Link not found.");
      return { ...link, ...(lookup.cardId !== undefined && { cardId: lookup.cardId }) };
    },

    async setDetails(workspaceId: number, actor: Actor, projectId: number, details: ProjectDetails): Promise<Project> {
      const project = await store.find(projectId);
      if (!project || !inWorkspace(project, workspaceId)) throw projectNotFound(projectId);
      checkMay(actor, "editProject");
      const saved = await store.setDetails(projectId, {
        ...(details.name === undefined ? {} : { name: checkName(details.name.trim()) }),
        ...(details.key === undefined ? {} : { key: checkProjectKey(details.key) }),
        ...(details.description === undefined ? {} : { description: checkDescription(details.description) }),
      });
      if (!saved) throw projectNotFound(projectId);
      return saved;
    },

    /** Replaces the description of a project. The wall comes first, then the rule, then the text. */
    async setDescription(workspaceId: number, actor: Actor, projectId: number, description: string): Promise<Project> {
      const project = await store.find(projectId);
      if (!project || !inWorkspace(project, workspaceId)) throw projectNotFound(projectId);
      checkMay(actor, "describeProject");
      await store.setDescription(projectId, checkDescription(description));
      const saved = await store.find(projectId);
      if (!saved) throw projectNotFound(projectId);
      return saved;
    },

    /** Replaces the repositories of a project. The wall comes first, then the limit, then the list. */
    async setRepos(workspaceId: number, actor: Actor, projectId: number, repos: string[]): Promise<Project> {
      const project = await store.find(projectId);
      if (!project || !inWorkspace(project, workspaceId)) throw projectNotFound(projectId);
      checkMay(actor, "chooseRepos");
      await store.setRepos(projectId, checkRepos(repos));
      const saved = await store.find(projectId);
      if (!saved) throw projectNotFound(projectId);
      return saved;
    },
  };
}
