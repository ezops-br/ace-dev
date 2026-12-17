import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { PR_CHECK_CARD_MS, REFRESH_MS, STATUSES, type Status, api, repeat } from "../api";
import { stopsWork } from "../card";
import { CommentThread, when } from "../components/card/Comments";
import { CardLabels } from "../components/card/CardLabels";
import { StoryPanel } from "../components/card/StoryPanel";
import { Assignee, LinkedPrs } from "../components/card/Details";
import { CardTextFeedback, useCardTextEdit } from "../components/card/TextEdit";
import { AnswerAgent, ReviewHistory, YourMove } from "../components/card/YourMove";
import { DeleteCardDialog } from "../components/DeleteCardDialog";
import { MoveCardDialog } from "../components/MoveCardDialog";
import { PullRequests, useMergeWorkflows, usePrReviews } from "../components/PullRequests";
import { RunLine } from "../components/RunLine";
import { Shell } from "../components/Shell";
import { useMedia } from "../media";

const TABS = [
  { name: "overview", label: "Overview" },
  { name: "comments", label: "Comments" },
] as const;

export function CardPage({ workspaceId, cardId, board }: { workspaceId: number; cardId: number; board: string }) {
  const [search] = useSearchParams();
  const { hash } = useLocation();
  const commentParam = /^#comment-([1-9]\d*)$/.exec(hash)?.[1] ?? search.get("comment");
  const commentId = commentParam && /^[1-9]\d*$/.test(commentParam) ? Number(commentParam) : null;
  return (
    <CardDetail key={`${workspaceId}/${cardId}/${commentId}`} workspaceId={workspaceId} cardId={cardId} commentId={commentId} board={board} />
  );
}

function CardDetail({ workspaceId, cardId, commentId, board }: { workspaceId: number; cardId: number; commentId: number | null; board: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const me = useQuery({ queryKey: ["me"], queryFn: api.me }).data;
  const myId = me?.user.id;
  const title = useCardTextEdit(workspaceId, cardId, "title");
  const description = useCardTextEdit(workspaceId, cardId, "description");
  const [deleting, setDeleting] = useState(false);
  // The status picked in the Status field, while the question before a move that stops work is open.
  const [movingTo, setMovingTo] = useState<Status | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]["name"]>(commentId ? "comments" : "overview");
  // From 1024px: the main area and a side panel. Under it: one column.
  const twoColumns = useMedia("(min-width: 1024px)");

  const query = useQuery({
    queryKey: ["card", workspaceId, cardId],
    queryFn: () => api.card(workspaceId, cardId),
    refetchInterval: REFRESH_MS,
  });
  const workflows = useMergeWorkflows(workspaceId, cardId, query.data?.prs, myId);
  // Read live when the page opens: only the open PRs get a review line; nothing is stored.
  const reviews = usePrReviews(workspaceId, cardId, query.data?.prs, myId);
  const comments = useQuery({
    queryKey: ["comments", workspaceId, cardId],
    queryFn: () => api.comments(workspaceId, cardId),
    refetchInterval: REFRESH_MS,
  });
  // The server reads the PR states from GitHub on its own route: when the page opens, every minute,
  // and after a PR is added. When it read one, the card is asked again for the new word. It never
  // shows an error: the links work without the word.
  const checkPrs = useCallback(
    () =>
      api.checkCardPrs(workspaceId, cardId).then(
        ({ checked }) => {
          if (checked > 0) void queryClient.invalidateQueries({ queryKey: ["card", workspaceId, cardId], exact: true });
        },
        () => {},
      ),
    [workspaceId, cardId, queryClient],
  );
  useEffect(() => repeat(checkPrs, PR_CHECK_CARD_MS), [checkPrs]);
  // Moving, assigning and clicking Start can all start a run. Show the result of the latest attempt.
  const runEdit = useMutation({
    mutationFn: ({
      fromStart,
      ...edit
    }: { status: Status; fromStart?: boolean } | { assigneeId: number | null; fromStart?: never }) =>
      api.updateCard(workspaceId, cardId, edit),
    onSuccess: (saved) => queryClient.setQueryData(["card", workspaceId, cardId], saved),
    // The card edit can be saved even if ACE refuses to start its agent.
    onError: () => queryClient.invalidateQueries({ queryKey: ["card", workspaceId, cardId], exact: true }),
  });

  // A deep link must pass a fresh membership check before showing any cached text.
  const card = query.error || (commentId !== null && !query.isFetchedAfterMount) ? undefined : query.data;
  const members = useQuery({
    queryKey: ["members", workspaceId], queryFn: () => api.members(workspaceId), enabled: card !== undefined,
  });
  const thread = comments.error || (commentId !== null && !comments.isFetchedAfterMount) ? undefined : comments.data;
  // The newest comment an agent wrote: its result, shown next to the review decision.
  const result = thread?.findLast((comment) => comment.author.kind === "agent" && !comment.isRunFailure);
  const titleText =
    "font-display text-[26px] leading-[1.2] font-bold wrap-break-word whitespace-pre-wrap md:text-[30px]";

  const back = (
    <Link
      to={board}
      // Under 768px the back button is in the header.
      className={`w-fit items-center gap-2 rounded-full text-sm text-muted-foreground hover:text-foreground ${twoColumns ? "flex" : "mb-4 hidden md:flex"}`}
    >
      <ChevronLeft size={16} /> Back to the board
    </Link>
  );
  const loadState = query.error ? (
    <p role="alert" className="error-text">
      {query.error.message}
    </p>
  ) : (
    !card && <p className="text-[15px] text-muted-foreground">Loading.</p>
  );
  // The title and what waits for the human.
  const head = card && (
    <>
      <p className="font-mono text-[13px] text-muted-foreground">#{card.id}</p>
      {/* The hidden text under the field has the same words, so the field is as high as its lines. */}
      <div className="mt-2 flex flex-wrap items-start gap-x-6 gap-y-2">
        <div className="-ml-2 grid min-w-0 flex-[1_1_min(100%,18rem)] grid-cols-[minmax(0,1fr)]">
          <span aria-hidden className={`invisible col-start-1 row-start-1 border border-transparent px-2 py-1 ${titleText}`}>
            {title.draft?.value ?? card.title}{" "}
          </span>
          <textarea
            aria-label="Title"
            rows={1}
            className={`col-start-1 row-start-1 resize-none overflow-hidden rounded-md border border-transparent bg-transparent px-2 py-1 hover:border-input focus:border-input focus:bg-card ${titleText}`}
            value={title.draft?.value ?? card.title}
            readOnly={title.pending}
            onFocus={() => title.begin(card.title)}
            // A title has no line break.
            onChange={(event) => title.change(event.target.value.replace(/\n/g, " "))}
            onBlur={title.save}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              event.currentTarget.blur();
            }}
          />
        </div>
      </div>
      <CardTextFeedback edit={title} field="title" />
      {!!card.reviewOccurrence && <YourMove key={cardId} open={card.status === "review"} occurrence={card.reviewOccurrence} workspaceId={workspaceId} cardId={cardId} result={result} />}
      {!!card.reviewOccurrence && <ReviewHistory workspaceId={workspaceId} cardId={cardId} />}
      {/* The key makes a new wait start with an empty field and no old error. */}
      <AnswerAgent key={card.run?.wait?.text} workspaceId={workspaceId} card={card} />
    </>
  );
  const tabs = card && (
    <>
      <div role="tablist" className="mt-6 mb-4 flex gap-1 border-b">
        {TABS.map(({ name, label }) => (
          <button
            key={name}
            type="button"
            role="tab"
            id={`tab-${name}`}
            aria-controls={`panel-${name}`}
            aria-selected={tab === name}
            tabIndex={tab === name ? 0 : -1}
            className={`-mb-px border-b-2 px-3 py-2.5 text-[15px] font-medium ${tab === name ? "border-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
            onClick={() => setTab(name)}
            // Left and Right go to the other tab and choose it.
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              const other = name === "overview" ? "comments" : "overview";
              setTab(other);
              document.getElementById(`tab-${other}`)?.focus();
            }}
          >
            {label}
            {name === "comments" && thread && (
              <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{thread.length}</span>
            )}
          </button>
        ))}
      </div>
      {comments.error && (
        <p role="alert" className="error-text mb-4">
          {comments.error.message}
        </p>
      )}

      {tab === "comments" && (
        <div role="tabpanel" id="panel-comments" aria-labelledby="tab-comments">
          {thread ? (
            <CommentThread workspaceId={workspaceId} cardId={cardId} comments={thread} commentId={commentId} />
          ) : (
            !comments.error && <p className="text-[15px] text-muted-foreground">Loading.</p>
          )}
        </div>
      )}
      {tab === "overview" && (
        <div role="tabpanel" id="panel-overview" aria-labelledby="tab-overview">
          <section className="rounded-xl border bg-card p-5 md:p-6">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">Description</h2>
              {description.draft === null && (
                <button
                  type="button"
                  className="-mr-2 h-8 rounded-full px-3 text-sm font-semibold hover:bg-muted"
                  onClick={() => description.begin(card.description)}
                >
                  Edit
                </button>
              )}
            </div>
            {description.draft === null ? (
              <p
                className={`mt-4 text-[15px] leading-[1.55] wrap-break-word whitespace-pre-wrap ${card.description ? "" : "text-muted-foreground"}`}
              >
                {card.description || "No description."}
              </p>
            ) : (
              <>
                <textarea
                  aria-label="Description"
                  className="field mt-4 h-auto resize-y py-2.5"
                  rows={8}
                  autoFocus
                  value={description.draft.value}
                  readOnly={description.pending}
                  onChange={(event) => description.change(event.target.value)}
                />
                <CardTextFeedback edit={description} field="description" />
                {description.conflict === undefined && (
                  <div className="mt-3 flex gap-2">
                    <button type="button" className="btn-primary" disabled={description.pending} onClick={description.save}>
                      {description.pending ? "Saving..." : "Save"}
                    </button>
                    <button type="button" className="btn-text" disabled={description.pending} onClick={description.discard}>
                      Cancel
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
          <StoryPanel key={card.id} workspaceId={workspaceId} card={card} myId={myId} />
          {card.prs.length > 0 && (
            <PullRequests
              workspaceId={workspaceId}
              cardId={cardId}
              owner={me?.workspaces.find((workspace) => workspace.id === workspaceId)?.role === "owner"}
              panel={workflows.data}
              error={workflows.error}
              reviews={reviews.data}
            />
          )}
        </div>
      )}
    </>
  );
  const canStart = myId !== undefined && card?.startBy === myId;
  const fromStart = runEdit.variables?.fromStart;
  const fromAssignee = runEdit.variables !== undefined && "assigneeId" in runEdit.variables;
  const statusError = !fromAssignee && runEdit.error && (
    <p role="alert" className="error-text mt-2">
      {runEdit.error.message}
    </p>
  );
  // Status, the run line and Start. In the side panel, or in a panel of its own above the tabs.
  const statusPart = card && (
    <section className={`py-5 ${twoColumns ? "mt-5 border-t" : ""}`}>
      <label className="label font-semibold" htmlFor="status">
        Status
      </label>
      <select
        id="status"
        className="field bg-muted disabled:opacity-60"
        disabled={runEdit.isPending}
        value={card.status}
        onChange={(event) => {
          const to = event.target.value as Status;
          if (stopsWork(card, to)) setMovingTo(to);
          else runEdit.mutate({ status: to });
        }}
      >
        {STATUSES.map((status) => (
          <option key={status.value} value={status.value}>
            {status.label}
          </option>
        ))}
      </select>
      {!fromStart && statusError}
      <RunLine detail workspaceId={workspaceId} card={card} className="mt-3" />
      {canStart && (
        <>
          <button
            type="button"
            className="btn-quiet mt-3 w-full"
            disabled={runEdit.isPending}
            onClick={() => runEdit.mutate({ status: card.status, fromStart: true })}
          >
            <span className="truncate">
              {fromStart && runEdit.isPending ? "Starting..." : `Start ${card.assignee?.name}`}
            </span>
          </button>
          {fromStart && statusError}
          {fromStart && statusError && card.assignee?.start === "cloud" && (
            <Link
              to={`/w/${workspaceId}/agents`}
              className="mt-1 block w-fit text-sm font-medium text-primary hover:underline"
            >
              Open My agents
            </Link>
          )}
        </>
      )}
    </section>
  );
  // Details, Linked and Delete card. In the side panel, or in a panel of its own under the content.
  const detailsPart = card && (
    <>
      <section className="border-t py-5">
        <h2 className="mb-3 text-sm font-semibold">Details</h2>
        <dl className="grid grid-cols-[84px_1fr] items-center gap-y-2.5 text-sm">
          <Assignee
            members={members}
            assignee={card.assignee}
            value={card.assignee?.id ?? null}
            saving={runEdit.isPending}
            saveError={fromAssignee ? runEdit.error : null}
            onSave={(assigneeId) => runEdit.mutate({ assigneeId })}
          />
          <dt className="text-muted-foreground">Created</dt>
          <dd>{when(card.createdAt)}</dd>
          <dt className="text-muted-foreground">Updated</dt>
          <dd>{when(card.updatedAt)}</dd>
        </dl>
      </section>
      <CardLabels key={card.id} workspaceId={workspaceId} card={card} />
      <LinkedPrs workspaceId={workspaceId} card={card} onAdded={() => void checkPrs()} />
      <div className={`border-t pt-5 ${twoColumns ? "" : "pb-5"}`}>
        <button
          type="button"
          className="-ml-3 inline-flex h-8 items-center gap-2 rounded-full px-3 text-sm font-semibold text-destructive-text hover:bg-destructive/5"
          onClick={() => setDeleting(true)}
        >
          <Trash2 size={16} /> Delete card
        </button>
      </div>
    </>
  );
  const content = (
    <>
      {head}
      {!twoColumns && card && <div className="mt-6 rounded-xl border bg-card px-5 md:px-6">{statusPart}</div>}
      {tabs}
      {!twoColumns && card && (
        <div className="mt-6 rounded-xl border bg-card px-5 *:first:border-t-0 md:px-6">{detailsPart}</div>
      )}
    </>
  );

  return (
    <Shell workspaceId={workspaceId} projectId={card?.projectId} cardId={cardId}>
      {twoColumns ? (
        <div className="flex min-h-full">
          <div className="min-w-0 flex-1 px-8 py-8">
            {loadState}
            <div className="max-w-[1010px]">{content}</div>
          </div>
          <aside className="w-[332px] shrink-0 border-l bg-card px-6 py-5">
            {back}
            {statusPart}
            {detailsPart}
          </aside>
        </div>
      ) : (
        <div className="px-4 py-5 md:px-8 md:py-8">
          {back}
          {loadState}
          {content}
        </div>
      )}

      {movingTo && card && (
        <MoveCardDialog
          workspaceId={workspaceId}
          card={card}
          to={movingTo}
          onClose={() => setMovingTo(null)}
          onMoved={(saved) => {
            queryClient.setQueryData(["card", workspaceId, cardId], saved);
            runEdit.reset();
            setMovingTo(null);
          }}
        />
      )}
      {deleting && card && (
        <DeleteCardDialog
          workspaceId={workspaceId}
          card={card}
          onClose={() => setDeleting(false)}
          onDeleted={() => navigate(board)}
        />
      )}
    </Shell>
  );
}
