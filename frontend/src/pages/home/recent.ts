// Rules of the "Recent work" list of Home and the chat list of Chat. Pure, so they have tests.
import type { ConversationSummary, PlanSummary } from "../../api";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** When something was edited, in the words of a person: "Just now", "2 h ago", "Yesterday", "Last week". */
export function whenText(iso: string, now: number): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const age = now - then;
  if (age < MINUTE) return "Just now";
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`;
  if (age < DAY) return `${Math.floor(age / HOUR)} h ago`;
  const days = Math.floor(age / DAY);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 14) return "Last week";
  if (days < 35) return `${Math.floor(days / 7)} weeks ago`;
  return date.format(then);
}

/** A chat of a project opens under the project. A workspace chat opens at the workspace. */
export const chatPath = (workspaceId: number, id: number, projectId: number | null) =>
  projectId === null ? `/w/${workspaceId}/chat/${id}` : `/w/${workspaceId}/p/${projectId}/chat/${id}`;

/** "Workspace chat" or "Project · Platform". `loading`: the list of projects is not in yet. */
export function chatScope(projectId: number | null, projectName: string | undefined, loading: boolean): string {
  if (projectId === null) return "Workspace chat";
  if (projectName !== undefined) return `Project · ${projectName}`;
  return loading ? "Loading project." : "Project unavailable.";
}

export type RecentItem = {
  kind: "chat" | "plan";
  title: string;
  /** "Chat · Workspace" or "Plan · Platform". */
  context: string;
  updatedAt: string;
  to: string;
};

/** Chats and plans in one list, the most recently edited first. */
export function recentWork(
  chats: ConversationSummary[],
  plans: PlanSummary[],
  workspaceId: number,
  projectName: (projectId: number) => string,
): RecentItem[] {
  const items: RecentItem[] = [
    ...chats.map((chat): RecentItem => ({
      kind: "chat",
      title: chat.title,
      context: `Chat · ${chat.projectId === null ? "Workspace" : projectName(chat.projectId)}`,
      updatedAt: chat.updatedAt,
      to: chatPath(workspaceId, chat.id, chat.projectId),
    })),
    ...plans.map((plan): RecentItem => ({
      kind: "plan",
      title: plan.title,
      context: `Plan · ${projectName(plan.projectId)}`,
      updatedAt: plan.updatedAt,
      to: `/w/${workspaceId}/p/${plan.projectId}/planning/${plan.id}`,
    })),
  ];
  return items.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}
