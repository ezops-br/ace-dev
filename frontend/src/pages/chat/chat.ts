// What the chat says about a message and its work. Pure, so it has tests.
import type { TurnWork } from "../../api";

export type StatusKind = "ok" | "run" | "need" | "grey";


/** "ace-dev on Sam's MacBook", or only the agent when the computer is not known. */
export const namedTarget = (agentName: string, computerName: string | null) =>
  computerName ? `${agentName} on ${computerName}` : agentName;

/**
 * The line under a message of the human: one sentence and the color of its dot.
 * Grey is quiet, teal is an agent at work, green is done, orange is a person who must act.
 */
export function workStatus(work: TurnWork | null): { kind: StatusKind; text: string } {
  if (!work) return { kind: "grey", text: "Saved." };
  const target = namedTarget(work.agentName, work.computerName);
  switch (work.state) {
    case "queued": return { kind: "grey", text: `Waiting for ${target}.` };
    case "running": return { kind: "run", text: `${target} is working on a reply.` };
    case "completed": return { kind: "ok", text: `Reply received from ${target}.` };
    case "offline": return { kind: "need", text: `Message saved. Could not reach ${target}.` };
    case "failed":
      if (work.reason === "offline" || work.reason === "agent_unavailable" || work.reason === "computer_unavailable") {
        return { kind: "need", text: `Message saved. Could not reach ${target}.` };
      }
      if (work.reason === "timeout") return { kind: "need", text: `Message saved. The reply from ${target} timed out.` };
      return { kind: "need", text: `Message saved. ${target} could not finish the reply.` };
  }
}

const sameYear = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const otherYear = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** The time above a message: "12 Nov, 09:14". The year is there only when it is not this one. */
export function turnTime(iso: string, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return (at.getFullYear() === now.getFullYear() ? sameYear : otherYear).format(at);
}
