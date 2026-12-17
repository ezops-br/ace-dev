import { useMutation } from "@tanstack/react-query";
import { ExternalLink, Send } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { api, type ChatTurn, type NewPlanTurn, type Plan, type PlanProposal, type PlanningTarget, type RetryTurn, type TurnWork } from "../../api";
import { AgentPicker } from "../../components/AgentPicker";
import { Turn, type TurnStatus } from "../../components/Turn";
import { outcomeUnknown, targetLabel, useTurnRequest, type AgentSelection, type CreatorPlan } from "./planRequests";
import { mcpByline, needsReview, waitingIntake, type ProposalTurn } from "./proposals";

type RoomProps = AgentSelection & { workspaceId: number; plan: CreatorPlan; onUpdated: (plan: Plan) => void };
type RefineTarget = { key: string; title: string; number: number; revision: number };
type Review = (turn: ProposalTurn, trigger: HTMLElement) => void;

const eyebrow = "text-[11px] leading-none font-semibold tracking-[0.14em] text-muted-foreground uppercase";
/** A quiet text button for the line under a message, like "Send to ace-dev". */
const lineButton = "inline-flex h-8 max-w-full items-center rounded-full px-2.5 text-left text-[13px] font-semibold wrap-anywhere text-primary hover:bg-muted disabled:opacity-60";

function workLabel(work: TurnWork) {
  const target = targetLabel({ name: work.agentName, computerName: work.computerName });
  switch (work.state) {
    case "offline": return `${target} is offline. The message is saved.`;
    case "queued": return `Waiting for ${target}.`;
    case "running": return `${target} is working.`;
    case "completed": return `${target} completed this request.`;
    case "failed": {
      const reasons: Record<string, string> = {
        timeout: "The request timed out.", interrupted: "The connection ended.", invalid_output: "The reply could not be applied to the requested scope.",
        revision_changed: "The saved scope changed.", computer_unavailable: "The selected computer is unavailable.", agent_unavailable: "The selected agent is unavailable.",
      };
      return `${target} could not complete this request.${work.reason && reasons[work.reason] ? ` ${reasons[work.reason]}` : ""}`;
    }
  }
}

/** Grey is quiet, teal is work, green is done, orange is what a person must act on (a send that failed). */
const WORK_KIND: Record<TurnWork["state"], TurnStatus["kind"]> = { offline: "need", queued: "grey", running: "run", completed: "ok", failed: "need" };

const turnName = (turn: ChatTurn) => turn.origin === "mcp" ? turn.agentName ?? "MCP" : turn.role === "user" ? "You" : turn.agentName ?? "Assistant";
const turnTime = (turn: ChatTurn) => new Date(turn.createdAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function PlanNoteForm(props: RoomProps & { target?: RefineTarget; onSaved?: (sent: boolean) => void; onCancel?: () => void }) {
  const { workspaceId, plan, target, agent } = props;
  const [text, setText] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [notice, setNotice] = useState("");
  const attempt = useTurnRequest();
  const submittedTo = useRef("");
  const save = useMutation({
    mutationKey: [target ? "plan-editor" : "plan-note", workspaceId, plan.projectId, plan.id],
    mutationFn: (input: NewPlanTurn) => api.addPlanTurn(workspaceId, plan.projectId, plan.id, input),
  });
  const kind = target ? "refine" : drafting && plan.status === "draft" ? "plan" : "chat";
  const revision = target?.revision ?? plan.revision;
  const stale = !!target && (plan.revision !== revision || plan.status === "published");
  const blocked = save.isPending || !text.trim();
  const id = target ? "refinement-note" : "plan-note";
  const unconfirmed = outcomeUnknown(save.error) ? save.variables : undefined;

  function submit(destination: PlanningTarget | null) {
    if (blocked || unconfirmed || (destination && (!destination.connected || !destination.computerId || stale))) return;
    submittedTo.current = targetLabel(destination);
    const body = target ? `Refinement for task ${target.number}, “${target.title}” (revision ${revision})\n\n${text}` : text;
    const input: Omit<NewPlanTurn, "clientRequestId"> = { text: body, agentId: destination?.id ?? null, computerId: destination?.computerId ?? null, kind };
    if (kind !== "chat") input.revision = revision;
    if (target) input.taskKey = target.key;
    send(attempt.forInput(input));
  }
  function send(input: NewPlanTurn) {
    save.mutate(input, {
      onSuccess: (updated) => {
        props.onUpdated(updated);
        attempt.done();
        setText("");
        setNotice(input.agentId === null ? "Note saved." : "Request saved. Follow its status in the conversation.");
        props.onSaved?.(input.agentId !== null);
      },
    });
  }
  // In the room the gear is in the top bar of the panel. In the task dialog it sits by the label.
  const label = <label className="label mb-0" htmlFor={id}>{target ? "Refinement note" : "Plan note"}</label>;
  const small = target ? "" : " h-8 px-3.5 text-[13px]";
  return (
    <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); submit(null); }}>
      {target ? (
        <div className="flex items-center justify-between gap-2">
          {label}
          <AgentPicker workspaceId={workspaceId} value={agent} onChange={props.onAgentChange} disabled={save.isPending || !!unconfirmed} />
        </div>
      ) : label}
      <textarea id={id} className="field block h-auto max-h-44 resize-y py-2.5 leading-normal" autoFocus={!!target} rows={target ? 4 : 2}
        value={text} readOnly={save.isPending || !!unconfirmed} placeholder={target ? "What should change in this task?" : "Add a question or decision…"}
        onChange={(event) => { setText(event.target.value); setNotice(""); }} />
      {!target && plan.status === "draft" && (
        <label className="flex min-h-8 items-start gap-2.5 text-sm">
          <input type="checkbox" className="mt-[3px] size-4 accent-primary" checked={drafting} disabled={save.isPending || !!unconfirmed}
            onChange={(event) => setDrafting(event.target.checked)} />
          Request a scope proposal for revision {plan.revision}
        </label>
      )}
      {kind !== "chat" && (
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          The agent can propose changes to {target ? "this task" : "the scope"}. Only you see the proposal until you apply it.
          {plan.sourceConversationId !== null && " Sending includes the original chat snapshot and this private conversation."}
        </p>
      )}
      {stale && <p role="alert" className="error-text">The scope changed. Reopen the saved task to request a refinement.</p>}
      {save.error && <p role="alert" className="error-text">{unconfirmed ? "The server did not confirm this message. Retry the original request to recover it." : save.error.message}</p>}
      {notice && <p role="status" className="text-[13px] text-muted-foreground">{notice}</p>}
      <div className={target ? "dialog-footer flex-wrap" : "flex flex-wrap justify-end gap-2"}>
        {target && <button type="button" className="btn-text" disabled={save.isPending} onClick={props.onCancel}>Cancel</button>}
        {unconfirmed ? <button type="button" className={`btn-primary${small}`} onClick={() => send(unconfirmed)}>
          {unconfirmed.agentId === null ? "Retry save note" : `Retry send to ${submittedTo.current}`}
        </button> : <><button type="submit" className={`btn-quiet${small}`} disabled={blocked || stale}>
          {save.isPending && save.variables?.agentId === null ? "Saving..." : target ? "Save refinement note" : "Save note"}
        </button>
        <button type="button" className={`btn-primary${small}`} disabled={blocked || stale || !agent?.connected || !agent.computerId} onClick={() => agent && submit(agent)}>
          <Send size={target ? 16 : 14} aria-hidden="true" />
          {save.isPending && save.variables?.agentId != null ? "Sending..." :
            target ? `Request refinement from ${targetLabel(agent)}` : `Send to ${targetLabel(agent)}`}
        </button></>}
      </div>
    </form>
  );
}

/**
 * A private proposal and the way to review it. Orange while it waits for the creator, unless it is
 * `quiet`: the scope already shows the same proposal, and one prominent card is enough.
 */
export function ProposalCard({ plan, proposal, detail, quiet, className = "", onReview }: {
  plan: Pick<Plan, "status" | "revision" | "visibility">; proposal: PlanProposal; detail?: string; quiet?: boolean; className?: string;
  onReview: (from: HTMLElement) => void;
}) {
  const waiting = !quiet && needsReview(plan, proposal);
  return (
    <div className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border px-3.5 py-3 ${waiting ? "border-warning" : ""} ${className}`}>
      <div className="min-w-0">
        <p className="text-sm font-semibold">Private proposal · Revision {proposal.revision}</p>
        <p className="text-[13px] wrap-anywhere text-muted-foreground">
          {detail ?? (proposal.taskKey
            ? proposal.draft.tasks.find((one) => one.key === proposal.taskKey)?.title
            : !needsReview(plan, proposal) ? `Made for revision ${proposal.revision}. ${plan.status === "published" ? "The plan is published." : `The saved scope is now revision ${plan.revision}.`}`
            : `Proposed changes to the scope. ${plan.visibility === "private" ? "Applying keeps the plan private." : "Only you see this until you apply it."}`)}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {waiting && (
          <span className="inline-flex h-[22px] shrink-0 items-center rounded-full bg-move px-2.5 text-xs font-semibold whitespace-nowrap text-move-foreground">Needs your review</span>
        )}
        <button type="button" className="btn-quiet h-8 px-3.5 text-[13px]" onClick={(event) => onReview(event.currentTarget)}>Review proposal</button>
      </div>
    </div>
  );
}

/** A note under a message, lined up with the bubble. */
function Under({ me, children }: { me: boolean; children: ReactNode }) {
  return (
    <div className="px-3 md:px-5">
      <div className={`max-w-[min(560px,86%)] ${me ? "mr-[38px] ml-auto text-right" : "ml-[38px]"}`}>{children}</div>
    </div>
  );
}

function SourceTurn({ turn }: { turn: ChatTurn }) {
  const byline = mcpByline(turn);
  return <Turn side={turn.role === "user" ? "me" : "agent"} name={turnName(turn)} time={turnTime(turn)} text={turn.text}
    status={byline ? { kind: "grey", text: byline } : undefined} />;
}

/** A message of the private conversation: its work state, a way to send it again, and a proposal to review. */
function PlanTurn({ turn, room, quiet, onReview }: { turn: ChatTurn; room: RoomProps; quiet: boolean; onReview: Review }) {
  const { workspaceId, plan, agent } = room;
  const attempt = useTurnRequest();
  const submittedTo = useRef("");
  const retry = useMutation({
    mutationFn: (input: RetryTurn) => api.retryPlanTurn(workspaceId, plan.projectId, plan.id, turn.id, input),
  });
  const unconfirmed = outcomeUnknown(retry.error) ? retry.variables : undefined;
  const send = (input: RetryTurn) => retry.mutate(input, {
    onSuccess: (updated) => { room.onUpdated(updated); attempt.done(); },
  });
  const me = turn.role === "user";
  const byline = mcpByline(turn);
  const intent = turn.intent;
  const generation = intent?.kind === "plan" || intent?.kind === "refine";
  const outdated = generation && (intent.revision !== plan.revision || plan.status === "published");
  // A message can be sent while it has no work, or when the work is offline or failed.
  const sendable = me && turn.origin !== "mcp" && (!turn.work || ["offline", "failed"].includes(turn.work.state)) &&
    (!!agent || !!turn.work || generation || !!unconfirmed);
  let effect = intent?.kind === "refine" ? "Task refinement" : "Scope proposal";
  if (intent?.kind === "refine" && intent.taskKey) {
    const task = intent.revision === plan.revision
      ? plan.tasks.find((task) => task.key === intent.taskKey)
      : undefined;
    effect = task ? `Refinement for “${task.title}”` : `Refinement for task ${intent.taskKey}`;
  }

  const action = sendable && !outdated && (
    <button type="button" className={lineButton}
      disabled={retry.isPending || (!unconfirmed && (!agent?.connected || !agent.computerId))} onClick={() => {
        if (unconfirmed) { send(unconfirmed); return; }
        if (!agent?.connected || !agent.computerId) return;
        submittedTo.current = targetLabel(agent);
        send(attempt.forInput({ agentId: agent.id, computerId: agent.computerId }));
      }}>
      {retry.isPending ? "Sending..." : unconfirmed ? `Retry send to ${submittedTo.current}` : turn.work ? `Retry with ${agent ? targetLabel(agent) : "a selected agent"}` : `Send to ${targetLabel(agent)}`}
    </button>
  );
  let status: TurnStatus | undefined;
  if (turn.work) status = { kind: WORK_KIND[turn.work.state], text: [byline, workLabel(turn.work)].filter(Boolean).join(" · "), action: action || undefined };
  else if (byline) status = { kind: "grey", text: byline };
  else if (me) status = { kind: "grey", text: "Saved.", action: action || undefined };

  return (
    <div className="min-w-0">
      <Turn side={me ? "me" : "agent"} name={turnName(turn)} time={turnTime(turn)} text={turn.text} status={status} />
      {sendable && generation && (
        <Under me={me}>
          <p className="text-[13px] leading-relaxed wrap-anywhere text-muted-foreground">
            {effect} · Revision {intent.revision}. {outdated ? "This request is for an earlier or published scope." :
              plan.sourceConversationId !== null ? "Sending includes the frozen original chat and the private plan conversation." : "The agent returns a private proposal for review."}
          </p>
        </Under>
      )}
      {retry.error && sendable && !outdated && (
        <Under me={me}>
          <p role="alert" className="error-text">{unconfirmed ? "The server did not confirm this attempt. Retry with its original agent and computer." : retry.error.message}</p>
        </Under>
      )}
      {turn.proposal && (
        <div className="px-3 pl-[50px] md:px-5 md:pl-[58px]">
          <ProposalCard plan={plan} proposal={turn.proposal} quiet={quiet} className="mt-2.5" onReview={(from) => onReview(turn as ProposalTurn, from)} />
        </div>
      )}
    </div>
  );
}

/** The private conversation of the plan: the saved chat, the notes, and the box to add one. */
export function PlanConversation(props: RoomProps & { mobileOpen: boolean; onReview: Review }) {
  const { plan, workspaceId } = props;
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const fromChat = plan.sourceConversationId !== null;
  // The scope shows the waiting intake proposal; its place in the history stays, without a second orange card.
  const inScope = waitingIntake(plan)?.id;
  // It opens at the latest message, and stays there while the person has not scrolled up.
  useEffect(() => {
    if (follow.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [plan.turns.length, plan.sourceTurns.length, props.mobileOpen]);
  return (
    <section aria-label="Private plan conversation" className="flex min-h-0 flex-col bg-card lg:h-full">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2.5 md:px-5">
        <h2 className="text-[15px] font-semibold">Private conversation</h2>
        <div className="flex items-center gap-1.5">
          {fromChat && (
            <Link to={`/w/${workspaceId}/chat/${plan.sourceConversationId}`} className="inline-flex min-h-8 items-center gap-1 rounded-full px-2 text-[13px] font-medium text-primary hover:underline">
              Source chat <ExternalLink size={13} aria-hidden="true" />
            </Link>
          )}
          <AgentPicker workspaceId={workspaceId} value={props.agent} onChange={props.onAgentChange} />
        </div>
      </header>
      <div ref={feed} role="region" aria-label="Conversation history" tabIndex={0}
        className="max-h-[60dvh] min-h-0 overflow-y-auto py-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring lg:max-h-none lg:flex-1"
        onScroll={() => { const el = feed.current; if (el) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; }}>
        {fromChat && (
          <section>
            <h3 className={`${eyebrow} px-3 pt-3.5 md:px-5`}>From the original chat</h3>
            <ol aria-label="Original chat messages at handoff">
              {plan.sourceTurns.map((turn) => <li key={turn.id} className="min-w-0"><SourceTurn turn={turn} /></li>)}
            </ol>
          </section>
        )}
        {fromChat && <h3 className={`${eyebrow} px-3 pt-3.5 pb-1 md:px-5`}>Plan conversation</h3>}
        {plan.turns.length ? (
          <ol aria-label="Plan messages">
            {plan.turns.map((turn) => <li key={turn.id} className="min-w-0"><PlanTurn turn={turn} room={props} quiet={turn.id === inScope} onReview={props.onReview} /></li>)}
          </ol>
        ) : <p className="px-4 py-3 text-sm text-muted-foreground md:px-5">No plan notes yet.</p>}
      </div>
      <div className="max-h-[55%] shrink-0 overflow-y-auto border-t bg-card px-4 py-4 md:px-5">
        <PlanNoteForm {...props} onSaved={() => { follow.current = true; if (feed.current) feed.current.scrollTop = feed.current.scrollHeight; }} />
      </div>
    </section>
  );
}
