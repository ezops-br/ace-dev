import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { type Card, PR_CHECK_BOARD_MS, REFRESH_MS, STATUSES, type Status, api, prStateTag, prTag, repeat } from "../api";
import { isYourMove, stopsWork } from "../card";
import { LabelChips } from "../components/card/CardLabels";
import { DeleteCardDialog } from "../components/DeleteCardDialog";
import { Menu, MenuItem } from "../components/Menu";
import { MoveCardDialog } from "../components/MoveCardDialog";
import { NewTicketDialog } from "../components/NewTicketDialog";
import { RunLine, StatusLine, WAITING_DOT } from "../components/RunLine";
import { AgentSetup } from "../components/EngineReadiness";
import { Shell } from "../components/Shell";
import { YourMoveTag } from "../components/YourMoveTag";
import { initials, memberLabel } from "../member";
import { cardPath } from "../product-links";
import { BoardFacts } from "./BoardFacts";
import { BoardToolbar } from "./BoardToolbar";
import { ProjectDetailsDialog } from "./ProjectDetailsDialog";
import { arrange, cleared, isFiltered, paramsOfView, viewFromParams } from "./boardView";

/** `dragged`: the tile is being dragged, so its place shows a dashed box. `moving`: its move is being sent. */
function CardTile(props: {
  workspaceId: number;
  card: Card;
  href: string;
  dragged: boolean;
  moving: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onMove: (status: Status) => void;
  onDelete: () => void;
  onUp?: () => void;
  onDown?: () => void;
  onPlace?: (side: "before" | "after") => void;
}) {
  const { card } = props;
  const [side, setSide] = useState<"before" | "after" | null>(null);
  const myId = useQuery({ queryKey: ["me"], queryFn: api.me }).data?.user.id;
  // The list says whose agent the assignee is.
  const members = useQuery({
    queryKey: ["members", props.workspaceId],
    queryFn: () => api.members(props.workspaceId),
    enabled: card.assignee?.kind === "agent",
  });
  const assignee = members.data?.find((member) => member.id === card.assignee?.id) ?? card.assignee;
  const review = card.status === "review";
  const yourMove = isYourMove(card, myId);
  const prState = prStateTag(card.prs);
  const look = props.dragged
    ? "border-dashed border-border-strong *:invisible"
    : `bg-card shadow-xs ${yourMove ? "border-move" : "hover:border-border-strong"} ${props.moving ? "opacity-60" : ""}`;
  return (
    <li
      draggable={!props.moving}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        // Firefox starts a drag only when it carries data.
        event.dataTransfer.setData("text/plain", `#${card.id} ${card.title}`);
        props.onDragStart();
      }}
      onDragEnd={props.onDragEnd}
      onDragOver={props.onPlace ? event => {
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        setSide(event.clientY < rect.top + rect.height / 2 ? "before" : "after");
      } : undefined}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSide(null);
      }}
      onDrop={props.onPlace ? event => {
        event.preventDefault();
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        props.onPlace?.(event.clientY < rect.top + rect.height / 2 ? "before" : "after");
        setSide(null);
      } : undefined}
      className={`relative rounded-lg border p-3.5 ${look} ${props.onPlace && side ? (side === "before" ? "border-t-4 border-t-primary" : "border-b-4 border-b-primary") : ""}`}
    >
      <div className="flex items-center gap-2">
        <span className="mr-auto font-mono text-[13px] text-muted-foreground">
          #{card.id}{card.isStory && " · Story"}{card.parentId != null && ` · Task · Story #${card.parentId}`}
        </span>
        {yourMove && <YourMoveTag />}
        <Menu
          label={`Actions for card ${card.id}`}
          trigger={<Ellipsis size={16} />}
          triggerClass="relative z-10 -my-2 -mr-1 flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
          place="top-full right-0 mt-1"
        >
          {props.onUp && <MenuItem onClick={props.onUp}>Move up</MenuItem>}
          {props.onDown && <MenuItem onClick={props.onDown}>Move down</MenuItem>}
          {STATUSES.filter((status) => status.value !== card.status).map((status) => (
            <MenuItem key={status.value} onClick={() => props.onMove(status.value)}>
              Move to {status.label}
            </MenuItem>
          ))}
          <MenuItem danger onClick={props.onDelete}>
            Delete
          </MenuItem>
        </Menu>
      </div>
      {/* The link covers the whole tile; the menu button sits above it. A drag takes the tile, not the link. */}
      <Link
        to={props.href}
        draggable={false}
        className="mt-2 block text-[15px] font-medium wrap-break-word underline-offset-3 after:absolute after:inset-0 after:rounded-lg hover:underline"
      >
        {card.title}
      </Link>
      {review && <StatusLine dot={WAITING_DOT} words="Waiting for your review" className="mt-1.5" />}
      <RunLine workspaceId={props.workspaceId} card={card} className="mt-1.5" />
      {card.description && (
        <p className="mt-1.5 line-clamp-2 text-sm wrap-break-word text-muted-foreground">
          {card.description}
        </p>
      )}
      <LabelChips labels={card.labels} />
      {card.prs.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          <span className="rounded-sm bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">
            {prTag(card.prs)}
          </span>
          {prState && (
            <span className="rounded-sm bg-muted px-2 py-0.5 text-[12.5px] text-muted-foreground">{prState}</span>
          )}
        </div>
      )}
      {assignee && (
        <p className="mt-2.5 flex items-start gap-2 text-[13px] text-muted-foreground">
          <span
            aria-hidden
            className="flex size-5 shrink-0 items-center justify-center rounded-full bg-brand text-[10px] font-semibold text-brand-foreground"
          >
            {initials(assignee.name)}
          </span>
          <span className="min-w-0 leading-5 wrap-break-word">{memberLabel(assignee, myId)}</span>
        </p>
      )}
    </li>
  );
}

export function BoardPage({ workspaceId, workspaceSlug, projectId, projectKey }: {
  workspaceId: number;
  workspaceSlug: string;
  projectId: number;
  projectKey: string;
}) {
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [describing, setDescribing] = useState(false);
  const [deleting, setDeleting] = useState<Card | null>(null);
  // The board is called after its project. The list is the one the side bar asks for too.
  const projects = useQuery({ queryKey: ["projects", workspaceId], queryFn: () => api.projects(workspaceId) });
  const project = projects.data?.find((one) => one.id === projectId);
  const heading = project ? `${project.name}${/\bboard\s*$/i.test(project.name) ? "" : " Board"}` : "Board";
  // A drag: the tile that is dragged, and the column under the pointer.
  const [dragging, setDragging] = useState<Card | null>(null);
  const [over, setOver] = useState<Status | null>(null);
  const [confirming, setConfirming] = useState<{ card: Card; to: Status } | null>(null);
  // Under 768px one column shows: the one of the chosen pill, on the board of this project.
  const [pill, setPill] = useState<{ projectId: number; status: Status } | null>(null);
  const me = useQuery({ queryKey: ["me"], queryFn: api.me }).data;
  const myId = me?.user.id;

  const cards = useQuery({
    queryKey: ["cards", workspaceId, projectId],
    queryFn: () => api.cards(workspaceId, projectId),
    refetchInterval: REFRESH_MS,
  });
  // The server reads the PR states from GitHub on its own route: when the board opens and every 5
  // minutes. When it read one, the cards are asked again for the new words. It never shows an error.
  useEffect(
    () =>
      repeat(
        () =>
          api.checkProjectPrs(workspaceId, projectId).then(
            ({ checked }) => {
              if (checked > 0) void queryClient.invalidateQueries({ queryKey: ["cards", workspaceId, projectId] });
            },
            () => {},
          ),
        PR_CHECK_BOARD_MS,
      ),
    [workspaceId, projectId, queryClient],
  );
  const labels = useQuery({ queryKey: ["labels", workspaceId, projectId], queryFn: () => api.projectLabels(workspaceId, projectId), refetchInterval: REFRESH_MS });
  const reorder = useMutation({
    mutationFn: (input: { column: "backlog" | "todo"; cardId: number; anchorId: number; side: "before" | "after" }) =>
      api.orderCard(workspaceId, projectId, input.column, input.cardId, input.anchorId, input.side),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["cards", workspaceId, projectId] }),
  });
  const move = useMutation({
    mutationFn: (input: { id: number; status: Status }) =>
      api.updateCard(workspaceId, input.id, { status: input.status }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["cards"] }),
  });

  // A drop and a "Move to" row send the same change. A move that stops work asks first.
  const moveTo = (card: Card, to: Status) => {
    if (stopsWork(card, to)) setConfirming({ card, to });
    else move.mutate({ id: card.id, status: to });
  };
  const sending = move.isPending ? move.variables : null;

  // The first pill is decided once, when the cards of the board are first in: the first column
  // with a "Your move" tile, or In progress. After that only a tap changes it.
  if (pill?.projectId !== projectId && cards.data && myId !== undefined) {
    const first = STATUSES.find((status) =>
      cards.data.some((card) => card.status === status.value && isYourMove(card, myId)),
    );
    setPill({ projectId, status: first?.value ?? "in_progress" });
  }
  const chosen = pill?.projectId === projectId ? pill.status : "in_progress";
  // The row of pills scrolls sideways: the chosen one is brought into view.
  // In braces: an effect must return nothing or a function, and scrollIntoView returns a promise in new browsers.
  useEffect(() => {
    document.getElementById(`pill-${chosen}`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [chosen]);
  // The search, the filters and the order are in the address, so a reload or a shared link keeps them.
  const [search, setSearch] = useSearchParams();
  const view = useMemo(() => viewFromParams(search), [search]);
  const visible = useMemo(
    () => cards.data && arrange(cards.data, view, { myId, yourMove: (card) => isYourMove(card, myId) }),
    [cards.data, view, myId],
  );
  // Who has a ticket here, for the "Assignee" filter.
  const assignees = useMemo(() => {
    const one = new Map<number, NonNullable<Card["assignee"]>>();
    for (const card of cards.data ?? []) if (card.assignee) one.set(card.assignee.id, card.assignee);
    return [...one.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [cards.data]);
  const count = (status: Status) => visible?.filter((card) => card.status === status).length ?? 0;

  const total = cards.data?.length;
  const noMatch = total !== undefined && total > 0 && visible?.length === 0;

  return (
    <Shell workspaceId={workspaceId} projectId={projectId}>
      <div className="flex min-h-full flex-col px-4 pt-5 pb-4 md:min-w-[960px] md:px-8 md:pt-7 md:pb-8">
        {/*
          From 768px: the title on the left and the toolbar with "New ticket" on the right, then the
          line about the board under both. On a phone: the title and "New", the line, then the toolbar.
        */}
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2 md:mb-5 md:grid md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
          <h1 className="order-1 min-w-0 flex-1 font-display text-[26px] leading-[1.2] font-bold text-balance md:col-start-1 md:row-start-1 md:text-[30px]">
            {heading}
          </h1>
          <div className="order-3 w-full md:col-span-2 md:row-start-2">
            {cards.error ? (
              <p role="alert" className="error-text">
                {cards.error.message}
              </p>
            ) : dragging ? (
              <p role="status" className="text-[15px] text-muted-foreground">
                Moving #{dragging.id}
                {over && ` to ${STATUSES.find((status) => status.value === over)?.label}`}.
              </p>
            ) : (
              <BoardFacts
                workspaceId={workspaceId}
                projectId={projectId}
                shown={visible?.length}
                total={total}
                onEditProject={() => setDescribing(true)}
              />
            )}
          </div>
          {total !== 0 && (
            <div className="contents md:col-start-2 md:row-start-1 md:flex md:items-center md:gap-2">
              <BoardToolbar view={view} onChange={(next) => setSearch(paramsOfView(next), { replace: true })} assignees={assignees} labels={labels.data ?? []} />
              <button type="button" aria-label="New ticket" className="btn-primary order-2 md:order-none" onClick={() => setCreating(true)}>
                <Plus size={16} />
                <span>
                  New<span className="hidden md:inline"> ticket</span>
                </span>
              </button>
            </div>
          )}
        </div>
        {(labels.error || reorder.error) && <p role="alert" className="error-text mb-2">{(labels.error ?? reorder.error)?.message}</p>}
        {noMatch && (
          <div role="status" className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-[15px] text-muted-foreground md:mt-0 md:mb-4">
            No ticket matches.
            {isFiltered(view) && (
              <button type="button" className="btn-text h-8 px-3 text-primary" onClick={() => setSearch(paramsOfView(cleared(view)), { replace: true })}>
                Clear filters
              </button>
            )}
          </div>
        )}

        {/* Under 768px: one pill for each column. The chosen one shows its tiles. */}
        <div
          role="tablist"
          aria-label="Columns"
          className="-mx-4 mt-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] md:hidden [&::-webkit-scrollbar]:hidden"
        >
          {STATUSES.map((status, index) => (
            <button
              key={status.value}
              type="button"
              role="tab"
              id={`pill-${status.value}`}
              aria-selected={chosen === status.value}
              tabIndex={chosen === status.value ? 0 : -1}
              className={`h-10 shrink-0 rounded-full border px-4 text-[15px] font-medium ${chosen === status.value ? "border-transparent bg-(image:--gradient-primary) text-primary-foreground" : "border-border-strong bg-card"}`}
              onClick={() => setPill({ projectId, status: status.value })}
              // Left and Right go to the pill next to this one and choose it.
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                const to = STATUSES[(index + (event.key === "ArrowLeft" ? -1 : 1) + STATUSES.length) % STATUSES.length]!;
                setPill({ projectId, status: to.value });
                document.getElementById(`pill-${to.value}`)?.focus();
              }}
            >
              {status.label}
              <span
                className={`ml-2 font-mono text-[13px] font-normal ${chosen === status.value ? "" : "text-muted-foreground"}`}
              >
                {count(status.value)}
              </span>
            </button>
          ))}
        </div>
        {/* Under 768px the column a card was sent to is not in view: the refusal shows here. */}
        {move.error && (
          <p role="alert" className="error-text mt-4 md:hidden">
            {move.error.message}
          </p>
        )}

        <div className="relative mt-4 flex-1 gap-3.5 md:mt-0 md:grid md:grid-cols-5">
          {STATUSES.map((status) => {
            const inColumn = visible?.filter((card) => card.status === status.value) ?? [];
            const manual = view.order === "manual" && (status.value === "backlog" || status.value === "todo");
            const place = (cardId: number, anchorId: number, side: "before" | "after") => {
              if (status.value === "backlog" || status.value === "todo") reorder.mutate({ column: status.value, cardId, anchorId, side });
            };
            const takes = dragging !== null && dragging.status !== status.value;
            const sendingHere = sending?.status === status.value;
            // The column a card is going to: under the pointer, in the question, or being sent.
            const lit = over === status.value || confirming?.to === status.value || sendingHere;
            return (
              <section
                key={status.value}
                // Under 768px there is no column box and no column head: the pill is the head.
                className={`${chosen === status.value && total !== 0 ? "" : "hidden md:block"} md:rounded-xl md:p-3 ${total === 0 ? "md:border md:border-dashed md:border-border-strong" : "md:bg-surface-sunken"} ${lit ? "md:ring-2 md:ring-primary md:ring-inset" : ""}`}
                onDragOver={
                  takes
                    ? (event) => {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "move";
                        setOver(status.value);
                      }
                    : undefined
                }
                onDragLeave={(event) => {
                  // Leaving for a tile inside the column is not leaving the column.
                  if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                  setOver((now) => (now === status.value ? null : now));
                }}
                onDrop={
                  takes
                    ? (event) => {
                        event.preventDefault();
                        moveTo(dragging, status.value);
                      }
                    : undefined
                }
              >
                <h2 className="mb-3 hidden items-center gap-2 px-1 pt-1 text-[15px] leading-[1.3] font-semibold md:flex">
                  <span className={`size-2 rounded-full ${status.dot}`} />
                  {status.label}
                  <span className="font-mono text-[13px] font-normal text-muted-foreground">
                    {inColumn.length}
                  </span>
                </h2>
                {total === 0 ? (
                  <p className="px-1 text-sm text-muted-foreground">Empty</p>
                ) : (
                  <>
                    {lit && (
                      <p className="mb-2.5 hidden rounded-lg border border-dashed border-primary bg-brand/55 px-3.5 py-4 text-center text-sm font-semibold text-primary md:block">
                        {sendingHere ? "Moving..." : `Move to ${status.label}`}
                      </p>
                    )}
                    {move.error && move.variables?.status === status.value && (
                      <p role="alert" className="error-text mb-2.5 hidden px-1 md:block">
                        {move.error.message}
                      </p>
                    )}
                    {inColumn.length === 0 && <p className="text-sm text-muted-foreground md:hidden">Empty</p>}
                    <ul className="flex flex-col gap-2.5">
                      {inColumn.map((card, index) => (
                        <CardTile
                          key={card.id}
                          workspaceId={workspaceId}
                          card={card}
                          href={cardPath(workspaceId, projectId, card.id, workspaceSlug, projectKey)}
                          dragged={dragging?.id === card.id}
                          moving={sending?.id === card.id}
                          // The browser draws its copy of the tile right after this event, so the
                          // dashed box comes one moment later. The end waits the same way, to stay after it.
                          onDragStart={() => {
                            move.reset();
                            setTimeout(() => setDragging(card));
                          }}
                          onDragEnd={() =>
                            setTimeout(() => {
                              setDragging(null);
                              setOver(null);
                            })
                          }
                          onUp={manual && index > 0 && !reorder.isPending ? () => place(card.id, inColumn[index - 1]!.id, "before") : undefined}
                          onDown={manual && index + 1 < inColumn.length && !reorder.isPending ? () => place(card.id, inColumn[index + 1]!.id, "after") : undefined}
                          onPlace={manual && dragging?.status === status.value && dragging.id !== card.id && !reorder.isPending
                            ? side => place(dragging.id, card.id, side) : undefined}
                          onMove={(to) => moveTo(card, to)}
                          onDelete={() => setDeleting(card)}
                        />
                      ))}
                    </ul>
                  </>
                )}
              </section>
            );
          })}

          {/* Under 768px the card is in the flow, under the pills. From 768px it lies over the dashed columns. */}
          {total === 0 && (
            <div className="rounded-xl border bg-card p-6 shadow-lg md:absolute md:top-52 md:left-1/2 md:w-[min(90%,720px)] md:-translate-x-1/2 md:p-9">
              <h2 className="font-display text-[26px] leading-[1.2] font-bold text-balance">Start with one ticket</h2>
              <p className="mt-2 mb-6 max-w-lg text-[15px] text-muted-foreground">
                Describe a feature or a bug in your own words.
              </p>
              <button type="button" className="btn-primary" onClick={() => setCreating(true)}>
                <Plus size={16} /> New ticket
              </button>
              <AgentSetup workspaceId={workspaceId} />
            </div>
          )}
        </div>
      </div>

      {describing && project && (
        <ProjectDetailsDialog workspaceId={workspaceId} workspaceSlug={workspaceSlug} project={project} onClose={() => setDescribing(false)} />
      )}
      {creating && (
        <NewTicketDialog
          boardTicket
          workspaceId={workspaceId}
          create={(input) => api.createCard(workspaceId, projectId, input)}
          onClose={() => setCreating(false)}
        />
      )}
      {confirming && (
        <MoveCardDialog
          workspaceId={workspaceId}
          card={confirming.card}
          to={confirming.to}
          onClose={() => setConfirming(null)}
          onMoved={async () => {
            await queryClient.invalidateQueries({ queryKey: ["cards"] });
            setConfirming(null);
          }}
        />
      )}
      {deleting && (
        <DeleteCardDialog
          workspaceId={workspaceId}
          card={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => setDeleting(null)}
        />
      )}
    </Shell>
  );
}
