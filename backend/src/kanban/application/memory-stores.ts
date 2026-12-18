import { Invalid } from "../domain/errors.js";
import type { StoredCard } from "../domain/card.js";
import { isDue, knownMerged, prKey } from "../domain/pr.js";
import type { Comment } from "../domain/comment.js";
import { type Project, ProjectKeyConflict } from "../domain/project.js";
import type { CardStore, CommentStore, DefaultFor, FixTicketStore, ProjectStore } from "./ports.js";

// In-memory stores for the use case tests.

export function memoryProjectStore(): ProjectStore {
  const rows = new Map<number, Project>();
  const keys = new Map<string, number>();
  const keyIn = (workspaceId: number, key: string) => `${workspaceId}/${key}`;
  let nextId = 1;
  return {
    async insert(project) {
      const base = project.name.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^(?![A-Z])/, "P").slice(0, 3).padEnd(3, "X");
      let key = base;
      for (let suffix = 2; keys.has(keyIn(project.workspaceId, key)); suffix++) key = base + suffix;
      const row = { id: nextId++, ...project, key, repos: [] };
      keys.set(keyIn(row.workspaceId, key), row.id);
      rows.set(row.id, row);
      return row;
    },
    async find(id) {
      return rows.get(id) ?? null;
    },
    async list(workspaceId) {
      return [...rows.values()].filter((p) => p.workspaceId === workspaceId);
    },
    async resolveLink(workspaceId, { projectId, key, cardId }) {
      if (cardId !== undefined) return null;
      const project = rows.get(key === undefined ? projectId! : keys.get(keyIn(workspaceId, key))!);
      return project?.workspaceId === workspaceId ? { projectId: project.id, key: project.key } : null;
    },
    async setDetails(projectId, details) {
      const row = rows.get(projectId);
      if (!row) return null;
      if (details.key !== undefined && details.key !== row.key) {
        const address = keyIn(row.workspaceId, details.key);
        if (keys.has(address)) throw new ProjectKeyConflict();
        keys.set(address, row.id);
      }
      const project = { ...row, ...details };
      rows.set(row.id, project);
      return project;
    },
    async setDescription(projectId, description) {
      const row = rows.get(projectId);
      if (row) rows.set(projectId, { ...row, description });
    },
    async setRepos(projectId, repos) {
      const row = rows.get(projectId);
      if (row) rows.set(projectId, { ...row, repos: repos.toSorted() });
    },
  };
}

/**
 * `clock` is the time of the claims. `checkedAt` keeps when a check last claimed each PR, by its id.
 * `defaultAgent` stands for identity's default agent of a new card (the SQL of the Postgres store).
 */
export function memoryCardStore(projects: ProjectStore, clock = { now: new Date("2026-01-01T00:00:00.000Z") },
  defaultAgent: (workspaceId: number, defaultFor: DefaultFor) => Promise<number | null> = async () => null): CardStore {
  const rows = new Map<number, StoredCard>();
  const requests = new Map<string, { input: string; id: number }>();
  const checkedAt = new Map<number, Date>();
  let nextId = 1;
  let nextPrId = 1;
  const at = "2026-01-01T00:00:00.000Z";
  return {
    async insert({ clientRequestId, defaultFor, ...card }, checkNewAssignment) {
      const key = clientRequestId && `${card.parentId}/${clientRequestId}`;
      const input = JSON.stringify(card);
      const receipt = key && requests.get(key);
      if (receipt) {
        if (receipt.input !== input) throw new Invalid("This Task request key was used for different input.");
        const saved = rows.get(receipt.id);
        if (!saved) throw new Invalid("The Task created by this request was deleted.");
        return saved;
      }
      checkNewAssignment?.();
      if (card.parentId !== undefined && rows.get(card.parentId)?.status === "done") throw new Invalid("Reopen the Story before adding a Task.");
      const assigneeId = defaultFor === undefined ? card.assigneeId ?? null : await defaultAgent((await projects.find(card.projectId))!.workspaceId, defaultFor);
      const row = { id: nextId++, ...card, isStory: false, parentId: card.parentId ?? null, prs: [], assigneeId, createdAt: at, updatedAt: at };
      rows.set(row.id, row);
      if (key) requests.set(key, { input, id: row.id });
      return row;
    },
    async find(id) {
      return rows.get(id) ?? null;
    },
    async unfinishedTask(storyId) {
      return [...rows.values()].find(card => card.parentId === storyId && card.status !== "done")?.id ?? null;
    },
    async list(projectId, status) {
      return [...rows.values()].filter(
        (c) => c.projectId === projectId && (!status || c.status === status),
      );
    },
    async update(id, changes) {
      const row = rows.get(id);
      if (!row) return null;
      const expected = changes.expected;
      if (expected?.title !== undefined && row.title !== expected.title) return null;
      if (expected?.description !== undefined && row.description !== expected.description) return null;
      const next = {
        ...row,
        title: changes.title ?? row.title,
        description: changes.description ?? row.description,
        status: changes.status ?? row.status,
        assigneeId: changes.assigneeId === undefined ? row.assigneeId : changes.assigneeId,
      };
      rows.set(id, next);
      return next;
    },
    async delete(id) {
      return rows.delete(id);
    },
    async addPr(cardId, url) {
      const row = rows.get(cardId);
      if (row && !row.prs.some((pr) => pr.url === url)) {
        rows.set(cardId, { ...row, prs: [...row.prs, { id: nextPrId++, url, state: null }] });
      }
    },
    async removePr(cardId, prId) {
      const row = rows.get(cardId);
      if (!row?.prs.some((pr) => pr.id === prId)) return false;
      rows.set(cardId, { ...row, prs: row.prs.filter((pr) => pr.id !== prId) });
      return true;
    },
    async claimDuePrs(workspaceId, of) {
      const inWorkspace = (await projects.list(workspaceId)).map((project) => project.id);
      const cards = [...rows.values()].filter((c) => inWorkspace.includes(c.projectId));
      const scope = cards.filter((c) => ("projectId" in of ? c.projectId === of.projectId : c.id === of.cardId));
      const all = cards.flatMap((c) => c.prs);
      const keys = [...new Set(scope.flatMap((c) => c.prs).map(({ url }) => prKey(url)))];
      const rowsOf = (key: string) => all.filter(({ url }) => prKey(url) === key).map(({ state, id }) => ({ state, checkedAt: checkedAt.get(id) ?? null }));
      const merged = keys.filter((key) => knownMerged(rowsOf(key)));
      for (const card of cards) {
        const prs = card.prs.map((pr) => (merged.includes(prKey(pr.url)) ? { ...pr, state: "merged" as const } : pr));
        rows.set(card.id, { ...card, prs });
      }
      const due = keys.filter((key) => isDue(rowsOf(key), clock.now));
      const claimed = all.filter(({ url, state }) => due.includes(prKey(url)) && state !== "merged");
      for (const pr of claimed) checkedAt.set(pr.id, clock.now);
      return claimed.map(({ id, url }) => ({ id, url }));
    },
    async setPrStates(states) {
      for (const row of rows.values()) {
        const prs = row.prs.map((pr) => {
          const saved = states.find(({ id }) => id === pr.id);
          return saved && pr.state !== "merged" ? { ...pr, state: saved.state } : pr;
        });
        rows.set(row.id, { ...row, prs });
      }
    },
    async assignedTo(assigneeIds, workspaceId) {
      const inWorkspace = (await projects.list(workspaceId)).map((project) => project.id);
      return [...rows.values()]
        .filter((c) => c.assigneeId !== null && assigneeIds.includes(c.assigneeId) && inWorkspace.includes(c.projectId))
        .map((c) => c.id);
    },
  };
}

export function memoryCommentStore(): CommentStore {
  const rows: Comment[] = [];
  return {
    async insert(comment) {
      const row = { id: rows.length + 1, ...comment, createdAt: "2026-01-01T00:00:00.000Z" };
      rows.push(row);
      return row;
    },
    async list(cardId) {
      return rows.filter((c) => c.cardId === cardId);
    },
    async find(cardId, commentId) {
      return rows.find((c) => c.cardId === cardId && c.id === commentId) ?? null;
    },
    async mentions(_workspaceId, userId) {
      return rows.filter((c) => c.mention?.id === userId).toReversed().map((c) => ({
        cardId: c.cardId, commentId: c.id, authorName: c.author.name,
      }));
    },
  };
}

/** Writes the fix card and its source comment as one step: a failure in either leaves neither. */
export function memoryFixTicketStore(cards: CardStore, comments: CommentStore): FixTicketStore {
  return {
    async insert(ticket) {
      const card = await cards.insert({
        projectId: ticket.projectId,
        title: ticket.title,
        description: ticket.description,
        status: ticket.status,
      });
      try {
        await comments.insert({ cardId: ticket.sourceCardId, author: ticket.author, body: ticket.comment(card.id) });
      } catch (error) {
        await cards.delete(card.id);
        throw error;
      }
      return card;
    },
  };
}
