import type { Workflow } from "../../github/domain/workflow.js";
import type { Card } from "../domain/card.js";
import type { FailedWorkflow } from "../domain/fix.js";
import type { MergeGroup, MergePanel } from "../application/prs.js";

// The words of a fix card (step 30), built here from the facts the server verified: the run is
// failed and its merge commit is known, so the human reads what broke and the agent gets the
// command that shows why. `fix-card.md` holds the exact words.

/** The words of a fix card, as the New ticket dialog shows them. */
export type FixPrefill = { title: string; description: string };

/** One workflow run as the pipeline answer shows it: the failed ones carry a fix card's words. */
export type FixPanelWorkflow = Workflow & { fix?: FixPrefill };

/** One PR of the pipeline answer, without the merge commit used only to build the words. */
export type FixPanelGroup = Omit<MergeGroup, "mergeSha" | "workflows"> & { workflows?: FixPanelWorkflow[] };

/** The pipeline answer the card page reads. */
export type FixPanel = Omit<MergePanel, "groups"> & { groups: FixPanelGroup[] };

/** "api #151" for a GitHub pull request address. Its parts are the owner, the repository and the number. */
const PULL = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/([1-9]\d{0,9})\/?$/i;

function pullParts(url: string) {
  const match = PULL.exec(url);
  return match ? { owner: match[1]!, repository: match[2]!, number: match[3]! } : null;
}

/** The label the panel shows: "api #151". */
export function prLabel(url: string): string {
  const pull = pullParts(url);
  return pull ? `${pull.repository} #${pull.number}` : "the pull request";
}

/** The repository as the commands name it: "acme/api". */
function repositoryOf(url: string): string {
  const pull = pullParts(url);
  return pull ? `${pull.owner}/${pull.repository}` : url;
}

/** The words of the New ticket dialog for a failed run: the title and the description. */
export function fixPrefill(facts: FailedWorkflow, source: Pick<Card, "id" | "title">): FixPrefill {
  const label = prLabel(facts.prUrl);
  const repository = repositoryOf(facts.prUrl);
  const description = [
    `The GitHub Actions workflow "${facts.workflow.name}" failed after ${label} was merged.`,
    "",
    `Repository: ${repository}`,
    `Workflow run: ${facts.workflow.url}`,
    `Commit: ${facts.mergeSha.slice(0, 7)}, the merge of ${facts.prUrl}`,
    `Made from: #${source.id} ${source.title}`,
    "",
    "Find why it failed, fix it, and open a pull request.",
    `To read the log of the failed steps: gh run view ${facts.workflow.id} --repo ${repository} --log-failed`,
  ];
  return { title: `Fix "${facts.workflow.name}" after ${label}`, description: description.join("\n") };
}

/** The comment the first card gets, naming the new card. */
export function fixComment(facts: FailedWorkflow, newCardId: number): string {
  return `Made #${newCardId} to fix the failed workflow "${facts.workflow.name}" of ${prLabel(facts.prUrl)}.`;
}

/**
 * The panel the card page reads, with the words of a fix card on each failed run. A run that did
 * not fail gets no words, so no other row can open a card. The merge commit is used to build them
 * and is not part of the answer: the browser needs only the words.
 */
export function withFixPrefills(panel: MergePanel, source: Pick<Card, "id" | "title">): FixPanel {
  return {
    ...panel,
    groups: panel.groups.map(({ mergeSha, workflows, ...group }) => ({
      ...group,
      ...(workflows
        ? {
            workflows: workflows.map((workflow) =>
              workflow.result === "failed" && mergeSha
                ? { ...workflow, fix: fixPrefill({ workflow, prUrl: group.url, mergeSha }, source) }
                : workflow,
            ),
          }
        : {}),
    })),
  };
}
