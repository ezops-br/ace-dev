import { DEFAULT_STATUS, checkTitle, withAssignee } from "../domain/card.js";
import type { Author } from "../domain/comment.js";
import { Invalid } from "../domain/errors.js";
import { type FailedWorkflow, failedWorkflow } from "../domain/fix.js";
import { type Actor, checkMayPutIn } from "../domain/permission.js";
import { type CardWithRun, withRun } from "../domain/run.js";
import type { Cards } from "./cards.js";
import type { FixTicketStore } from "./ports.js";
import type { PrChecks } from "./prs.js";

export type FixTickets = ReturnType<typeof fixTicket>;

/** The comment the first card gets, built by the entrypoints from the verified facts. */
export type FixComment = (facts: FailedWorkflow, newCardId: number) => string;

const NOT_READ = "ACE could not read the workflow runs of this card. Try again.";
const NOT_FAILED = "GitHub no longer shows this workflow run as failed on this card.";

/**
 * The card of a failed workflow run (step 30). The card page reads the failed run's words from the
 * pipeline answer; here the runs are read again, so the comment names a run that is failed now and
 * a run that changed meanwhile is refused. The card is a normal `todo` card of the same project,
 * given to nobody, and no run is queued; the card and the comment on the first card are saved in
 * one step.
 */
export function fixTicket(
  cards: Pick<Cards, "read">,
  prs: Pick<PrChecks, "pipelines">,
  store: FixTicketStore,
  comment: FixComment,
) {
  return {
    async create(
      workspaceId: number,
      actor: Actor,
      author: Author,
      sourceCardId: number,
      input: { workflowId: number; title: string; description?: string },
    ): Promise<CardWithRun> {
      const source = await cards.read(workspaceId, sourceCardId);
      checkTitle(input.title);
      checkMayPutIn(actor, DEFAULT_STATUS);
      // Read the runs again: the human may have left the dialog open, and the run may have changed.
      const panel = await prs.pipelines(workspaceId, sourceCardId);
      if (panel.state !== "ready") throw new Invalid(NOT_READ);
      const facts = failedWorkflow(panel.groups, input.workflowId);
      if (!facts) throw new Invalid(NOT_FAILED);
      const saved = await store.insert({
        projectId: source.projectId,
        title: input.title,
        description: input.description ?? "",
        status: DEFAULT_STATUS,
        sourceCardId,
        author,
        comment: (newCardId) => comment(facts, newCardId),
      });
      // A new card has no assignee and no run, and a `todo` card waits for nobody.
      return withRun(withAssignee(saved, []), null, actor);
    },
  };
}
