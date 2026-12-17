import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, MessageSquare, PanelLeft, Plus } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { Link } from "react-router";
import { type ConversationSummary, api } from "../../api";
import { chatPath, chatScope, whenText } from "../home/recent";

/**
 * The chats of the workspace, the most recently edited first. The list feeds the history panel.
 * With a `projectId`, only the chats of that project: its rows need no project name.
 */
function useChats(workspaceId: number, projectId?: number) {
  const conversations = useQuery({
    queryKey: ["conversations", workspaceId],
    queryFn: () => api.conversations(workspaceId),
  });
  const projects = useQuery({ queryKey: ["projects", workspaceId], queryFn: () => api.projects(workspaceId) });
  const chats = (conversations.data ?? [])
    .filter((chat) => projectId === undefined || chat.projectId === projectId)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const scope = (chat: ConversationSummary) =>
    projectId !== undefined ? "" : chatScope(chat.projectId, projects.data?.find((one) => one.id === chat.projectId)?.name, projects.isPending);
  return { conversations, chats, scope };
}

function ChatRow({ workspaceId, chat, scope, current, keepOpen, onPick }: {
  workspaceId: number;
  chat: ConversationSummary;
  scope: string;
  current: boolean;
  /** The panel sits beside the chat, so it stays open on the next chat. */
  keepOpen: boolean;
  /** A pick closes the panel when it covers the chat. */
  onPick: () => void;
}) {
  return (
    <Link
      to={chatPath(workspaceId, chat.id, chat.projectId)}
      onClick={onPick}
      state={keepOpen ? { chatsOpen: true } : undefined}
      aria-current={current ? "page" : undefined}
      className={`grid min-h-[52px] w-full grid-cols-[28px_minmax(0,1fr)] items-center gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-muted focus:bg-muted ${current ? "bg-brand" : ""}`}
    >
      <span className={`flex size-7 items-center justify-center rounded-md text-brand-foreground ${current ? "bg-card" : "bg-brand"}`}>
        <MessageSquare size={14} aria-hidden="true" />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{chat.title}</span>
        <span className="block truncate text-[12.5px] text-muted-foreground">{scope && `${scope} · `}{whenText(chat.updatedAt, Date.now())}</span>
      </span>
    </Link>
  );
}

function ChatRows({ workspaceId, projectId, currentId, keepOpen, onPick }: { workspaceId: number; projectId?: number; currentId: number | null; keepOpen: boolean; onPick: () => void }) {
  const { conversations, chats, scope } = useChats(workspaceId, projectId);
  return (
    <>
      {conversations.isPending && <p role="status" className="px-2.5 py-2 text-sm text-muted-foreground">Loading chats...</p>}
      {conversations.isError && (
        <div className="px-2.5 py-2">
          <p role="alert" className="error-text">Could not load chats.</p>
          <button type="button" className="btn-text -ml-4 h-8 text-primary" disabled={conversations.isFetching} onClick={() => void conversations.refetch()}>
            {conversations.isFetching ? "Retrying..." : "Retry chats"}
          </button>
        </div>
      )}
      {conversations.isSuccess && chats.length === 0 && <p className="px-2.5 py-2 text-sm text-muted-foreground">No conversations yet.</p>}
      {chats.map((chat) => (
        <ChatRow key={chat.id} workspaceId={workspaceId} chat={chat} scope={scope(chat)} current={chat.id === currentId} keepOpen={keepOpen} onPick={onPick} />
      ))}
    </>
  );
}

/** Where "New chat" goes: Home for a workspace chat, the empty chat of the project under a project. */
const newChatTo = (workspaceId: number, projectId?: number) =>
  projectId === undefined ? `/w/${workspaceId}` : `/w/${workspaceId}/p/${projectId}/chat/new`;

/**
 * The "Conversations" and "New chat" buttons, always visible, and under them the panel "Your
 * conversations" when it is open. With room (`wide`) the box hangs at the left edge of the page,
 * outside the chat column, so the transcript does not move. Without room it sits in the page flow
 * and the panel opens over the chat. The list scrolls inside the panel.
 */
export function ChatHistory({ workspaceId, projectId, currentId, open, wide, onToggle, onClose }: {
  workspaceId: number;
  projectId?: number;
  currentId: number | null;
  open: boolean;
  wide: boolean;
  onToggle: () => void;
  onClose: () => void;
}) {
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const Chevron = open ? ChevronUp : ChevronDown;
  const overlay = open && !wide;
  // Over the chat the panel is a popover: a click outside closes it. Beside the chat it stays.
  useEffect(() => {
    if (!overlay) return;
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [overlay, onClose]);
  return (
    <div
      ref={root}
      className={`z-20 ${wide ? "absolute top-0 left-0 w-[330px]" : "relative"}`}
      onKeyDown={(event) => {
        // Escape counts only while focus is inside the history, never for the other controls.
        if (event.key !== "Escape" || !open) return;
        onClose();
        button.current?.focus();
      }}
      // Focus that leaves the popover (Tab) closes it.
      onBlur={(event) => {
        if (overlay && event.relatedTarget && !root.current?.contains(event.relatedTarget as Node)) onClose();
      }}
    >
      <div className="flex items-center gap-2">
        <button ref={button} type="button" className={`btn-quiet gap-1.5 px-3 ${open ? "border-primary bg-brand text-brand-foreground hover:bg-brand" : ""}`} aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={onToggle}>
          <PanelLeft size={16} aria-hidden="true" /> Conversations <Chevron size={14} aria-hidden="true" />
        </button>
        <Link to={newChatTo(workspaceId, projectId)} state={wide && open ? { chatsOpen: true } : undefined} className="btn-quiet gap-1.5 px-3">
          <Plus size={15} aria-hidden="true" /> New chat
        </Link>
      </div>
      {open && (
        <section
          id={panelId}
          aria-labelledby={`${panelId}-title`}
          className={`mt-2 flex max-h-[min(520px,calc(100vh-160px))] flex-col overflow-hidden rounded-xl border bg-card ${wide ? "" : "absolute top-full left-0 w-[min(330px,calc(100vw-32px))] shadow-lg"}`}
        >
          <h2 id={`${panelId}-title`} className="px-4 pt-3.5 pb-2 font-display text-[17px] leading-[1.2] font-bold">Your conversations</h2>
          <div className="flex min-h-0 flex-col gap-0.5 overflow-y-auto px-2 pb-2.5">
            <ChatRows workspaceId={workspaceId} projectId={projectId} currentId={currentId} keepOpen={wide} onPick={() => { if (!wide) onClose(); }} />
          </div>
        </section>
      )}
    </div>
  );
}
