import { useQuery } from "@tanstack/react-query";
import { GitPullRequest } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link } from "react-router";
import {
  type MergeGroup,
  type MergePanel,
  PR_STATE_WORDS,
  type Pr,
  REVIEW_STATE_WORDS,
  type ReviewGroup,
  type ReviewPanel,
  api,
  prLabel,
} from "../api";
import { REVIEW_RETRY_MS, mergePollDelay, panelNote, pullHint, reviewNeedsPerson } from "./card/pr-panel";
import { type FixRun, FixWorkflowAction } from "./FixWorkflowAction";
import { WAITING_DOT } from "./RunLine";

/**
 * What ran after the merge of each PR of the card, read when the page opens and again while GitHub
 * is not final (see `mergePollDelay`). Nothing is stored.
 */
export function useMergeWorkflows(w: number, id: number, prs: Pr[] | undefined, userId?: number) {
  return useQuery({
    queryKey: ["merge-workflows", userId, w, id, prs?.map((pr) => [pr.id, pr.url])],
    enabled: userId !== undefined && !!prs?.length,
    queryFn: ({ signal }) => api.pipelines(w, id, signal),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: (query) => mergePollDelay(query.state.data, query.state.error),
  });
}

/**
 * The review and conflicts of the card's open PRs, read when the page opens. A PR whose conflicts
 * GitHub still computes gets one more ask after 5 seconds, or after GitHub's longer backoff when a
 * partial answer carries one; if it is still not known, its words stay. Each PR is retried at most
 * once in a visit, and the lines of its siblings stay. A read that fails leaves the PR's hint in place.
 */
export function usePrReviews(w: number, id: number, prs: Pr[] | undefined, userId?: number) {
  const reviews = useQuery({
    queryKey: ["pr-reviews", userId, w, id, prs?.map((pr) => [pr.id, pr.url])],
    enabled: userId !== undefined && !!prs?.length,
    queryFn: ({ signal }) => api.reviews(w, id, signal),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const checking =
    reviews.data?.state === "ready"
      ? reviews.data.groups.filter((group) => group.conflicts === "checking").map((group) => group.id)
      : [];
  const checkingKey = checking.join(",");
  // A partial answer can carry GitHub's longer backoff: the one extra ask must not come sooner.
  const backoff = Math.max(REVIEW_RETRY_MS, reviews.data?.retryAfterMs ?? 0);
  // One more ask for each PR GitHub is still checking; a second "not known" keeps its words.
  // A PR is marked asked only when the ask fires, so a cleanup before it does not lose the retry.
  const asked = useRef(new Set<number>());
  const { refetch } = reviews;
  useEffect(() => {
    const fresh = checking.filter((prId) => !asked.current.has(prId));
    if (fresh.length === 0) return;
    const timer = setTimeout(() => {
      for (const prId of fresh) asked.current.add(prId);
      void refetch();
    }, backoff);
    return () => clearTimeout(timer);
    // `checking` is rebuilt on every render: its key says when it changed.
  }, [checkingKey, backoff, refetch]);
  return reviews;
}

const DOTS = {
  running: "bg-primary ring-3 ring-primary/22",
  passed: "bg-success",
  failed: "bg-destructive-text",
  cancelled: "bg-border-strong",
};
const RESULT_WORDS = { running: "Running", passed: "Passed", failed: "Failed", cancelled: "Cancelled" };

type CardAddress = { workspaceId: number; cardId: number };

function WorkflowRow({ run, ...address }: { run: FixRun } & CardAddress) {
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span aria-hidden className={`mx-[3px] size-2 shrink-0 rounded-full ${run.result ? DOTS[run.result] : "bg-border-strong"}`} />
      <a
        className="min-w-0 truncate font-medium text-primary underline-offset-3 hover:underline"
        href={run.url}
        title={run.url}
        target="_blank"
        rel="noreferrer"
      >
        {run.name}
      </a>
      <span
        className={`shrink-0 ${run.result === "failed" ? "font-semibold text-destructive-text" : "text-muted-foreground"}`}
      >
        {run.result ? RESULT_WORDS[run.result] : "Result unavailable"}
      </span>
      {run.result === "failed" && run.fix && <FixWorkflowAction {...address} workflowId={run.id} fix={run.fix} />}
    </li>
  );
}

/** Shared wording for the live card panel and a saved PR report. */
export function PullConflict({ state, base }: { state?: string; base?: string }) {
  if (state === "conflicts") {
    return <span className="font-semibold text-move">
      {base ? <>Conflicts with <span className="font-mono text-[13px]">{base}</span></> : "Conflicts reported"}
    </span>;
  }
  return <span className="text-muted-foreground">
    {state === "checking" ? "Checking for conflicts" : state === "none" ? "No conflicts" : "Not reported"}
  </span>;
}

/**
 * The line under an open PR: its review, then its conflicts. Orange when a person must act
 * (changes requested, conflicts), grey when not. No button: review and merge stay on GitHub.
 */
function ReviewLine({ review }: { review: ReviewGroup }) {
  const need = reviewNeedsPerson(review);
  return (
    <>
      <p className={`flex items-start text-sm ${need ? "gap-1" : "gap-2"}`}>
        <span
          aria-hidden
          className={`mt-1.5 size-2 shrink-0 rounded-full ${need ? WAITING_DOT : "bg-muted-foreground"}`}
        />
        <span className="min-w-0 wrap-break-word">
          <span className={review.review === "changes_requested" ? "font-semibold text-move" : ""}>
            {REVIEW_STATE_WORDS[review.review]}
          </span>
          {" · "}
          <PullConflict state={review.conflicts} base={review.base} />
        </span>
      </p>
      {need && <p className="text-[13px] text-muted-foreground">Review and merge happen on GitHub.</p>}
    </>
  );
}

function PullGroup({ group, review, ...address }: { group: MergeGroup; review?: ReviewGroup } & CardAddress) {
  const open = group.state === "open" || group.state === "draft";
  return (
    <div>
      <div className="flex min-h-8 items-center gap-2.5 px-5 pt-3.5 pb-1 text-sm md:px-6">
        <GitPullRequest size={16} className="shrink-0 text-muted-foreground" />
        <a
          href={group.url}
          title={group.url}
          target="_blank"
          rel="noreferrer"
          className="min-w-0 truncate font-mono text-[13px] font-medium text-primary underline-offset-3 hover:underline"
        >
          {prLabel(group.url)}
        </a>
        {group.state && <span className="shrink-0 text-muted-foreground">{PR_STATE_WORDS[group.state]}</span>}
      </div>
      {group.workflows?.length ? (
        <ul className="flex flex-col gap-2 pr-5 pb-4 pl-[46px] md:pr-6 md:pl-[50px]">
          {group.workflows.map((run) => (
            <WorkflowRow key={run.id} run={run} {...address} />
          ))}
        </ul>
      ) : (
        <div className="flex flex-col gap-2 pr-5 pb-4 pl-[46px] md:pr-6 md:pl-[50px]">
          {open && review ? <ReviewLine review={review} /> : <p className="text-sm text-muted-foreground">{pullHint(group)}</p>}
        </div>
      )}
    </div>
  );
}

/**
 * The Pull requests panel of the card page: each PR with its state word, then what ran after its
 * merge, or the review line when it is open.
 */
export function PullRequests(props: {
  owner: boolean;
  panel?: MergePanel;
  error: Error | null;
  reviews?: ReviewPanel;
} & CardAddress) {
  const note = panelNote({ panel: props.panel, error: props.error, owner: props.owner });
  // A failed or empty read leaves each open PR's hint in place: no extra line.
  const byId = new Map((props.reviews?.state === "ready" ? props.reviews.groups : []).map((review) => [review.id, review]));

  return (
    <section aria-label="Pull requests" className="mt-4 rounded-xl border bg-card">
      <h2 className="px-5 pt-4 pb-1 text-base font-semibold md:px-6">Pull requests</h2>
      {note ? (
        <p className="px-5 pt-2 pb-5 text-sm text-muted-foreground md:px-6">
          {note.text}
          {note.connect && (
            <>
              {" "}
              <Link className="font-medium text-primary hover:underline" to={`/w/${props.workspaceId}/integrations`}>
                Integrations
              </Link>
            </>
          )}
        </p>
      ) : (
        <div className="divide-y">
          {props.panel?.groups.map((group) => (
            <PullGroup key={group.id} group={group} review={byId.get(group.id)} workspaceId={props.workspaceId} cardId={props.cardId} />
          ))}
        </div>
      )}
    </section>
  );
}
