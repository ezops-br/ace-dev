import { Invalid } from "./errors.js";
import type { Run } from "./run.js";

export const KNOWLEDGE_KINDS = ["doc", "skill"] as const;
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];
export type KnowledgeName = { kind: KnowledgeKind; name: string };
export type KnowledgeEntry = KnowledgeName & { markdown: string };
export type KnowledgeRun = Pick<Run, "agentId" | "state"> & { projectId: number };

export class KnowledgeNameTaken extends Error {
  constructor() {
    super("An entry of this kind already has that name.");
  }
}

export function checkKnowledgeName(name: string): string {
  const value = name.trim();
  if (!value || value === "." || value === ".." || /[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value)) {
    throw new Invalid("Enter a name without line breaks or control characters.");
  }
  if (value.length > 128) throw new Invalid("The name must be 128 characters or fewer.");
  return value;
}

export function checkMarkdown(markdown: string): string {
  if (markdown.length > 100_000) throw new Invalid("Markdown must be 100,000 characters or fewer.");
  if (/[\u0000\uD800-\uDFFF]/u.test(markdown)) throw new Invalid("Markdown contains an unsupported character.");
  return markdown;
}

export function runReadsKnowledge(run: KnowledgeRun | null, agentId: number, projectId: number): boolean {
  return run?.state === "running" && run.agentId === agentId && run.projectId === projectId;
}
