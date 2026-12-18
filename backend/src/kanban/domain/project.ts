import { Invalid, NotFound } from "./errors.js";

/** One board inside a workspace. Every card belongs to one project. */
export type Project = {
  id: number;
  workspaceId: number;
  name: string;
  key: string;
  /** What the project is for, as its creator wrote it. Empty when none. */
  description: string;
  /** Its GitHub repositories, "owner/name" in lower case (domain/repo.ts), sorted. */
  repos: string[];
};

/**
 * The workspace wall. A caller works in one workspace and may touch a project, and the cards in
 * it, only when the project belongs to that workspace. The chain is card -> project -> workspace.
 * When this is false the use case answers "not found", the same as for a missing id.
 */
export function inWorkspace(project: Project, workspaceId: number): boolean {
  return project.workspaceId === workspaceId;
}

/** The longest description of a project, in characters. */
export const MAX_DESCRIPTION = 500;

/** The description without the blank space around it. It may be empty. */
export function checkDescription(description: string): string {
  const text = description.trim();
  if (text.length > MAX_DESCRIPTION) throw new Invalid(`Description must be ${MAX_DESCRIPTION} characters or fewer.`);
  return text;
}

export function checkName(name: string): string {
  if (name.trim() === "") throw new Invalid("Name must not be empty.");
  return name;
}

export function projectNotFound(id: number): NotFound {
  return new NotFound(`Project ${id} not found.`);
}

const KEY = /^[A-Z][A-Z0-9]{1,9}$/;

export function checkProjectKey(value: string): string {
  const key = value.trim().toUpperCase();
  if (!KEY.test(key)) throw new Invalid("Use 2 to 10 letters or numbers for the project key, starting with a letter.");
  return key;
}

export class ProjectKeyConflict extends Error {
  constructor() {
    super("This key is reserved in this workspace. Choose another key.");
  }
}

export type ProjectDetails = Partial<Pick<Project, "name" | "key" | "description">>;
export type ProjectLink = { projectId: number; key: string };
export type ProjectLinkReference = { projectId: number } | { cardId: number } | { key: string; cardRef?: string };
export type ProjectLinkLookup = { projectId?: number; key?: string; cardId?: number; cardKey?: string };

export function projectLinkLookup(reference: ProjectLinkReference): ProjectLinkLookup {
  if (!("key" in reference)) return reference;
  const key = reference.key.toUpperCase();
  if (KEY.test(key)) {
    if (reference.cardRef === undefined) return { key };
    const card = /^([A-Z][A-Z0-9]{1,9})-([0-9]+)$/.exec(reference.cardRef.toUpperCase());
    const cardId = Number(card?.[2]);
    if (card && Number.isInteger(cardId) && cardId > 0 && cardId < 2 ** 31) {
      return { key, cardId, cardKey: card[1]! };
    }
  }
  throw new NotFound("Link not found.");
}
