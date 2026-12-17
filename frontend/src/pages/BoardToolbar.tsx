import { ArrowUpDown, Search, SlidersHorizontal } from "lucide-react";
import type { Member, ProjectLabel } from "../api";
import { Menu, MenuItem } from "../components/Menu";
import { type BoardView, ORDERS, PR_FILTERS, cleared, filterCount, isFiltered } from "./boardView";

const heading = "px-2.5 pt-2 pb-1 text-[11px] leading-none font-semibold tracking-[0.14em] text-muted-foreground uppercase";

/**
 * The search, the filters and the order of the board, beside "New ticket". `assignees`: who has a
 * ticket on this board. On a phone the toolbar takes its own row under the title.
 */
export function BoardToolbar(props: { view: BoardView; onChange: (view: BoardView) => void; assignees: Member[]; labels: ProjectLabel[] }) {
  const { view, onChange, assignees } = props;
  const set = (edit: Partial<BoardView>) => onChange({ ...view, ...edit });
  const filters = filterCount(view);
  const order = ORDERS.find((one) => one.value === view.order)?.label ?? "";

  return (
    <div className="order-last flex w-full items-center gap-2 md:order-none md:w-auto">
      <div className="relative min-w-0 flex-1 md:w-60 md:flex-none">
        <Search
          size={16}
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <input
          type="search"
          aria-label="Search tickets"
          placeholder="Search tickets"
          className="field rounded-full pl-10"
          value={view.q}
          onChange={(event) => set({ q: event.target.value })}
        />
      </div>

      <Menu
        label={filters > 0 ? `Filters, ${filters} on` : "Filters"}
        place="top-full right-0 mt-1 max-h-[65dvh] overflow-y-auto"
        triggerClass="btn-quiet px-3.5 md:px-4"
        trigger={
          <>
            <SlidersHorizontal size={16} aria-hidden="true" />
            <span className="hidden sm:inline">Filters</span>
            {filters > 0 && (
              <span aria-hidden="true" className="rounded-full bg-primary px-1.5 text-xs leading-5 text-primary-foreground">
                {filters}
              </span>
            )}
          </>
        }
      >
        <p className={heading}>Assignee</p>
        <MenuItem current={view.who === "any"} onClick={() => set({ who: "any" })}>Anyone</MenuItem>
        <MenuItem current={view.who === "mine"} onClick={() => set({ who: "mine" })}>Mine and my agents</MenuItem>
        <MenuItem current={view.who === "none"} onClick={() => set({ who: "none" })}>Nobody</MenuItem>
        {assignees.map((member) => (
          <MenuItem key={member.id} current={view.who === String(member.id)} onClick={() => set({ who: String(member.id) })}>
            {member.name}
            {member.kind === "agent" && <span className="text-muted-foreground">agent</span>}
          </MenuItem>
        ))}
        {props.labels.length > 0 && <p className={heading}>Any selected label</p>}
        {props.labels.map(label => (
          <MenuItem key={label.id} checked={view.labels.includes(label.id)} onClick={() =>
            set({ labels: view.labels.includes(label.id) ? view.labels.filter(id => id !== label.id) : [...view.labels, label.id] })}>
            <span className="min-w-0 whitespace-normal wrap-anywhere">{label.name}</span>
          </MenuItem>
        ))}
        <p className={heading}>Pull request</p>
        {PR_FILTERS.map((one) => (
          <MenuItem key={one.value} current={view.pr === one.value} onClick={() => set({ pr: one.value })}>
            {one.label}
          </MenuItem>
        ))}
        <p className={heading}>Show</p>
        <MenuItem current={view.needsMe} onClick={() => set({ needsMe: !view.needsMe })}>Only what waits for me</MenuItem>
        {isFiltered(view) && (
          <div className="mt-1 border-t pt-1">
            <MenuItem onClick={() => onChange(cleared(view))}>Clear filters</MenuItem>
          </div>
        )}
      </Menu>

      <Menu
        label={`Order: ${order}`}
        place="top-full right-0 mt-1"
        triggerClass="btn-quiet px-3.5 md:px-4"
        trigger={
          <>
            <ArrowUpDown size={16} aria-hidden="true" />
            <span className="hidden lg:inline">{order}</span>
          </>
        }
      >
        <p className={heading}>Order inside a column</p>
        {ORDERS.map((one) => (
          <MenuItem key={one.value} current={view.order === one.value} onClick={() => set({ order: one.value })}>
            {one.label}
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}
