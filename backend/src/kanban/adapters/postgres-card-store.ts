import type { Pool, PoolClient } from "pg";
import type { CardStore } from "../application/ports.js";
import type { CardPr, Status, StoredCard } from "../domain/card.js";
import { Invalid } from "../domain/errors.js";
import { PR_CHECK_SECONDS } from "../domain/pr.js";

type Row = {
  id: number;
  project_id: number;
  is_story: boolean;
  parent_id: number | null;
  title: string;
  description: string;
  status: Status;
  prs: CardPr[];
  labels: { id: number; name: string }[];
  manual_rank: number | null;
  review_occurrence: number;
  assignee_id: number | null;
  created_at: Date;
  updated_at: Date;
};

const COLUMNS = `c.id, c.project_id, c.is_story, c.parent_id, c.title, c.description, c.status, c.assignee_id, c.created_at, c.updated_at,
  c.manual_rank, c.review_occurrence,
  COALESCE((SELECT json_agg(json_build_object('id', l.id, 'name', l.name) ORDER BY lower(l.name), l.id)
    FROM card_labels cl JOIN project_labels l ON l.id = cl.label_id WHERE cl.card_id = c.id), '[]') AS labels,
  COALESCE((SELECT json_agg(json_build_object('id', p.id, 'url', p.url, 'state', p.state) ORDER BY p.id)
    FROM card_prs p WHERE p.card_id = c.id), '[]') AS prs`;

function toCard(row: Row): StoredCard {
  return {
    id: row.id,
    projectId: row.project_id,
    isStory: row.is_story,
    parentId: row.parent_id,
    title: row.title,
    description: row.description,
    status: row.status,
    prs: row.prs,
    labels: row.labels,
    manualRank: row.manual_rank,
    reviewOccurrence: row.review_occurrence,
    assigneeId: row.assignee_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

// Database guards also protect older clients and a human review written in another transaction.
export function storyError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "P0034") throw new Invalid(error.message);
    if (error.code === "23503" && "constraint" in error && error.constraint === "cards_parent_id_fkey") {
      throw new Invalid("Delete the Tasks before deleting their Story.");
    }
  }
  throw error;
}

type NewCard = Parameters<CardStore["insert"]>[0];

// The workspace of the new card, for its default agent ($1 is the project).
const WORKSPACE = "(SELECT workspace_id FROM projects WHERE id = $1)";

/** The same insert for flat cards, publisher transactions, and child Tasks. */
async function insert(db: Pool | PoolClient, card: NewCard, checkNewAssignment?: () => void) {
  checkNewAssignment?.();
  // The same rule as the default agent of identity: the chosen agent; with a managed agent, else ACE.
  const assignment = card.defaultFor === undefined ? "$6" : card.defaultFor.managedAgent
    ? `coalesce(chosen_card_agent(${WORKSPACE}, $6), workspace_ace(${WORKSPACE}))`
    : `chosen_card_agent(${WORKSPACE}, $6)`;
  const { rows } = await db.query<Row>(
    `WITH c AS (INSERT INTO cards (project_id, title, description, status, parent_id, assignee_id)
       VALUES ($1, $2, $3, $4, $5, ${assignment}) RETURNING *)
     SELECT ${COLUMNS} FROM c`,
    [card.projectId, card.title, card.description, card.status, card.parentId ?? null, card.defaultFor?.humanId ?? card.assigneeId ?? null],
  ).catch(storyError);
  return toCard(rows[0]!);
}

// The parent lock serializes both receipt creation and ordinary Story closure.
async function requestedTask(client: PoolClient, card: NewCard, checkNewAssignment?: () => void) {
  const { clientRequestId, parentId, defaultFor: _defaultFor, ...input } = card;
  const parent = await client.query(
    "SELECT id FROM cards WHERE id = $1 AND project_id = $2 AND is_story FOR NO KEY UPDATE",
    [parentId, card.projectId]);
  if (!parent.rowCount) throw new Invalid("Choose a root Story in this project.");
  // Older receipts did not distinguish an omitted assignee from explicit null.
  // New receipts keep the caller's intent even when their default changes between retries.
  const values = [parentId, clientRequestId, { ...input, assignmentVersion: 1 }];
  const { rows } = await client.query<{ task_id: number | null; matches: boolean }>(
    `SELECT task_id, CASE WHEN input ? 'assignmentVersion' THEN input = $3::jsonb
       ELSE (jsonb_build_object('assigneeId', NULL) || input) = (jsonb_build_object('assigneeId', NULL) || ($3::jsonb - 'assignmentVersion'))
       END AS matches FROM story_task_requests WHERE story_id = $1 AND request_id = $2`, values);
  const receipt = rows[0];
  if (receipt) {
    if (!receipt.matches) throw new Invalid("This Task request key was used for different input.");
    const saved = receipt.task_id !== null && await postgresCardStore(client).find(receipt.task_id);
    if (!saved) throw new Invalid("The Task created by this request was deleted.");
    return saved;
  }
  const created = await insert(client, card, checkNewAssignment);
  await client.query(
    "INSERT INTO story_task_requests(story_id,request_id,input,task_id) VALUES ($1,$2,$3,$4)", [...values, created.id]);
  return created;
}

export function postgresCardStore(pool: Pool | PoolClient): CardStore {
  return {
    async insert(card, checkNewAssignment) {
      if (!card.clientRequestId) return insert(pool, card, checkNewAssignment);
      if ("release" in pool) return requestedTask(pool, card, checkNewAssignment);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const saved = await requestedTask(client, card, checkNewAssignment);
        await client.query("COMMIT");
        return saved;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },

    async find(id) {
      const { rows } = await pool.query<Row>(`SELECT ${COLUMNS} FROM cards c WHERE c.id = $1`, [id]);
      return rows[0] ? toCard(rows[0]) : null;
    },

    async unfinishedTask(storyId) {
      const { rows } = await pool.query<{ id: number }>(
        "SELECT id FROM cards WHERE parent_id = $1 AND status <> 'done' ORDER BY id LIMIT 1", [storyId]);
      return rows[0]?.id ?? null;
    },

    async list(projectId, status) {
      const { rows } = await pool.query<Row>(
        `SELECT ${COLUMNS} FROM cards c WHERE c.project_id = $1 AND ($2::text IS NULL OR c.status = $2) ORDER BY c.id`,
        [projectId, status ?? null],
      );
      return rows.map(toCard);
    },

    async update(id, changes) {
      const { rows } = await pool.query<Row>(
        `WITH c AS (
           UPDATE cards SET
             title = COALESCE($2, title),
             description = COALESCE($3, description),
             status = COALESCE($4, status),
             assignee_id = CASE WHEN $5 THEN $6 ELSE assignee_id END,
             updated_at = now()
           WHERE id = $1
             AND ($7::text IS NULL OR title = $7)
             AND ($8::text IS NULL OR description = $8)
           RETURNING *)
         SELECT ${COLUMNS} FROM c`,
        [
          id,
          changes.title ?? null,
          changes.description ?? null,
          changes.status ?? null,
          changes.assigneeId !== undefined,
          changes.assigneeId ?? null,
          changes.expected?.title ?? null,
          changes.expected?.description ?? null,
        ],
      ).catch(storyError);
      return rows[0] ? toCard(rows[0]) : null;
    },

    async delete(id) {
      const { rowCount } = await pool.query("DELETE FROM cards WHERE id = $1", [id]).catch(storyError);
      return rowCount === 1;
    },

    async assignedTo(assigneeIds, workspaceId) {
      const { rows } = await pool.query<{ id: number }>(
        `SELECT c.id FROM cards c JOIN projects p ON p.id = c.project_id
         WHERE c.assignee_id = ANY($1::int[]) AND p.workspace_id = $2 ORDER BY c.id`,
        [assigneeIds, workspaceId],
      );
      return rows.map((row) => row.id);
    },

    async addPr(cardId, url) {
      await pool.query("INSERT INTO card_prs (card_id, url) VALUES ($1, $2) ON CONFLICT (card_id, url) DO NOTHING", [
        cardId,
        url,
      ]);
    },

    async removePr(cardId, prId) {
      const { rowCount } = await pool.query("DELETE FROM card_prs WHERE id = $1 AND card_id = $2", [prId, cardId]);
      return rowCount === 1;
    },

    // isDue, knownMerged and prKey in domain/pr.ts, in two statements. Each locks its rows in id
    // order, so two checks never wait for each other in a circle. First, the rows of a key of the
    // scope that is known as merged take the final word. Then the claim, one statement: the keys of
    // the scope that are due in the workspace, then every row of those keys. The last check is
    // tested again on each locked row: a claim that waited for another one on the same rows finds
    // them checked and drops them, so two callers never get the same PR.
    async claimDuePrs(workspaceId, of) {
      const [scope, id] = "projectId" in of ? ["project_id", of.projectId] : ["card_id", of.cardId];
      const linked = `linked AS (
           SELECT p.id, p.state, p.checked_at, c.id AS card_id, c.project_id, lower(regexp_replace(p.url, '/$', '')) AS key
           FROM card_prs p JOIN cards c ON c.id = p.card_id JOIN projects j ON j.id = c.project_id
           WHERE j.workspace_id = $1)`;
      await pool.query(
        `WITH ${linked}
         UPDATE card_prs SET state = 'merged'
         WHERE id IN (
           SELECT p.id FROM card_prs p JOIN linked l ON l.id = p.id
           WHERE p.state IS DISTINCT FROM 'merged' AND l.key IN (
             SELECT key FROM linked GROUP BY key HAVING bool_or(${scope} = $2) AND bool_or(state = 'merged'))
           ORDER BY p.id FOR UPDATE OF p)`,
        [workspaceId, id],
      );
      const { rows } = await pool.query<{ id: number; url: string }>(
        `WITH ${linked},
         due AS (
           SELECT key FROM linked GROUP BY key
           HAVING bool_or(${scope} = $2) AND bool_and(state IS DISTINCT FROM 'merged')
             AND bool_and(checked_at IS NULL OR checked_at <= now() - make_interval(secs => $3)))
         UPDATE card_prs SET checked_at = now()
         WHERE id IN (
           SELECT p.id FROM card_prs p JOIN linked l ON l.id = p.id
           WHERE l.key IN (SELECT key FROM due) AND p.state IS DISTINCT FROM 'merged'
             AND (p.checked_at IS NULL OR p.checked_at <= now() - make_interval(secs => $3))
           ORDER BY p.id FOR UPDATE OF p)
         RETURNING id, url`,
        [workspaceId, id, PR_CHECK_SECONDS],
      );
      return rows;
    },

    async setPrStates(states) {
      if (states.length === 0) return;
      await pool.query(
        `UPDATE card_prs p SET state = s.state
         FROM unnest($1::int[], $2::text[]) AS s(id, state)
         WHERE p.id = s.id AND p.state IS DISTINCT FROM 'merged'`,
        [states.map(({ id }) => id), states.map(({ state }) => state)],
      );
    },
  };
}
