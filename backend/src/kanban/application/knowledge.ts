import type { Caller } from "../../identity/domain/caller.js";
import { NotFound } from "../domain/errors.js";
import {
  checkKnowledgeName, checkMarkdown, runReadsKnowledge,
  type KnowledgeEntry, type KnowledgeKind, type KnowledgeName,
} from "../domain/knowledge.js";
import { checkMay } from "../domain/permission.js";
import { inWorkspace, projectNotFound } from "../domain/project.js";
import type { KnowledgeStore, ProjectStore } from "./ports.js";

export type Knowledge = ReturnType<typeof knowledge>;

export function knowledge(store: KnowledgeStore, projects: Pick<ProjectStore, "find">) {
  async function checkProject(caller: Caller, projectId: number) {
    const project = await projects.find(projectId);
    if (!project || !inWorkspace(project, caller.workspaceId)) throw projectNotFound(projectId);
    if (caller.runId !== null &&
      !runReadsKnowledge(await store.findRun(caller.runId), caller.userId, projectId)) throw projectNotFound(projectId);
  }

  const checked = (entry: KnowledgeEntry) => ({
    kind: entry.kind, name: checkKnowledgeName(entry.name), markdown: checkMarkdown(entry.markdown),
  });

  return {
    async list(caller: Caller, projectId: number, kind?: KnowledgeKind) {
      await checkProject(caller, projectId);
      return store.list(projectId, kind);
    },
    async read(caller: Caller, projectId: number, { kind, name }: KnowledgeName) {
      await checkProject(caller, projectId);
      const entry = await store.read(projectId, { kind, name: checkKnowledgeName(name) });
      if (!entry) throw new NotFound("Knowledge entry not found.");
      return entry;
    },
    async create(caller: Caller, projectId: number, entry: KnowledgeEntry) {
      await checkProject(caller, projectId);
      checkMay(caller, "editProjectKnowledge");
      return store.insert(projectId, checked(entry));
    },
    async edit(caller: Caller, projectId: number, { kind, name }: KnowledgeName, fields: Omit<KnowledgeEntry, "kind">) {
      await checkProject(caller, projectId);
      checkMay(caller, "editProjectKnowledge");
      const entry = await store.update(projectId, checkKnowledgeName(name), checked({ kind, ...fields }));
      if (!entry) throw new NotFound("Knowledge entry not found.");
      return entry;
    },
  };
}
