import { useQuery } from "@tanstack/react-query";
import { type Card, api } from "../api";
import { AgentSetup, EngineReadiness } from "./EngineReadiness";
import { ENGINE_NAMES } from "../engines";

/** The halo dot of a line that waits for a person: orange, with a ring at 22% of its color. */
export const WAITING_DOT = "mx-[3px] bg-move ring-3 ring-move/22";
/** The halo dot of an agent at work: teal. */
const WORKING_DOT = "mx-[3px] bg-primary ring-3 ring-primary/22";
/** A quiet wait: a plain grey dot, no ring. */
const QUIET_DOT = "bg-border-strong";

/** A dot and a short sentence. The sentence wraps: a long name never cuts the action. */
export function StatusLine(props: { dot: string; words: string; className: string }) {
  return (
    <p
      className={`flex items-start text-sm text-muted-foreground ${props.dot === QUIET_DOT ? "gap-2" : "gap-1"} ${props.className}`}
    >
      <span aria-hidden className={`mt-1.5 size-2 shrink-0 rounded-full ${props.dot}`} />
      <span className="min-w-0 wrap-break-word">{props.words}</span>
    </p>
  );
}

/**
 * The status line of a card that is given to an agent and in progress.
 * Queued: the run waits to be taken. Running: a daemon started the agent. Both name the engine of
 * the run, which stays the one it was queued with when the agent changes. An active run is always
 * for the assignee. Running and waiting: the agent's terminal asks its owner something. No run: the
 * card waits for the owner of the agent, the only one who can start it.
 */
export function RunLine(props: { workspaceId: number; card: Card; className: string; detail?: boolean }) {
  const { run, assignee, startBy } = props.card;
  const me = useQuery({ queryKey: ["me"], queryFn: api.me });
  const members = useQuery({
    queryKey: ["members", props.workspaceId],
    queryFn: () => api.members(props.workspaceId),
    enabled: startBy !== null || run?.waits === true,
  });
  if (!assignee) return null;
  /** "you", or the name of that human. Undefined until the list of members is in. */
  const nameOf = (userId: number | null) =>
    userId === me.data?.user.id ? "you" : members.data?.find((member) => member.id === userId)?.name;

  const ownComputerAgent = assignee.start === "computer" && assignee.ownerId === me.data?.user.id;
  const setup = props.detail && ownComputerAgent && !run &&
    ["backlog", "todo", "in_progress"].includes(props.card.status)
    ? <AgentSetup workspaceId={props.workspaceId} agentId={assignee.id} cardId={props.card.id} /> : null;
  let words: string;
  let dot: string;
  if (run?.waits) {
    if (assignee.managed) {
      words = run.wait ? `Waiting for you to answer ${assignee.name}` : `${assignee.name} is waiting for an answer`;
    } else {
      const owner = nameOf(assignee.ownerId);
      if (!owner) return null;
      words = `Waiting for ${owner} to answer ${assignee.name}`;
    }
    dot = WAITING_DOT;
  } else if (run) {
    const running = run.state === "running";
    words = running ? `Running with ${ENGINE_NAMES[run.engine]}` : `Queued for ${ENGINE_NAMES[run.engine]}.`;
    dot = running ? WORKING_DOT : QUIET_DOT;
  } else {
    const owner = nameOf(startBy);
    if (startBy === null || !owner) return setup;
    words = `Waiting for ${owner} to start ${assignee.name}`;
    dot = WAITING_DOT;
  }
  return <>
    <StatusLine dot={dot} words={words} className={props.className} />
    {setup}
    {run?.state === "queued" && ownComputerAgent && run.agentId === assignee.id &&
      <EngineReadiness workspaceId={props.workspaceId} engine={run.engine} cardId={props.card.id} view="queued" />}
  </>;
}
