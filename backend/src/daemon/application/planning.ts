import { PlanningError, type PlanningClaim, type PlanningOutcome } from "../domain/planning.js";
import { AceUnreachable } from "../domain/run.js";
import type { Clock, PlanningHarness, PlanningQueue } from "./ports.js";

const LEASE_MS = 90_000;
const RENEW_MS = 25_000;
const RETRY_MS = 3_000;

/** One text-only request at a time. Card dispatch continues while the local harness answers. */
export function planningWorker(queue: PlanningQueue, harness: PlanningHarness, clock: Clock, log: (line: string) => void) {
  const shutdown = new AbortController();
  let active: Promise<void> | null = null;
  let servingCard = false;
  let pollFailed = false;

  async function delay(ms: number, signal: AbortSignal) {
    try { await clock.sleep(ms, signal); } catch (error) { if (!signal.aborted) throw error; }
  }

  async function serve(claim: PlanningClaim, takenAt: number) {
    const lost = new AbortController();
    const done = new AbortController();
    const signal = AbortSignal.any([shutdown.signal, lost.signal, done.signal]);
    let expires = takenAt + LEASE_MS;

    // Count the lease from when we sent the call. A lost renewal acknowledgement does not buy time.
    async function renew(): Promise<boolean> {
      while (!signal.aborted && clock.now() < expires) {
        const sent = clock.now();
        try {
          if (await queue.renewPlanning(claim) === "lost" || clock.now() >= expires) break;
          expires = sent + LEASE_MS;
          return true;
        } catch (error) {
          if (!(error instanceof AceUnreachable)) break;
          await delay(Math.max(0, Math.min(RETRY_MS, expires - clock.now())), signal);
        }
      }
      if (!signal.aborted) lost.abort();
      return false;
    }

    async function keepLease() {
      while (!signal.aborted) {
        await delay(RENEW_MS, signal);
        if (signal.aborted || !await renew()) return;
      }
    }

    async function deliver(initial: PlanningOutcome) {
      let outcome = initial;
      while (!lost.signal.aborted && clock.now() < expires) {
        try {
          const reply = await queue.finishPlanning(claim, outcome);
          if (reply === "invalid" && !("reason" in outcome)) {
            outcome = { reason: "invalid_output" };
            continue;
          }
          if (reply === "accepted") {
            log(`Planning request ${claim.id}: ${"reason" in outcome ? outcome.reason : "completed"}.`);
          }
          return;
        } catch (error) {
          if (!(error instanceof AceUnreachable) || signal.aborted) return;
          // An acknowledgement may be lost after commit. Replay only this exact outcome.
          await delay(RETRY_MS, signal);
          if (signal.aborted) return;
        }
      }
    }

    // Reconfirm before spending on a delayed or redelivered claim. A completed claim cannot renew.
    if (shutdown.signal.aborted || !await renew()) {
      if (shutdown.signal.aborted && !lost.signal.aborted) await deliver({ reason: "interrupted" });
      return;
    }
    const renewing = keepLease();
    try {
      let outcome: PlanningOutcome;
      try {
        outcome = await harness.answer(claim, signal);
      } catch (error) {
        outcome = { reason: error instanceof PlanningError ? error.reason : "agent_failed" };
      }
      await deliver(shutdown.signal.aborted ? { reason: "interrupted" } : outcome);
    } finally {
      done.abort();
      await renewing;
    }
  }

  function tick(available: boolean) {
    if (active || shutdown.signal.aborted) return;
    active = (async () => {
      if (!await harness.available(shutdown.signal) || shutdown.signal.aborted) return;
      // A card can arrive while the harness checks its local account.
      const mayTake = available && !servingCard;
      const sent = clock.now();
      const claim = await queue.takePlanning(mayTake);
      pollFailed = false;
      if (claim && mayTake) await serve(claim, sent);
      else if (mayTake && servingCard && !shutdown.signal.aborted) await queue.takePlanning(false);
    })().catch(() => {
      // A planning endpoint or local harness cannot take the card daemon down. No private input in logs.
      if (!pollFailed) log("The computer could not poll ACE for planning requests.");
      pollFailed = true;
    }).finally(() => { active = null; });
  }

  return {
    idle: () => tick(true),
    async duringCard(work: () => Promise<void>) {
      servingCard = true;
      const done = new AbortController();
      const signal = AbortSignal.any([shutdown.signal, done.signal]);
      const heartbeat = (async () => {
        while (!signal.aborted) {
          tick(false);
          await delay(RENEW_MS, signal);
        }
      })();
      try { await work(); } finally { servingCard = false; done.abort(); await heartbeat; }
    },
    async stop() {
      shutdown.abort();
      await active;
    },
  };
}
