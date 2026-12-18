import { useQuery } from "@tanstack/react-query";
import { Bot } from "lucide-react";
import type { ReactNode } from "react";
import { api } from "../api";
import { initials } from "../member";

/**
 * The line under a message: a dot and one sentence. `ok` is done (green), `run` is work in
 * progress (teal with a halo), `need` is what a person must act on (orange), `grey` is quiet.
 * `action` is a button beside the sentence, like "Retry with ace-dev".
 */
export type TurnStatus = { kind: "ok" | "run" | "need" | "grey"; text: string; action?: ReactNode };

const DOTS: Record<TurnStatus["kind"], string> = {
  ok: "bg-success",
  run: "bg-primary ring-[3px] ring-primary/20",
  need: "bg-warning ring-[3px] ring-warning/20",
  grey: "bg-muted-foreground",
};

/** One message of a conversation. `me` is on the right, `agent` on the left. It shows what it is given; only the avatar of `me` reads the signed in user. */
export function Turn(props: {
  side: "me" | "agent";
  speaker?: "agent";
  name: string;
  /** The time, already written for a person ("12 Nov, 09:14"). */
  time: string;
  text: string;
  attachment?: ReactNode;
  status?: TurnStatus;
}) {
  const { side, name, time, text, status } = props;
  const agentSpeaker = props.speaker === "agent";
  const me = side === "me";
  // The human's own messages are labeled "You", but the avatar shows who they are. Same cache as the shell.
  const user = useQuery({ queryKey: ["me"], queryFn: api.me, enabled: me });
  return (
    <div className={`flex items-start gap-2.5 px-3 py-2 md:px-5 ${me ? "flex-row-reverse" : ""}`}>
      <span
        aria-hidden
        className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand text-[11px] font-semibold text-brand-foreground"
      >
        {agentSpeaker ? <Bot size={16} /> : initials(me ? (user.data?.user.name ?? name) : name)}
      </span>
      <div className={`flex max-w-[min(560px,86%)] min-w-0 flex-col ${me ? "items-end" : ""}`}>
        <div className={`mx-1.5 mb-1 flex items-baseline gap-2.5 ${me ? "flex-row-reverse" : ""}`}>
          <b className="text-sm font-semibold">
            {agentSpeaker && <span className="sr-only">Agent: </span>}
            {name}
          </b>
          <span className="text-[13px] text-muted-foreground">{time}</span>
        </div>
        <div
          className={`rounded-lg px-3.5 py-3 whitespace-pre-wrap wrap-anywhere ${me ? "rounded-br-[4px] bg-brand text-foreground" : "rounded-bl-[4px] bg-surface-sunken"}`}
        >
          {text}
          {props.attachment}
        </div>
        {status && (
          <p role="status" className={`mx-1.5 mt-1.5 flex items-start gap-2 text-sm text-muted-foreground ${me ? "justify-end text-right" : ""}`}>
            <i aria-hidden className={`mt-[7px] size-2 shrink-0 rounded-full ${DOTS[status.kind]}`} />
            <span className="flex flex-wrap items-center gap-x-1">
              {status.text}
              {status.action}
            </span>
          </p>
        )}
      </div>
    </div>
  );
}
