// What the board shows: a search, filters and an order. Pure, so it has tests.
import type { Card } from "../api";

export type Order = "manual" | "oldest" | "newest" | "updated" | "title";
export type PrFilter = "any" | "none" | "open" | "merged" | "closed";

export type BoardView = {
  q: string;
  /** "any", "mine" (the human or one of their agents), "none" (given to nobody), or the id of a member. */
  who: string;
  /** Only what waits for this human. */
  needsMe: boolean;
  pr: PrFilter;
  labels: number[];
  /** The order inside each column. */
  order: Order;
};

export const DEFAULT_VIEW: BoardView = { q: "", who: "any", needsMe: false, pr: "any", labels: [], order: "manual" };

export const ORDERS: { value: Order; label: string }[] = [
  { value: "manual", label: "Manual order" },
  { value: "oldest", label: "Oldest first" },
  { value: "newest", label: "Newest first" },
  { value: "updated", label: "Recently updated" },
  { value: "title", label: "Title A to Z" },
];

export const PR_FILTERS: { value: PrFilter; label: string }[] = [
  { value: "any", label: "Any" },
  { value: "none", label: "No pull request" },
  { value: "open", label: "Open or draft" },
  { value: "merged", label: "Merged" },
  { value: "closed", label: "Closed" },
];

/** The view with the search and the filters off. The order is kept. */
export const cleared = (view: BoardView): BoardView => ({ ...DEFAULT_VIEW, order: view.order });

/** How many of the filters are on. The search is not counted: it has its own field. */
export const filterCount = (view: BoardView) =>
  (view.who !== "any" ? 1 : 0) + (view.needsMe ? 1 : 0) + (view.pr !== "any" ? 1 : 0) + (view.labels.length ? 1 : 0);

export const isFiltered = (view: BoardView) => view.q.trim() !== "" || filterCount(view) > 0;

const oneOf = <T extends string>(value: string | null, choices: readonly T[], fallback: T): T =>
  choices.find((choice) => choice === value) ?? fallback;

/** The view in the address of the page. A value that is not one of the choices is the default. */
export function viewFromParams(params: URLSearchParams): BoardView {
  const who = params.get("who") ?? "any";
  return {
    q: params.get("q") ?? "",
    who: ["any", "mine", "none"].includes(who) || /^[1-9]\d*$/.test(who) ? who : "any",
    needsMe: params.get("needs") === "1",
    pr: oneOf(params.get("pr"), PR_FILTERS.map((one) => one.value), "any"),
    labels: [...new Set(params.getAll("label").filter(value => /^[1-9]\d*$/.test(value)).map(Number).filter(Number.isSafeInteger))],
    order: oneOf(params.get("order"), ORDERS.map((one) => one.value), DEFAULT_VIEW.order),
  };
}

/** Only what is not the default, so the plain board keeps a plain address. */
export function paramsOfView(view: BoardView): URLSearchParams {
  const params = new URLSearchParams();
  if (view.q !== "") params.set("q", view.q);
  if (view.who !== DEFAULT_VIEW.who) params.set("who", view.who);
  if (view.needsMe) params.set("needs", "1");
  if (view.pr !== DEFAULT_VIEW.pr) params.set("pr", view.pr);
  if (view.order !== DEFAULT_VIEW.order) params.set("order", view.order);
  for (const id of view.labels) params.append("label", String(id));
  return params;
}

/** `yourMove`: the rule of the "Your move" mark, given by the page so this file stays free of imports. */
export type ViewContext = { myId: number | undefined; yourMove: (card: Card) => boolean };

function matches(card: Card, view: BoardView, context: ViewContext) {
  const text = `#${card.id} ${card.title} ${card.description} ${card.assignee?.name ?? ""}`.toLowerCase();
  if (!view.q.trim().toLowerCase().split(/\s+/).every((word) => text.includes(word))) return false;

  const assignee = card.assignee;
  if (view.who === "none" && assignee !== null) return false;
  if (view.who === "mine" && !(assignee !== null && context.myId !== undefined && (assignee.id === context.myId || assignee.ownerId === context.myId))) return false;
  if (/^\d+$/.test(view.who) && assignee?.id !== Number(view.who)) return false;

  if (view.needsMe && !context.yourMove(card)) return false;

  if (view.labels.length && !card.labels?.some(label => view.labels.includes(label.id))) return false;

  const states = card.prs.map((pr) => pr.state);
  if (view.pr === "none" && card.prs.length > 0) return false;
  if (view.pr === "open" && !states.some((state) => state === "open" || state === "draft")) return false;
  if (view.pr === "merged" && !states.includes("merged")) return false;
  if (view.pr === "closed" && !states.includes("closed")) return false;
  return true;
}

const time = (iso: string) => Date.parse(iso) || 0;

/** The cards that pass the search and the filters, in the chosen order. A tie goes by ticket number. */
export function arrange(cards: Card[], view: BoardView, context: ViewContext): Card[] {
  const compare: Record<Order, (a: Card, b: Card) => number> = {
    manual: (a, b) => (a.manualRank ?? Infinity) - (b.manualRank ?? Infinity) || time(a.createdAt) - time(b.createdAt),
    oldest: (a, b) => time(a.createdAt) - time(b.createdAt),
    newest: (a, b) => time(b.createdAt) - time(a.createdAt),
    updated: (a, b) => time(b.updatedAt) - time(a.updatedAt),
    title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }),
  };
  const sign = view.order === "newest" ? -1 : 1;
  return cards
    .filter((card) => matches(card, view, context))
    .sort((a, b) => compare[view.order](a, b) || sign * (a.id - b.id));
}
