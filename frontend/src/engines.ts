// The words for engines, kept in one place so My agents, My computers and the cards say the same.

import type { Computer, Engine, EngineStatus } from "./api";

export const ENGINE_NAMES: Record<Engine, string> = { claude: "Claude Code", codex: "Codex" };

/**
 * The engines a person can choose for an agent. Codex is not offered yet: no daemon can start it.
 * To offer it, add "codex" here in the same release as the daemon's Codex launcher
 * (`hcTerminals.engines` in backend/src/daemon/adapters/hc-terminals.ts). With one engine the
 * board shows it and offers no choice.
 */
export const OFFERED_ENGINES: Engine[] = ["claude"];

/** What changing the engine does. A run keeps the engine it was queued with. */
export const ENGINE_HELPER = "The new engine applies to future runs. Queued cards keep the engine they were queued with.";

const STATUS_WORDS: Record<EngineStatus, string> = {
  ready: "ready",
  missing: "not installed",
  signed_out: "needs a sign-in",
  unknown: "no clear answer",
};

/**
 * The line of a computer about the engines it checked, for the engines offered. Null when its
 * daemon was never seen. `when` writes a time.
 */
export function enginesLine(computer: Pick<Computer, "lastSeenAt" | "engines">, when: (iso: string) => string): string | null {
  const { engines } = computer;
  if (engines === null) return computer.lastSeenAt === null ? null : "Engines not checked. Update the daemon on this computer.";
  const found = OFFERED_ENGINES.map((engine) => `${ENGINE_NAMES[engine]} ${STATUS_WORDS[engines[engine]]}`).join(", ");
  return engines.current
    ? `${found}. Checked ${when(engines.checkedAt)}.`
    : `${found} at the last check, ${when(engines.checkedAt)}. It may have changed since.`;
}

/** Read M3's server-stamped connection and check freshness for the owner's workspace computers. */
export function engineReadiness(engine: Engine, computers: readonly Computer[]): {
  text: string;
  ready?: boolean;
  action?: string;
  next?: "connect" | "check" | "provider";
} {
  const name = ENGINE_NAMES[engine];
  if (!OFFERED_ENGINES.includes(engine)) return { text: `${name} is unavailable.` };
  const connected = computers.filter(c => c.connected);
  if (!connected.length) return computers.some(c => c.lastSeenAt !== null)
    ? { text: "Computer offline.", action: "Reconnect a computer", next: "connect" }
    : { text: "No connected computer.", action: "Connect a computer", next: "connect" };
  const current = connected.flatMap(c => c.engines?.current ? [c.engines[engine]] : []);
  if (current.includes("ready")) return { text: "Ready to run.", ready: true };
  if (current.includes("signed_out")) return { text: "Sign-in required.", action: `Sign in to ${name}`, next: "provider" };
  if (current.includes("missing")) return { text: `${name} is not installed.`, action: `Install ${name}`, next: "provider" };
  if (current.includes("unknown")) return { text: `Could not verify ${name}.`, action: "Check the computer", next: "check" };
  const latest = connected.flatMap(c => c.engines ? [c.engines.checkedAt] : []).sort().at(-1);
  return { text: latest ? `Last checked ${new Date(latest).toLocaleString()}. Readiness may have changed.`
    : "Engines not checked. Update the daemon on this computer.", action: "Check the computer", next: "check" };
}
