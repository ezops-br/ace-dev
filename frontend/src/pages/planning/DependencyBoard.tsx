import { ArrowLeft } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { PlanDraft, PlanTask } from "../../api";
import { afterLabel, dependencyEdges, taskGroups } from "./planGraph";

export type OpenTask = (task: PlanTask, trigger: HTMLButtonElement) => void;
type CardBounds = { left: number; right: number; top: number; bottom: number; column: number; row: number };

// Phases are teal, blue, green and grey, in turn. Never orange: orange means a person is needed.
const colors = ["var(--color-primary)", "var(--color-info)", "var(--color-success)", "var(--color-muted-foreground)"];
const grey = colors.length - 1;

/** The color of a phase by its place; tasks with no phase are grey. */
export function phaseColor(index: number | null) {
  return colors[index === null ? grey : index % colors.length];
}

function port(index: number, count: number, span: number) {
  return count > 1 ? (index - (count - 1) / 2) * Math.min(12, (span - 16) / (count - 1)) : 0;
}

function firstLine(description: string) {
  const line = description.trimStart().split(/\r?\n/, 1)[0];
  return /^(`{3,}|~{3,})/.test(line) ? "" : line;
}

/** Adjacent lanes share a clear gutter. A longer edge crosses below the last row of cards. */
function arrow(from: CardBounds, to: CardBounds, bottom: number, index: number, startOffset: number, endOffset: number) {
  const fy = (from.top + from.bottom) / 2 + startOffset;
  const ty = (to.top + to.bottom) / 2 + endOffset;
  const gap = 12 + (index % 4) * 3;
  if (from.column === to.column) {
    if (Math.abs(from.row - to.row) === 1) {
      const x = (from.left + from.right) / 2, down = from.row < to.row;
      const start = down ? from.bottom : from.top, end = down ? to.top - 2 : to.bottom + 2;
      return `M ${x + startOffset} ${start} V ${(start + end) / 2} H ${x + endOffset} V ${end}`;
    }
    return `M ${from.right} ${fy} H ${from.right + gap} V ${ty} H ${to.right + 2}`;
  }
  const direction = Math.sign(to.column - from.column);
  const start = direction > 0 ? from.right : from.left;
  const end = direction > 0 ? to.left - 2 : to.right + 2;
  if (Math.abs(from.column - to.column) === 1) {
    const middle = (start + end) / 2 + (index % 3 - 1) * 4;
    return `M ${start} ${fy} H ${middle} V ${ty} H ${end}`;
  }
  return `M ${start} ${fy} H ${start + direction * gap} V ${bottom + gap} H ${end - direction * gap} V ${ty} H ${end}`;
}

export function DependencyBoard({ draft, fullscreen = false, showLines = false, onOpen }: {
  draft: PlanDraft; fullscreen?: boolean; showLines?: boolean; onOpen: OpenTask;
}) {
  const canvas = useRef<HTMLDivElement>(null);
  const marker = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [paths, setPaths] = useState<{ from: string; to: string; d: string; color: number }[]>([]);
  const groups = taskGroups(draft);
  const phaseCount = draft.phases?.length ?? 0;
  const numbered = new Map(draft.tasks.map((task, i) => [task.key, i + 1]));
  useLayoutEffect(() => {
    const board = canvas.current;
    if (!board || !showLines) return;
    const edges = dependencyEdges(draft.tasks);
    const outgoing = new Map<string, string[]>(), incoming = new Map<string, string[]>();
    for (const edge of edges) {
      if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
      if (!incoming.has(edge.to)) incoming.set(edge.to, []);
      outgoing.get(edge.from)!.push(edge.to);
      incoming.get(edge.to)!.push(edge.from);
    }
    const cards = [...board.querySelectorAll<HTMLButtonElement>("button[data-task-key]")];
    function measure() {
      const origin = board!.getBoundingClientRect();
      const bounds = new Map<string, CardBounds>();
      let bottom = 0;
      for (const card of cards) {
        const rect = card.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        bounds.set(card.dataset.taskKey!, { left: rect.left - origin.left, right: rect.right - origin.left,
          top: rect.top - origin.top, bottom: rect.bottom - origin.top, column: Number(card.dataset.column), row: Number(card.dataset.row) });
        bottom = Math.max(bottom, rect.bottom - origin.top);
      }
      setPaths(edges.flatMap(({ from, to }, index) => {
        const a = bounds.get(from), b = bounds.get(to);
        if (!a || !b) return [];
        const starts = outgoing.get(from)!, ends = incoming.get(to)!;
        const startPort = port(starts.indexOf(to), starts.length, a.bottom - a.top);
        const endPort = port(ends.indexOf(from), ends.length, b.bottom - b.top);
        const color = a.column < phaseCount ? a.column % colors.length : grey;
        return [{ from, to, color, d: arrow(a, b, bottom, index, startPort, endPort) }];
      }));
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(board);
    cards.forEach((card) => observer.observe(card));
    board.querySelectorAll("h3").forEach((heading) => observer.observe(heading));
    return () => observer.disconnect();
  }, [draft.tasks, draft.phases, showLines, phaseCount]);
  return <div role="region" aria-label={fullscreen ? "Task map canvas" : "Plan board"} tabIndex={0}
    className={`min-h-0 min-w-0 overflow-auto focus-visible:-outline-offset-2 ${fullscreen
      ? "flex-1 bg-surface-sunken bg-[radial-gradient(var(--color-border-strong)_1px,transparent_1px)] bg-size-[22px_22px]"
      : "rounded-lg pb-2"}`}>
    <div ref={canvas} className={`relative flex w-max min-w-full items-start ${fullscreen ? "min-h-full gap-[84px] p-7 pb-14" : "gap-3"}`}>
      {groups.map((group, column) => {
        const label = group.phase?.label ?? (phaseCount ? "Unphased" : "Planned tasks");
        return <section key={group.phase?.id ?? ""} aria-label={label}
          className={`shrink-0 ${fullscreen ? "w-[210px]" : "flex w-[232px] flex-col gap-2.5 rounded-xl bg-surface-sunken p-3"}`}>
          <h3 className={`flex min-h-6 items-start gap-2 font-semibold ${fullscreen ? "mb-4 text-[13px]" : "px-1 text-sm"}`}>
            <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full" style={{ backgroundColor: phaseColor(group.phase ? column : null) }} />
            <span className="min-w-0 flex-1 wrap-anywhere">{label}</span>
            <span className="font-mono text-[13px] font-normal text-muted-foreground">{group.tasks.length}</span>
          </h3>
          {group.tasks.length ? <ol aria-label={groups.length === 1 ? "Task board" : label + " tasks"} className={fullscreen ? "space-y-7" : "space-y-2.5"}>
            {group.tasks.map((task, row) => {
              const summary = firstLine(task.description);
              const after = afterLabel(draft.tasks, task);
              return <li key={task.key}>
                <button type="button" aria-label={`Task ${numbered.get(task.key)} ${task.title}`} data-task-key={task.key} data-column={column} data-row={row} onClick={(e) => onOpen(task, e.currentTarget)}
                  className="relative z-10 block w-full rounded-lg border bg-card p-3 text-left shadow-xs hover:border-border-strong">
                  <span className="block font-mono text-xs text-muted-foreground">Task {numbered.get(task.key)}</span>
                  <span className="mt-1 block text-[14.5px] leading-snug font-medium wrap-anywhere">{task.title}</span>
                  {!fullscreen && summary && <span className="mt-1 line-clamp-2 text-[13px] wrap-anywhere text-muted-foreground">{summary}</span>}
                  {!fullscreen && after && <span className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <ArrowLeft size={12} aria-hidden="true" />{after}
                  </span>}
                </button>
              </li>;
            })}
          </ol> : <p className="px-1 text-sm text-muted-foreground">No tasks in this phase.</p>}
        </section>;
      })}
      {showLines && <svg aria-hidden="true" focusable="false" className="pointer-events-none absolute inset-0 size-full">
        <defs>{colors.map((color, i) => <marker key={color} id={marker + i} viewBox="0 0 10 10" markerWidth="6" markerHeight="6" refX="9" refY="5" orient="auto"><path d="M 0 0 L 10 5 L 0 10 z" fill={color} /></marker>)}</defs>
        {paths.map((path) => <path key={path.from + path.to} data-from={path.from} data-to={path.to} d={path.d}
          stroke={colors[path.color]} strokeWidth="1.7" strokeLinejoin="round" fill="none" markerEnd={`url(#${marker}${path.color})`} />)}
      </svg>}
    </div>
  </div>;
}
