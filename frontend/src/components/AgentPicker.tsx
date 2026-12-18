import { useQuery } from "@tanstack/react-query";
import { Settings } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { api, REFRESH_MS, type PlanningAgent, type PlanningComputer, type PlanningTarget } from "../api";

function target(agent: PlanningAgent, computer: PlanningComputer | undefined, computerChoice: PlanningTarget["computerChoice"]): PlanningTarget {
  return {
    id: agent.id,
    name: agent.name,
    computerId: computer?.id ?? null,
    computerName: computer?.name ?? null,
    connected: computer?.connected ?? false,
    computerChoice,
  };
}

/**
 * The choice of agent and computer: one gear button that opens a small popover. Selection only
 * names a destination. The surrounding form owns the explicit send. The gear shows an orange dot
 * when the choice made cannot send yet (the computer is missing or not connected).
 */
export function AgentPicker({ workspaceId, value, onChange, disabled }: {
  workspaceId: number;
  value: PlanningTarget | null;
  onChange: (choice: PlanningTarget | null) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const agents = useQuery({
    queryKey: ["planning-agents", workspaceId],
    queryFn: () => api.planningAgents(workspaceId),
    refetchInterval: REFRESH_MS,
  });
  const agent = agents.data?.find((item) => item.id === value?.id);
  const computer = agent?.computers.find((item) => item.id === value?.computerId);

  // The query and this correction run also while the popover is closed.
  useEffect(() => {
    if (!value || (!agents.data && !agents.error)) return;
    const ready = agent?.computers.filter((item) => item.connected) ?? [];
    // When the only ready computer becomes one of several, ask which account to use.
    if (agent && !agents.error && value.computerChoice === "automatic" && ready.length > 1 && (value.computerId === null || computer?.connected)) {
      onChange(target(agent, undefined, "required"));
      return;
    }
    // A disconnected or revoked target keeps its identity. Only an unbound selection may get the sole ready computer.
    const current = value.computerId === null && value.computerChoice === "automatic" && !agents.error && ready.length === 1
      ? ready[0] : computer;
    const nextName = agent?.name ?? value.name;
    const nextComputerName = current?.name ?? value.computerName;
    const nextId = current?.id ?? value.computerId;
    const connected = !!current?.connected && !agents.error;
    if (value.name !== nextName || value.computerName !== nextComputerName || value.computerId !== nextId || value.connected !== connected) {
      onChange({ ...value, name: nextName, computerId: nextId, computerName: nextComputerName, connected });
    }
  }, [agents.data, agents.error, agent, computer, value, onChange]);

  // Like the Menu: focus goes in, and a click outside closes it. It stays open on a pick, because it holds two selects.
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>("select:not(:disabled), button:not(:disabled)")?.focus();
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (open && event.key === "Escape") {
      setOpen(false);
      button.current?.focus();
    }
  };

  const hint = id + "-account";
  const blocked = !!value && (!value.connected || value.computerId === null);
  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown} onBlur={(event) => {
      // Tab to something outside closes it. A click on plain text has no related target: the mouse handler covers it.
      if (open && event.relatedTarget && !root.current?.contains(event.relatedTarget as Node)) setOpen(false);
    }}>
      <button
        ref={button}
        type="button"
        aria-label="Agent and computer"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-describedby={blocked ? id + "-blocked" : undefined}
        title="Agent and computer"
        className={`relative flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground ${open ? "bg-muted text-foreground" : ""}`}
        onClick={() => setOpen(!open)}
      >
        <Settings size={18} />
        {blocked && <span aria-hidden className="absolute top-0.5 right-0.5 size-2 rounded-full bg-warning ring-2 ring-background" />}
      </button>
      {blocked && <span id={id + "-blocked"} className="sr-only">This choice cannot send yet.</span>}
      {open && (
        <div
          role="dialog"
          aria-label="Agent and computer"
          className="absolute top-full right-0 z-20 mt-1 flex w-[min(300px,calc(100vw-32px))] flex-col gap-3 rounded-lg border bg-card px-3 pt-2.5 pb-2 shadow-lg"
        >
          <p className="text-[11px] leading-none font-semibold tracking-[0.14em] text-muted-foreground uppercase">Send replies to</p>
          <div className="min-w-0">
            <label htmlFor={id} className="mb-1.5 block text-[13px] font-medium text-muted-foreground">Agent</label>
            <select
              id={id}
              className="field h-[38px] min-w-0 py-0 text-sm"
              value={value?.id ?? ""}
              onChange={(event) => {
                const next = agents.data?.find((item) => item.id === Number(event.target.value));
                const ready = next?.computers.filter((item) => item.connected) ?? [];
                onChange(next ? target(next, ready.length === 1 ? ready[0] : undefined, ready.length > 1 ? "required" : "automatic") : null);
              }}
              disabled={disabled || !!agents.error || !agents.data?.length}
              aria-describedby={hint}
            >
              <option value="">Choose an agent</option>
              {value && !agent && <option value={value.id} disabled>{value.name} · Unavailable</option>}
              {agents.data?.map((item) => (
                <option key={item.id} value={item.id}>{item.name} · {item.connected ? "Connected" : "Unavailable"}</option>
              ))}
            </select>
          </div>
          {value && (
            <div className="min-w-0">
              <label htmlFor={id + "-computer"} className="mb-1.5 block text-[13px] font-medium text-muted-foreground">Computer</label>
              <select
                id={id + "-computer"}
                className="field h-[38px] min-w-0 py-0 text-sm"
                value={value.computerId ?? ""}
                onChange={(event) => {
                  const chosen = agent?.computers.find((item) => item.id === Number(event.target.value));
                  if (agent) onChange(target(agent, chosen, "explicit"));
                }}
                disabled={disabled || !!agents.error || !agent?.computers.length}
                aria-describedby={hint}
              >
                <option value="" disabled>Choose a computer</option>
                {value.computerId !== null && !computer && (
                  <option value={value.computerId} disabled>{value.computerName} · Unavailable</option>
                )}
                {agent?.computers.map((item) => (
                  <option key={item.id} value={item.id} disabled={!item.connected}>
                    {item.name} · {item.connected ? "Connected" : "Unavailable"}
                  </option>
                ))}
              </select>
            </div>
          )}
          <p id={hint} className="text-[13px] leading-relaxed wrap-anywhere text-muted-foreground">
            {agents.isPending ? "Checking your computer agents…" : agents.data?.length === 0
              ? "You have no computer agents here. You can still save your text."
              : value && !value.connected && value.computerChoice !== "required"
                ? "You can still save your text. Your computer may be offline or running an older daemon."
              : value?.computerChoice === "required"
                ? "Choose a computer before sending. It uses the Claude Code account signed in there."
              : value?.computerName
                ? `Sending to ${value.name} uses the Claude Code account signed in on ${value.computerName}.`
                : "Sending uses the Claude Code account signed in on the selected computer."}
            {" Planning uses the verified local Claude Code subscription and connects directly to Anthropic, ignoring personal endpoint settings. Only Team on macOS is eligible. Pro, Max and Enterprise accounts have yet to qualify."}
          </p>
          {agents.error && (
            <div className="flex flex-wrap items-center gap-2">
              <span role="alert" className="error-text">Couldn’t check your computer agents.</span>
              <button type="button" className="btn-text" disabled={agents.isFetching} onClick={() => void agents.refetch()}>
                Check again
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
