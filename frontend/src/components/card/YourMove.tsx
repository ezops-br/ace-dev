import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { type Answer, type Card, type CardDecision, type Comment, REFRESH_MS, api } from "../../api";
import { initials } from "../../member";
import { ImagePicker, SavedImage } from "../CheckpointImage";
import { YourMoveTag } from "../YourMoveTag";
import { CommentAuthor, avatar, when } from "./Comments";

// A panel that waits for the signed in human: the orange of "needs a person", on a pale fill.
const panel = "mt-6 rounded-xl border border-move bg-card/50 p-5 md:p-6";
const heading = "font-display mt-3 text-[22px] leading-[1.2] font-bold text-balance";
const sentence = "mt-2 max-w-[640px] text-[15px] text-muted-foreground";

export function ReviewHistory({ workspaceId, cardId }: { workspaceId: number; cardId: number }) {
  const reviews = useQuery({ queryKey: ["review-history", workspaceId, cardId],
    queryFn: () => api.reviewHistory(workspaceId, cardId), refetchInterval: REFRESH_MS });
  if (reviews.error) return <p role="alert" className="error-text">{reviews.error.message}</p>;
  if (!reviews.data?.length) return null;
  return <section className="mt-4 rounded-lg border bg-card px-4 py-3">
    <h2 className="text-sm font-semibold">Review history</h2>
    <ul className="divide-y">
      {reviews.data.map(review => <li key={review.occurrence} className="py-2 text-sm">
        <p><strong>{review.actorName}</strong> {review.decision === "approve" ? "approved" : "requested changes"} · {when(review.createdAt)}</p>
        {review.hasImage && <SavedImage read={() => api.reviewImage(workspaceId, cardId, review.occurrence)} />}
        {review.reason && <p className="mt-1 whitespace-pre-wrap wrap-anywhere text-muted-foreground">{review.reason}</p>}
      </li>)}
    </ul>
  </section>;
}

export function YourMove(props: { workspaceId: number; cardId: number; occurrence: number; open: boolean; result: Comment | undefined }) {
  const { workspaceId, cardId, occurrence } = props;
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<{ occurrence: number; reason: string; image?: string } | null>(null);
  const [reading, setReading] = useState(false);
  const submit = useMutation({
    mutationFn: (input: CardDecision) => api.decideReview(workspaceId, cardId, input),
    onSuccess: async () => {
      setDraft(null);
      await Promise.all(
        [["card", workspaceId, cardId], ["cards", workspaceId], ["review-history", workspaceId, cardId], ["comments", workspaceId, cardId]]
          .map(queryKey => queryClient.invalidateQueries({ queryKey })),
      );
    },
  });

  if (draft && (!props.open || draft.occurrence !== occurrence)) {
    return <section className="mt-6 rounded-xl border bg-card p-5">
      <h2 role="status" className="font-semibold">Review {draft.occurrence} has ended.</h2>
      <label htmlFor="ended-review-draft" className="label mt-3 block">Your draft from that review</label>
      <textarea id="ended-review-draft" className="field h-auto py-2" rows={2} readOnly value={draft.reason} />
      {draft.image && <figure className="mt-3">
        <figcaption className="mb-1 text-sm text-muted-foreground">Unsent image from review {draft.occurrence}</figcaption>
        <img src={`data:image/png;base64,${draft.image}`} alt={`Draft image for review ${draft.occurrence}`}
          className="max-h-28 max-w-full rounded border object-contain" />
      </figure>}
      <button type="button" className="btn-quiet mt-3" disabled={submit.isPending}
        onClick={() => { setDraft(null); submit.reset(); }}>Dismiss draft</button>
    </section>;
  }
  if (!props.open) return null;
  const result = props.result && (
    <div className="mt-4 rounded-lg border bg-card px-4 py-3">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span className={avatar}>{initials(props.result.author.name)}</span>
        <CommentAuthor comment={props.result} />
      </p>
      <p className="mt-2 max-h-60 overflow-y-auto text-[15px] wrap-break-word whitespace-pre-wrap">
        {props.result.body}
      </p>
    </div>
  );

  return (
    <section className={panel}>
      <YourMoveTag />
      <h2 className={heading}>Ready for review. Check it, then decide.</h2>
      <p className={sentence}>
        Approve moves this ticket to Done. Request changes sends it back to In progress with your reason.
      </p>
      {result}
      <form className="mt-4" onSubmit={event => {
        event.preventDefault();
        const button = (event.nativeEvent as SubmitEvent).submitter;
        if (!reading && button instanceof HTMLButtonElement && draft && !(draft.image && button.value === "approve")) {
          submit.mutate({ ...draft, decision: button.value === "approve" ? "approve" : "request_changes" });
        }
      }}>
        <label className="label" htmlFor="review-reason">Review reason</label>
        <textarea id="review-reason" className="field h-auto py-2.5" rows={2} required
          disabled={submit.isPending} value={draft?.reason ?? ""} onChange={event =>
            setDraft(event.target.value || draft?.image ? { ...draft, occurrence, reason: event.target.value } : null)} />
        <ImagePicker image={draft?.image} disabled={submit.isPending || reading} label="Attach image to change request"
          audience="When you request changes, card readers and the agent that resumes work can see this image."
          onReading={setReading} onChange={image => setDraft(current => image || current?.reason ? { occurrence, reason: current?.reason ?? "", image } : null)} />
        {submit.error && <p role="alert" className="error-text mt-2">{submit.error.message}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="submit" value="approve" className="btn-primary" disabled={submit.isPending || reading || Boolean(draft?.image)}>
            {submit.isPending && submit.variables?.decision === "approve" ? "Approving..." : "Approve"}
          </button>
          <button type="submit" value="request_changes" className="btn-quiet" disabled={submit.isPending || reading}>
            {submit.isPending && submit.variables?.decision === "request_changes" ? "Sending..." : "Request changes"}
          </button>
        </div>
      </form>
    </section>
  );
}

/**
 * What the agent's terminal asks, for the owner of the agent only (the server gives `wait` to
 * nobody else). A click on a choice sends it at once. A typed answer is typed into the terminal.
 */
export function AnswerAgent(props: { workspaceId: number; card: Card }) {
  const { workspaceId, card } = props;
  const wait = card.run?.wait;
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const send = useMutation({
    mutationFn: (answer: Answer) => api.answerAgent(workspaceId, card.id, wait?.text ?? "", answer),
    onSuccess: (saved) => {
      queryClient.setQueryData(["card", workspaceId, card.id], saved);
      setText("");
    },
  });
  if (!wait) return null;
  const agent = card.assignee?.name;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send.mutate({ text });
  };

  return (
    <section className={panel}>
      <YourMoveTag />
      <h2 className={heading}>{agent} waits for your answer</h2>
      <p className={sentence}>This is what its terminal shows. Your answer is typed into the terminal.</p>
      <pre className="mt-4 rounded-lg border bg-muted px-3 py-2.5 font-mono text-[13px] leading-5 wrap-break-word whitespace-pre-wrap text-foreground">
        {wait.text}
      </pre>
      {wait.answered ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-border-strong" />
          Answer sent. Waiting for {agent} to go on
        </p>
      ) : (
        <>
          {wait.choices.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {wait.choices.map((choice, index) => (
                <button
                  key={index}
                  type="button"
                  className="btn-quiet h-auto min-h-10 max-w-full py-2 text-left whitespace-normal"
                  disabled={send.isPending}
                  onClick={() => send.mutate({ choice: index })}
                >
                  <span className="min-w-0 wrap-break-word">{choice}</span>
                </button>
              ))}
            </div>
          )}
          <form className={`flex gap-2 ${wait.choices.length > 0 ? "mt-3" : "mt-4"}`} onSubmit={submit}>
            <input
              aria-label="Your answer"
              className="field min-w-0 flex-1 disabled:opacity-60"
              placeholder="Type an answer"
              disabled={send.isPending}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            {/* With choices, a click on one is the first way: Send is the quiet button. */}
            <button
              type="submit"
              className={wait.choices.length > 0 ? "btn-quiet" : "btn-primary"}
              disabled={send.isPending}
            >
              {send.isPending && "text" in (send.variables ?? {}) ? "Sending..." : "Send"}
            </button>
          </form>
          {send.error && (
            <p role="alert" className="error-text mt-2">
              {send.error.message}
            </p>
          )}
        </>
      )}
    </section>
  );
}
