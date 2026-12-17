import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ListTree, Send } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";
import {
  ApiError, REFRESH_MS, type Conversation, type NewTurn, type PlanRef, type PlanningTarget,
  type RetryTurn, api,
} from "../../api";
import { AgentPicker } from "../../components/AgentPicker";
import { ImagePicker, SavedImage } from "../../components/CheckpointImage";
import { Shell } from "../../components/Shell";
import { Turn, type TurnStatus } from "../../components/Turn";
import { chatPath, chatScope } from "../home/recent";
import { namedTarget, turnTime, workStatus } from "./chat";
import { ChatHistory } from "./ChatList";
import { PlanHandoffDialog } from "./PlanHandoffDialog";

// A low or narrow window cannot keep the composer in view: the page grows and the area around it
// scrolls. On a narrow screen the transcript then keeps a height of its own and scrolls inside it.
const low = "[@media(max-height:720px)]:h-auto max-md:h-auto";
const title = "font-display text-[26px] leading-[1.2] font-bold text-balance md:text-[30px]";

type MessageAttempt = { input: NewTurn; targetLabel: string | null };
type ReplyAttempt = { turnId: number; input: RetryTurn; targetLabel: string };

function planPath(workspaceId: number, plan: PlanRef) {
  return `/w/${workspaceId}/p/${plan.projectId}/planning/${plan.id}`;
}

function uncertain(error: Error) {
  return !(error instanceof ApiError) || error.status === 408 || error.status >= 500;
}

function errorText(error: Error, fallback: string) {
  return uncertain(error) ? fallback : error.message;
}

// The page width the chat column (824px) and the history panel (330px + 20px gap) need together.
const historyRoom = 824 + 350;

/**
 * The chat column is centered in the page. The history buttons and panel hang at the left edge
 * when the page has room for both (`wide`): the page then keeps room for the panel, open or
 * closed, so the transcript stays where it is. Without room the buttons sit above the chat and the
 * panel opens over it. The panel starts closed. It starts open only when the person came from a
 * link inside the open panel (`chatsOpen`), so it does not close under them from chat to chat.
 */
function ChatLayout({ workspaceId, projectId, currentId, children }: {
  workspaceId: number;
  projectId?: number;
  currentId: number | null;
  children: ReactNode;
}) {
  const [open, setOpen] = useState((useLocation().state as { chatsOpen?: boolean } | null)?.chatsOpen === true);
  const [wide, setWide] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = page.current;
    if (!element) return;
    const measure = () => setWide(element.clientWidth - 64 >= historyRoom);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={page} className={`h-full p-4 md:p-8 ${low}`}>
      <div
        className={`relative flex h-full flex-col gap-4 ${low} ${wide ? "pl-[min(350px,max(0px,calc(1524px_-_100%)))]" : ""}`}
      >
        <ChatHistory workspaceId={workspaceId} projectId={projectId} currentId={currentId} open={open} wide={wide} onToggle={() => setOpen(!open)} onClose={close} />
        <div className={`mx-auto flex min-h-0 w-full max-w-[824px] flex-1 flex-col gap-4 md:gap-5 ${low}`}>{children}</div>
      </div>
    </div>
  );
}

export function ChatPage() {
  const params = useParams();
  const workspaceId = Number(params.w);
  // Under a project the chat is always about that project. Without one it is a chat of the workspace.
  const projectId = params.p === undefined ? null : Number(params.p);
  // The address .../chat/new has no id: the chat is made when its first message is saved.
  const conversationId = params.id === undefined ? null : Number(params.id);
  if (!Number.isSafeInteger(workspaceId) || workspaceId < 1) {
    return <p role="alert" className="error-text p-4 md:p-8">This workspace link is invalid.</p>;
  }
  if (projectId !== null ? !Number.isSafeInteger(projectId) || projectId < 1 : conversationId === null) {
    return <p role="alert" className="error-text p-4 md:p-8">This chat link is invalid.</p>;
  }

  return (
    <Shell
      workspaceId={workspaceId}
      projectId={projectId ?? undefined}
      chat={projectId !== null}
      place={projectId === null ? "Chat" : undefined}
    >
      <ChatConversation
        key={`${workspaceId}/${projectId}/${conversationId}`}
        workspaceId={workspaceId}
        projectId={projectId}
        conversationId={conversationId}
      />
    </Shell>
  );
}

/** ".../p/:p/chat" opens the newest chat of the project, or the empty one when it has none. */
export function ProjectChatEntry() {
  const params = useParams();
  const workspaceId = Number(params.w);
  const projectId = Number(params.p);
  const conversations = useQuery({ queryKey: ["conversations", workspaceId], queryFn: () => api.conversations(workspaceId) });
  if (conversations.isPending) {
    return (
      <Shell workspaceId={workspaceId} projectId={projectId} chat>
        <p role="status" className="p-4 text-sm text-muted-foreground md:p-8">Loading chats.</p>
      </Shell>
    );
  }
  const newest = (conversations.data ?? [])
    .filter((chat) => chat.projectId === projectId)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
  if (newest) return <Navigate replace to={chatPath(workspaceId, newest.id, projectId)} />;
  return <ChatPage />;
}

function ChatConversation({ workspaceId, projectId, conversationId }: {
  workspaceId: number;
  projectId: number | null;
  /** Null: a new chat of the project. It is made when its first message is saved. */
  conversationId: number | null;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const messageId = useId();
  const handoffHintId = useId();
  const openButton = useRef<HTMLButtonElement>(null);
  const openLink = useRef<HTMLAnchorElement>(null);
  const messageField = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const followTranscript = useRef(true);
  const attempt = useRef<MessageAttempt | null>(null);
  const retryAttempt = useRef<ReplyAttempt | null>(null);
  const [image, setImage] = useState<string>();
  const [readingImage, setReadingImage] = useState(false);
  const [text, setText] = useState("");
  const [target, setTarget] = useState<PlanningTarget | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const conversationKey = ["conversation", workspaceId, conversationId] as const;
  const conversationsKey = ["conversations", workspaceId] as const;

  const conversation = useQuery({
    queryKey: conversationKey,
    queryFn: () => api.conversation(workspaceId, conversationId!),
    enabled: conversationId !== null,
    refetchInterval: (query) => query.state.data?.turns.some((turn) =>
      turn.work?.state === "queued" || turn.work?.state === "running") ? REFRESH_MS : false,
  });
  const projects = useQuery({
    queryKey: ["projects", workspaceId],
    queryFn: () => api.projects(workspaceId),
  });
  const save = useMutation({
    mutationFn: (request: MessageAttempt) => conversationId === null
      ? api.createConversation(workspaceId, { ...request.input, projectId })
      : api.addConversationTurn(workspaceId, conversationId, request.input),
  });
  const retry = useMutation({
    mutationFn: (request: ReplyAttempt) => api.retryConversationTurn(workspaceId, conversationId!, request.turnId, request.input),
  });
  const handoff = useMutation({
    mutationFn: (requested: { projectId: number; brief: string }) =>
      api.handoffConversation(workspaceId, conversationId!, requested.projectId, requested.brief),
  });

  // A new chat has no turns and no plan yet.
  const chat: Conversation | undefined = conversationId === null
    ? { id: 0, title: "New chat", projectId, updatedAt: "", plan: null, turns: [] }
    : conversation.data;
  useEffect(() => {
    if (transcript.current && followTranscript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [chat?.turns.length]);

  const busy = readingImage || save.isPending || retry.isPending || handoff.isPending;
  const hasDraft = Boolean(text.trim() || image);
  const hasConnectedTarget = Boolean(target?.connected && target.computerId !== null);
  const selectedTarget = target ? namedTarget(target.name, target.computerName) : null;
  const saveError = save.variables?.input.text === text && save.variables?.input.image === image ? save.error : null;
  const replayMessage = saveError && uncertain(saveError) ? save.variables : undefined;

  function keepConversation(saved: Conversation) {
    void client.cancelQueries({ queryKey: conversationKey, exact: true });
    client.setQueryData(conversationKey, saved);
    void client.invalidateQueries({ queryKey: conversationKey, exact: true });
    void client.invalidateQueries({ queryKey: conversationsKey });
  }

  function saveMessage(chosen: PlanningTarget | null) {
    if (busy || !hasDraft) return;
    if (replayMessage) {
      // The first request may already have committed. Retry its original target and key.
      attempt.current = replayMessage;
    } else {
      if (chosen && (!chosen.connected || chosen.computerId === null)) return;
      const agentId = chosen?.id ?? null;
      const computerId = chosen?.computerId ?? null;
      if (attempt.current?.input.text !== text || attempt.current.input.image !== image || attempt.current.input.agentId !== agentId || attempt.current.input.computerId !== computerId) {
        attempt.current = {
          input: { clientRequestId: crypto.randomUUID(), text, agentId, computerId, ...(image && { image }) },
          targetLabel: chosen ? namedTarget(chosen.name, chosen.computerName) : null,
        };
      }
    }

    save.mutate(attempt.current, {
      onSuccess: (saved) => {
        followTranscript.current = true;
        attempt.current = null;
        setText("");
        setImage(undefined);
        if (conversationId === null) {
          // The first message made the chat: open it at its own address.
          client.setQueryData(["conversation", workspaceId, saved.id], saved);
          void client.invalidateQueries({ queryKey: conversationsKey });
          void navigate(chatPath(workspaceId, saved.id, saved.projectId));
          return;
        }
        keepConversation(saved);
      },
    });
  }

  function requestReply(turnId: number, replay?: ReplyAttempt) {
    if (busy) return;
    if (replay) {
      retryAttempt.current = replay;
    } else {
      if (!target?.connected || target.computerId === null) return;
      if (retryAttempt.current?.turnId !== turnId || retryAttempt.current.input.agentId !== target.id || retryAttempt.current.input.computerId !== target.computerId) {
        retryAttempt.current = {
          turnId,
          input: { clientRequestId: crypto.randomUUID(), agentId: target.id, computerId: target.computerId },
          targetLabel: namedTarget(target.name, target.computerName),
        };
      }
    }
    retry.mutate(retryAttempt.current, {
      onSuccess: (saved) => {
        keepConversation(saved);
        retryAttempt.current = null;
      },
      onError: (error) => {
        if (error instanceof ApiError && error.status === 409) {
          void client.invalidateQueries({ queryKey: conversationKey, exact: true });
        }
      },
    });
  }

  function sharePlan(projectId: number, brief: string) {
    if (busy || hasDraft || chat?.plan) return;
    handoff.mutate({ projectId, brief }, {
      onSuccess: (plan) => {
        void client.cancelQueries({ queryKey: conversationKey, exact: true });
        client.setQueryData<Conversation>(conversationKey, (current) => current && {
          ...current,
          plan: { id: plan.id, projectId: plan.projectId },
        });
        client.setQueryData(["plan", workspaceId, plan.projectId, plan.id], plan);
        void client.invalidateQueries({ queryKey: conversationKey, exact: true });
        void client.invalidateQueries({ queryKey: conversationsKey });
        void client.invalidateQueries({ queryKey: ["plans", workspaceId] });
        setReviewOpen(false);
        void navigate(planPath(workspaceId, plan));
      },
      onError: (error) => {
        if (error instanceof ApiError && error.status === 409) {
          void client.invalidateQueries({ queryKey: conversationKey, exact: true });
        }
      },
    });
  }

  function closeReview() {
    setReviewOpen(false);
    requestAnimationFrame(() => (openLink.current ?? openButton.current)?.focus());
  }

  const loadError = conversation.error;
  const loadStatus = loadError instanceof ApiError ? loadError.status : undefined;
  const unavailable = loadStatus === 403 || loadStatus === 404;
  const canReload = loadError && (uncertain(loadError) || loadStatus === 429);
  const loadFeedback = loadError && (
    <div className="flex flex-wrap items-center gap-3">
      <p role="alert" className="error-text">
        {unavailable ? "Conversation not found." : errorText(loadError, "The conversation could not be loaded.")}
      </p>
      {canReload ? (
        <button type="button" className="btn-quiet" disabled={conversation.isFetching} onClick={() => void conversation.refetch()}>
          {conversation.isFetching ? "Loading..." : "Reload conversation"}
        </button>
      ) : (
        <Link className="btn-quiet" to="/">Back to Home</Link>
      )}
    </div>
  );

  if (!chat || (loadError && !canReload)) {
    return (
      <ChatLayout workspaceId={workspaceId} projectId={projectId ?? undefined} currentId={conversationId}>
        <h1 className={title}>Conversation</h1>
        {loadFeedback || <p role="status" className="text-sm text-muted-foreground">Loading conversation.</p>}
      </ChatLayout>
    );
  }

  // A chat belongs to its project: any other address of it goes to the right one.
  if (conversationId !== null && chat.projectId !== projectId) {
    return <Navigate replace to={chatPath(workspaceId, chat.id, chat.projectId)} />;
  }

  const project = projects.data?.find((one) => one.id === chat.projectId);
  const scope = chatScope(chat.projectId, project?.name, projects.isPending);
  const activeSendTarget = save.isPending ? save.variables.targetLabel : null;
  const failedShare = handoff.error && errorText(handoff.error, "Could not confirm the plan was shared.");
  const now = new Date();

  function statusOf(turn: Conversation["turns"][number]): TurnStatus {
    const { kind, text: sentence } = workStatus(turn.work);
    const work = turn.work;
    const unanswered = !work || work.state === "offline" || work.state === "failed";
    const replyError = unanswered && retry.variables?.turnId === turn.id ? retry.error : null;
    const replay = replyError && uncertain(replyError) ? retry.variables : undefined;
    const replyName = replay?.targetLabel ?? selectedTarget;
    const retrying = retry.isPending && retry.variables.turnId === turn.id;
    const canAsk = unanswered && (work || replyName);
    return {
      kind,
      text: sentence,
      action: (canAsk || replyError) && (
        <>
          {canAsk && (
            <button
              type="button"
              className={`inline-flex min-h-7 max-w-full items-center rounded-full px-2.5 text-left text-[13px] font-semibold wrap-anywhere hover:bg-muted disabled:opacity-60 ${kind === "need" ? "text-warning" : "text-primary"}`}
              disabled={busy || (!replay && !hasConnectedTarget)}
              onClick={() => requestReply(turn.id, replay)}
            >
              {retrying ? `Requesting ${retry.variables.targetLabel}...` :
                replyName ? `${work || replay ? "Retry with" : "Send saved message to"} ${replyName}` : "Retry reply"}
            </button>
          )}
          {replyError && (
            <span role="alert" className="error-text basis-full">{errorText(replyError, "Could not confirm the reply request.")}</span>
          )}
        </>
      ),
    };
  }

  return (
    <ChatLayout workspaceId={workspaceId} projectId={projectId ?? undefined} currentId={conversationId}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className={`${title} wrap-break-word`}>{chat.title}</h1>
          <p className="mt-1 wrap-break-word text-muted-foreground">{scope}</p>
          {chat.result && <Link className="text-primary underline" to={`/w/${workspaceId}/p/${projectId}/results/${chat.result.id}`}>View result</Link>}
        </div>
        {/* On a phone the gear sits at the right edge, so its popover opens inside the screen. */}
        <div className="flex items-center gap-2 max-sm:w-full max-sm:justify-between">
          {conversationId === null || !chat.turns.length ? null : chat.plan && !hasDraft ? (
            <Link ref={openLink} className="btn-quiet shrink-0" to={planPath(workspaceId, chat.plan)}>
              <ListTree size={16} aria-hidden="true" /> Open in Planning
            </Link>
          ) : (
            <button
              ref={openButton}
              type="button"
              className="btn-quiet shrink-0"
              disabled={busy || hasDraft}
              aria-describedby={hasDraft && !save.isPending ? handoffHintId : undefined}
              aria-haspopup={chat.plan ? undefined : "dialog"}
              onClick={() => { handoff.reset(); setReviewOpen(true); }}
            >
              <ListTree size={16} aria-hidden="true" /> Open in Planning
            </button>
          )}
          <AgentPicker workspaceId={workspaceId} value={target} onChange={setTarget} disabled={busy} />
        </div>
      </header>
      {loadFeedback}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card">
        <div
          ref={transcript}
          role="region"
          aria-label="Transcript"
          tabIndex={0}
          className="min-h-0 flex-1 overflow-y-auto py-2.5 max-md:max-h-[55vh] max-md:min-h-40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [@media(max-height:720px)]:flex-none"
          onScroll={(event) => {
            const region = event.currentTarget;
            followTranscript.current = region.scrollHeight - region.clientHeight - region.scrollTop < 48;
          }}
        >
          {chat.turns.length === 0 && (
            <p className="px-5 py-4 text-sm text-muted-foreground">No messages yet. Write the first one below.</p>
          )}
          {chat.turns.map((turn) => {
            const mine = turn.role === "user";
            return (
              <Turn
                key={turn.id}
                side={mine ? "me" : "agent"}
                speaker={turn.role === "assistant" ? "agent" : undefined}
                name={mine ? "You" : turn.agentName || "Assistant"}
                time={turnTime(turn.createdAt, now)}
                text={turn.text}
                attachment={turn.hasImage && conversationId !== null &&
                  <SavedImage read={() => api.conversationImage(workspaceId, conversationId, turn.id)} />}
                status={mine ? statusOf(turn) : undefined}
              />
            );
          })}
        </div>

        <form className="flex shrink-0 flex-col gap-3 border-t px-5 pt-4 pb-[18px]" onSubmit={(event) => {
          event.preventDefault();
          saveMessage(null);
        }}>
          <label className="sr-only" htmlFor={messageId}>Message</label>
          <textarea
            id={messageId}
            ref={messageField}
            className="field block h-auto max-h-40 min-h-20 resize-y py-2.5"
            rows={3}
            placeholder="Ask a question or paste a brief."
            value={text}
            onChange={(event) => setText(event.target.value)}
            readOnly={busy}
          />
          <ImagePicker image={image} onChange={setImage} onReading={setReadingImage} disabled={busy}
            audience="Only you can see this image in chat. If you send the message to an agent, that agent can see it too." />
          {saveError && <p role="alert" className="error-text">{errorText(saveError, "Could not confirm the message was saved.")}</p>}
          {hasDraft && !save.isPending && (
            <p id={handoffHintId} className="text-sm text-muted-foreground">Save or clear your message before opening Planning.</p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {hasDraft && !busy ? (
              <button type="button" className="btn-text -ml-4" onClick={() => {
                setText("");
                setImage(undefined);
                messageField.current?.focus();
              }}>
                Clear message
              </button>
            ) : <span />}
            <div className="flex flex-wrap justify-end gap-2">
              {replayMessage ? (
                <button type="submit" className="btn-primary h-auto min-h-10 max-w-full py-2 whitespace-normal wrap-anywhere" disabled={busy}>
                  {replayMessage.targetLabel ? `Try again with ${replayMessage.targetLabel}` : "Try again"}
                </button>
              ) : (
                <>
                  <button type="submit" className={hasConnectedTarget ? "btn-quiet" : "btn-primary"} disabled={busy || !hasDraft}>
                    {save.isPending && !activeSendTarget ? "Saving..." : "Save message"}
                  </button>
                  {(selectedTarget || activeSendTarget) && (
                    <button
                      type="button"
                      className={`${hasConnectedTarget ? "btn-primary" : "btn-quiet"} h-auto min-h-10 max-w-full py-2 text-left whitespace-normal wrap-anywhere`}
                      disabled={busy || !hasDraft || !hasConnectedTarget}
                      onClick={() => saveMessage(target)}
                    >
                      <Send size={16} aria-hidden="true" className="shrink-0" />
                      {activeSendTarget ? `Sending to ${activeSendTarget}...` : `Send to ${selectedTarget}`}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
          <span role="status" className="sr-only">
            {save.isSuccess && !save.variables.targetLabel ? "Message saved." : ""}
          </span>
        </form>
      </div>

      {reviewOpen && (
        <PlanHandoffDialog
          workspaceId={workspaceId}
          projectId={chat.projectId}
          originalRequest={chat.turns.find((turn) => turn.role === "user")?.text ?? ""}
          pending={handoff.isPending}
          error={failedShare}
          existingPlan={chat.plan ? planPath(workspaceId, chat.plan) : null}
          reloading={conversation.isFetching}
          onReload={() => void conversation.refetch()}
          onClose={closeReview}
          onShare={sharePlan}
        />
      )}
    </ChatLayout>
  );
}
