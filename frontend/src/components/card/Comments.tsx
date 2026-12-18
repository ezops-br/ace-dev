import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Info } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { type Comment, api } from "../../api";
import { initials } from "../../member";

/** A date and time as the card page shows them: "20 Nov 2026, 14:05". */
export const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

export const avatar =
  "flex size-8 shrink-0 items-center justify-center rounded-full bg-brand text-xs font-semibold text-brand-foreground";

function CommentAvatar({ comment }: { comment: Comment }) {
  const { author, isRunFailure } = comment;
  const mark = author.kind === "agent" ? <Bot size={16} /> : initials(author.name);
  return (
    <span aria-hidden="true" className={avatar}>
      {isRunFailure ? <Info size={16} /> : mark}
    </span>
  );
}

/** Who wrote a comment and when. An agent is marked. */
export function CommentAuthor(props: { comment: Comment }) {
  const { author, createdAt, isRunFailure } = props.comment;
  return (
    <>
      <span className="font-semibold">{isRunFailure ? "System" : author.name}</span>
      {isRunFailure && <span className="text-muted-foreground">Run agent: {author.name}</span>}
      {!isRunFailure && author.kind === "agent" && (
        <span className="rounded-sm bg-brand px-1.5 py-0.5 text-xs font-medium text-brand-foreground">Agent</span>
      )}
      <span className="text-muted-foreground">{when(createdAt)}</span>
    </>
  );
}

export function CommentThread(props: { workspaceId: number; cardId: number; comments: Comment[]; commentId: number | null }) {
  const queryClient = useQueryClient();
  const [body, setBody] = useState("");
  const [mentionUserId, setMentionUserId] = useState<number>();
  const myId = useQuery({ queryKey: ["me"], queryFn: api.me }).data?.user.id;
  const members = useQuery({ queryKey: ["members", props.workspaceId], queryFn: () => api.members(props.workspaceId) });
  const teammates = members.data?.filter((member) => member.kind === "human" && member.id !== myId)
    .toSorted((a, b) => a.name.localeCompare(b.name));
  const focus = useRef<HTMLLIElement>(null);
  const target = props.comments.find((comment) => comment.id === props.commentId)?.id;
  useEffect(() => {
    if (target === undefined) return;
    focus.current?.focus({ preventScroll: true });
    focus.current?.scrollIntoView({ block: "center" });
  }, [target]);
  const add = useMutation({
    mutationFn: () => api.addComment(props.workspaceId, props.cardId, body, mentionUserId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["comments", props.workspaceId, props.cardId] });
      setBody("");
      setMentionUserId(undefined);
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!add.isPending) add.mutate();
  };

  return (
    <section className="rounded-xl border bg-card">
      {props.commentId !== null && target === undefined && (
        <p role="alert" className="error-text border-b px-6 py-4">Comment not found.</p>
      )}
      {props.comments.length === 0 ? (
        <p className="border-b px-6 py-5 text-sm text-muted-foreground">No comments yet.</p>
      ) : (
        <ul>
          {props.comments.map((comment) => (
            <li
              key={comment.id}
              id={`comment-${comment.id}`}
              ref={comment.id === target ? focus : undefined}
              tabIndex={comment.id === target ? -1 : undefined}
              className={`flex gap-3 border-b px-6 py-4 ${comment.id === target ? "border-l-2 border-l-primary bg-muted" : ""}`}
            >
              <CommentAvatar comment={comment} />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  <CommentAuthor comment={comment} />
                </p>
                <p className="mt-1 text-[15px] wrap-break-word whitespace-pre-wrap">
                  {comment.mention && <span className="mr-1 font-semibold text-primary">@{comment.mention.name}</span>}
                  {comment.body}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
      <form className="p-6" onSubmit={submit}>
        <textarea
          aria-label="Write a comment"
          className="field h-auto py-2.5"
          rows={3}
          placeholder="Write a comment"
          value={body}
          readOnly={add.isPending}
          onChange={(event) => setBody(event.target.value)}
        />
        {(teammates?.length || mentionUserId !== undefined) ? (
          <label className="mt-3 block max-w-xs text-sm font-medium">
            Mention someone <span className="font-normal text-muted-foreground">(optional)</span>
            <select
              className="field mt-1"
              value={mentionUserId ?? ""}
              disabled={add.isPending}
              onChange={(event) => setMentionUserId(event.target.value ? Number(event.target.value) : undefined)}
            >
              <option value="">No mention</option>
              {teammates?.map((member) => <option key={member.id} value={member.id}>@{member.name}</option>)}
              {mentionUserId !== undefined && !teammates?.some((member) => member.id === mentionUserId) && (
                <option value={mentionUserId}>Teammate no longer available</option>
              )}
            </select>
          </label>
        ) : null}
        {add.error && (
          <p role="alert" className="error-text mt-2">
            {add.error.message}
          </p>
        )}
        <div className="mt-3 flex">
          <button type="submit" className="btn-primary" disabled={add.isPending}>
            {add.isPending ? "Sending..." : "Send"}
          </button>
        </div>
      </form>
    </section>
  );
}
