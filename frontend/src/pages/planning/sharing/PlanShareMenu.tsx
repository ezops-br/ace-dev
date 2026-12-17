import { Copy, Download, Link2, Share2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Menu, MenuItem } from "../../../components/Menu";
import { GuestLinkDialog } from "./GuestLinkDialog";
import { markdownFilename, planMarkdown, type SavedPlanScope, type SavedTaskScope, taskMarkdown } from "./scopeMarkdown";

type Feedback = { status: string } | { error: string; link?: string };

function ExportMenu({ label, readMarkdown, filename, roomLink, manageGuestLink }: {
  label: string;
  readMarkdown: () => string;
  filename: string;
  roomLink?: { path: string; audience: string };
  manageGuestLink?: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const linkId = useId();
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const restoreFocus = () => root.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.focus();

  async function copy(text: string, kind: "markdown" | "link") {
    setFeedback(null);
    try {
      await navigator.clipboard.writeText(text);
      setFeedback({ status: kind === "link" ? "Plan link copied." : "Markdown copied." });
    } catch {
      setFeedback(kind === "link"
        ? { error: "Could not copy the plan link. Select the link and copy it by hand.", link: text }
        : { error: "Could not copy Markdown. Download the .md file instead." });
    }
  }

  function download() {
    let url: string | undefined;
    let link: HTMLAnchorElement | undefined;
    try {
      url = URL.createObjectURL(new Blob([readMarkdown()], { type: "text/markdown;charset=utf-8" }));
      link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.hidden = true;
      root.current?.append(link);
      link.click();
      setFeedback({ status: "Markdown download requested." });
    } catch {
      setFeedback({ error: "Could not start the Markdown download." });
    } finally {
      link?.remove();
      const downloadUrl = url;
      if (downloadUrl) setTimeout(() => URL.revokeObjectURL(downloadUrl), 0);
    }
  }

  return (
    <div ref={root} className="ml-auto flex min-w-0 flex-col items-end gap-1.5" onKeyDown={(event) => {
      // The menu handles Escape first. Keep the surrounding task dialog open.
      if (event.key === "Escape" && (event.target as HTMLElement).closest('[role="menu"]')) {
        event.preventDefault();
        event.stopPropagation();
      }
    }}>
      <Menu label={label} triggerClass="btn-quiet h-8 max-w-full px-3.5 text-[13px]" place="top-full right-0 mt-1 w-56"
        trigger={<><Share2 size={14} aria-hidden="true" /> {label}</>}>
        <MenuItem onClick={() => { restoreFocus(); void copy(readMarkdown(), "markdown"); }}>
          <Copy size={15} aria-hidden="true" /> Copy as Markdown
        </MenuItem>
        <MenuItem onClick={() => { restoreFocus(); download(); }}>
          <Download size={15} aria-hidden="true" /> Download as .md
        </MenuItem>
        {roomLink && (
          <div role="group" aria-label={roomLink.audience} className="mt-1 border-t pt-1">
            <MenuItem onClick={() => {
              restoreFocus();
              void copy(new URL(roomLink.path, window.location.origin).href, "link");
            }}>
              <Link2 size={15} aria-hidden="true" /> Copy plan link
            </MenuItem>
            <p aria-hidden="true" className="px-2.5 pt-0.5 pb-2 text-xs leading-relaxed wrap-anywhere text-muted-foreground">{roomLink.audience}</p>
          </div>
        )}
        {manageGuestLink && <MenuItem onClick={() => { restoreFocus(); manageGuestLink(); }}>
          <Link2 size={15} aria-hidden="true" /> Guest link…
        </MenuItem>}
      </Menu>
      <span role="status" className="max-w-64 text-right text-xs text-muted-foreground empty:absolute">
        {feedback && "status" in feedback ? feedback.status : ""}
      </span>
      {feedback && "error" in feedback && (
        <div className="w-64 max-w-full text-left">
          <p role="alert" className="error-text">{feedback.error}</p>
          {feedback.link && roomLink && (
            <label htmlFor={linkId} className="label mt-2">Plan link
              <input id={linkId} readOnly className="field mt-1 font-mono text-xs font-normal" value={feedback.link}
                onFocus={(event) => event.currentTarget.select()} />
            </label>
          )}
        </div>
      )}
    </div>
  );
}

export function PlanShareMenu({ workspaceId, projectName, plan, creator }: {
  workspaceId: number; projectName: string; plan: SavedPlanScope; creator: boolean;
}) {
  const [revision, setRevision] = useState<number | null>(null);
  const roomLink = plan.visibility === "project" ? {
    path: `/w/${workspaceId}/p/${plan.projectId}/planning/${plan.id}`,
    audience: `Sign in with access to the board for ${projectName} to open the current plan.`,
  } : undefined;
  return <>
    <ExportMenu label="Share" readMarkdown={() => planMarkdown(plan)}
      filename={markdownFilename(plan.title, plan.revision, "plan")} roomLink={roomLink}
      manageGuestLink={roomLink && creator ? () => setRevision(plan.revision) : undefined} />
    {revision !== null && <GuestLinkDialog workspaceId={workspaceId} projectId={plan.projectId}
      planId={plan.id} revision={revision} onClose={() => setRevision(null)} />}
  </>;
}

export function TaskShareMenu({ plan, taskKey }: { plan: SavedTaskScope; taskKey: string }) {
  const task = plan.tasks.find((one) => one.key === taskKey);
  if (!task) return null;
  return <ExportMenu key={taskKey} label="Share as Markdown" readMarkdown={() => taskMarkdown(plan, task)}
    filename={markdownFilename(task.title, plan.revision, "task")} />;
}
