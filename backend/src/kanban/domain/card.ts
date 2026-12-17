import { Invalid, NotFound } from "./errors.js";
import type { PrState } from "./pr.js";

export const STATUSES = ["backlog", "todo", "in_progress", "review", "done"] as const;

export type Status = (typeof STATUSES)[number];

export const DEFAULT_STATUS: Status = "todo";

/**
 * A user of the card's workspace, a human or an agent. A card can be given to one.
 * `ownerId` is the human who owns an agent. A human has no owner.
 * `start` is how an agent starts: a computer of its owner starts it, ACE starts it in the cloud,
 * or its owner does by hand. A human has none.
 */
export type Member = {
  id: number;
  name: string;
  kind: "human" | "agent";
  ownerId: number | null;
  managed?: boolean;
  start: "computer" | "cloud" | "hand" | null;
};

/**
 * A pull request of a card: one for each repository the work changed. `state`: the word last read
 * from the code host (domain/pr.ts), null when ACE does not know it.
 */
export type CardPr = { id: number; url: string; state: PrState | null };

/** A card as it is stored: the assignee is only a user id. */
export type StoredCard = {
  id: number;
  projectId: number;
  isStory: boolean;
  parentId: number | null;
  title: string;
  description: string;
  status: Status;
  labels?: { id: number; name: string }[];
  manualRank?: number | null;
  reviewOccurrence?: number;
  /** The pull requests of the card, oldest first. */
  prs: CardPr[];
  /** The user the card is given to. Null when it is given to nobody. */
  assigneeId: number | null;
  createdAt: string;
  updatedAt: string;
};

/** A card as every answer shows it: the assignee with its name and kind. */
export type Card = Omit<StoredCard, "assigneeId"> & { assignee: Member | null };

/** An assignee who is not a member of the workspace is shown as nobody. */
export function withAssignee({ assigneeId, ...card }: StoredCard, members: Member[]): Card {
  return { ...card, assignee: members.find((member) => member.id === assigneeId) ?? null };
}

/** A card can be given only to a member of its workspace. Any other id is an unknown user. */
export function checkAssignee(assigneeId: number, members: Member[]): void {
  if (!members.some((member) => member.id === assigneeId)) {
    throw new NotFound(`User ${assigneeId} not found.`);
  }
}

export function checkTitle(title: string): string {
  if (title.trim() === "") throw new Invalid("Title must not be empty.");
  return title;
}

/** A PR address must be an http or https URL. */
export function checkPrUrl(prUrl: string): string {
  if (!/^https?:$/.test(URL.parse(prUrl)?.protocol ?? "")) {
    throw new Invalid("PR address must be an http or https URL.");
  }
  return prUrl;
}

/** A field left out stays as it is. A null `assigneeId` gives the card to nobody. */
export type CardEdit = {
  title?: string;
  description?: string;
  expected?: Partial<CardText>;
  status?: Status;
  assigneeId?: number | null;
};

export type CardText = Pick<StoredCard, "title" | "description">;

export class CardTextConflict extends Error {
  readonly current: CardText;

  constructor({ title, description }: CardText) {
    super("Someone changed this card while you were editing.");
    this.current = { title, description };
  }
}

export function checkEdit(edit: CardEdit): CardEdit {
  if (
    edit.title === undefined &&
    edit.description === undefined &&
    edit.status === undefined &&
    edit.assigneeId === undefined
  ) {
    throw new Invalid("Nothing to update: give at least one field.");
  }
  if (edit.title !== undefined) checkTitle(edit.title);
  if (edit.expected !== undefined && (
    (edit.title !== undefined) !== (edit.expected.title !== undefined) ||
    (edit.description !== undefined) !== (edit.expected.description !== undefined)
  )) {
    throw new Invalid("Give the original text for each text field you edit.");
  }
  return edit;
}

export function cardNotFound(id: number): NotFound {
  return new NotFound(`Card ${id} not found.`);
}

export function prNotFound(id: number): NotFound {
  return new NotFound(`PR ${id} not found.`);
}
