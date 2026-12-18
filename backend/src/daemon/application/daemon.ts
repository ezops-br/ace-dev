import { ENGINES, type Engine, type EngineReport, type EngineStatuses } from "../../identity/domain/engine.js";
import { branchOf } from "../domain/checkout.js";
import { RECHECK_SECONDS, mayStart, notReady, reportAt } from "../domain/engine.js";
import {
  ATTACH_WAIT,
  AceUnreachable,
  ComputerRemoved,
  ERROR_WAIT,
  authorizationSecret,
  decide,
  entryStep,
  hide,
  inputOn,
  keysFor,
  removesTerminal,
  type RunEnd,
  shownOf,
  terminalLabel,
  terminalName,
} from "../domain/run.js";
import type { Ace, Checkouts, Clock, EngineChecks, McpConfigs, TakenRun, Terminals } from "./ports.js";
import type { planningWorker } from "./planning.js";

export type Daemon = ReturnType<typeof daemon>;

/** What `reach` gives when the daemon was stopped before ACE answered. */
const GAVE_UP = Symbol("gave up");

export type Options = {
  /** The time between two questions to ACE, and between two looks at a run. */
  pollMs: number;
  /** The first message to the agent of a card, whose folder holds these repositories. */
  firstMessage(cardId: number, repos: string[], hasReviewImage?: boolean): string;
  /**
   * The tokens this daemon knows. They are hidden, with the token of the run and the tokens of its
   * MCP servers, in every text sent to ACE.
   */
  secrets: string[];
  /** Shell command for watching a terminal with the installed copy of Herdr. */
  attachCommand?: string;
  log(line: string): void;
};

/**
 * The daemon: takes one run at a time from ACE, makes its folder, starts the agent for it in a
 * terminal, and watches it until the run is over. The rule that ends a run is in domain/run.ts.
 * Before a take it checks its engines (`checks`), at most every RECHECK_SECONDS, and sends the
 * result: ACE gives it only a run of a ready engine.
 */
export function daemon(
  ace: Ace,
  terminals: Terminals,
  checkouts: Checkouts,
  configs: McpConfigs,
  checks: EngineChecks,
  clock: Clock,
  options: Options,
  planning?: ReturnType<typeof planningWorker>,
) {
  const { log } = options;
  const attach = options.attachCommand ?? "hc attach";
  let stopping = false;
  let wake = () => {};
  const stopped = new Promise<void>((resolve) => (wake = resolve));
  /** Waits one poll, or less when the daemon is stopped. */
  const pause = () => Promise.race([clock.sleep(options.pollMs), stopped]);
  const gaveUp = stopped.then((): typeof GAVE_UP => GAVE_UP);
  /** True from a call ACE did not answer to the next call it answers. */
  let down = false;
  /** The last check of the engines, and when it was made. */
  let checked: { statuses: EngineStatuses; at: number } | null = null;

  /**
   * The engine report for the next take. The check is made again when it is RECHECK_SECONDS old,
   * only while no run is served. An engine the terminals can not start is `unknown`: no run of it
   * comes to this computer.
   */
  async function engineReport(): Promise<EngineReport> {
    if (checked === null || clock.now() - checked.at >= RECHECK_SECONDS * 1000) {
      const at = clock.now();
      const statuses = {} as EngineStatuses;
      for (const engine of ENGINES) statuses[engine] = terminals.engines.includes(engine) ? await checks.check(engine) : "unknown";
      if (JSON.stringify(statuses) !== JSON.stringify(checked?.statuses)) {
        log(`Engines on this computer: ${ENGINES.map((engine) => `${engine} ${statuses[engine]}`).join(", ")}.`);
      }
      checked = { statuses, at };
    }
    return reportAt(checked.statuses, checked.at, clock.now());
  }

  /** A taken run whose engine this computer can not start: ACE is told, and no terminal starts. */
  async function refuse(run: TakenRun): Promise<void> {
    const why = notReady(run.engine);
    log(`Run ${run.id}: ${why} It was failed without starting a terminal.`);
    if ((await reach(() => ace.fail(run.id, why))) === GAVE_UP) {
      log(`ACE was not told. Run ${run.id} stays running in ACE until the daemon starts again.`);
    }
  }

  /**
   * One call to ACE. While ACE can not be reached, the call is made again at the poll pace: the log
   * says so once, and once more when ACE answers again. GAVE_UP when the daemon is stopped while
   * ACE does not answer: a call to an ACE known to be down is not waited for, so Ctrl+C ends the
   * daemon at once. A call to an ACE that answered last time is waited for, at most its timeout.
   */
  async function reach<T>(call: () => Promise<T>): Promise<T | typeof GAVE_UP> {
    while (!(stopping && down)) {
      try {
        const answer = await (down ? Promise.race([call(), gaveUp]) : call());
        if (answer === GAVE_UP) return GAVE_UP;
        if (down) log("ACE answers again.");
        down = false;
        return answer;
      } catch (error) {
        if (!(error instanceof AceUnreachable)) throw error;
        if (!down) log(`ACE can not be reached (${error.message}). Asking again every ${options.pollMs / 1000} s.`);
        down = true;
      }
      await pause();
    }
    return GAVE_UP;
  }

  /** Looks at the run until it is over. Returns how ACE ended it, or null when the daemon needs to report a failure. */
  async function watch(runId: number, address: string, secrets: string[], engine: Engine): Promise<RunEnd | null> {
    let quietSince = clock.now();
    let doubt: string | null = null;
    // The wait ACE holds for this run, as JSON. Null when it holds none.
    let reported: string | null = null;
    // The answer to that wait was typed. The next look tells ACE what the terminal shows then.
    let typed = false;
    for (;;) {
      if (stopping) return null;
      // ACE first, the terminal second: a card moved between the two is seen on the next look.
      // While ACE does not answer, the run goes on and the terminal waits for the next look.
      const read = await reach(() => ace.read(runId));
      if (read === GAVE_UP) return null;
      const { state, answer } = read;
      const terminal = await terminals.look(address);
      if (stopping) return null;
      const secondsSinceQuiet = (clock.now() - quietSince) / 1000;
      const decision = decide({ ace: state, terminal, secondsSinceQuiet }, doubt);
      if (decision.kind === "over") {
        log(`Run ${runId} is over in ACE: ${decision.why}.`);
        return decision.why;
      }
      if (decision.kind === "fail") return null;
      doubt = decision.kind === "doubt" ? decision.reason : null;
      if (decision.kind === "wait" && decision.human) {
        // An error is shown with a fixed text and gets no key (ERROR_WAIT): its screen is not read.
        const screen = decision.error ? null : await terminals.screen(address);
        const shown = screen === null ? ERROR_WAIT : shownOf(terminal, screen, secrets, engine);
        const now = JSON.stringify(shown);
        if (now !== reported || typed) {
          // A new report drops the answer ACE holds: it was for the text before, or it is used.
          if ((await reach(() => ace.wait(runId, shown))) === GAVE_UP) return null;
          reported = now;
          typed = false;
          const attachRun = `${attach} ${terminalName(runId)}`;
          // A wait the card can not answer guides to the terminal in the log too, as on the card.
          const why = decision.error ? "the agent reported an error" : shown === ATTACH_WAIT ? "the agent waits on a screen that can not be answered from the card" : null;
          log(why === null
            ? `Run ${runId}: the agent waits for you. Answer on the card in ACE, or with: ${attachRun}`
            : `Run ${runId}: ${why}. Continue in its terminal with: ${attachRun}, or unassign the agent on the card.`);
        } else if (answer !== null) {
          // `answer` is for the wait ACE holds, and the terminal still shows that one. The menu is read
          // as it was shown, with the secrets hidden, so the choice counts the same lines. An answer
          // to an error, or to a screen that takes nothing (ATTACH_WAIT), is not typed: the next look
          // reports the wait again, which drops it.
          const keys = screen === null ? null : keysFor(answer, inputOn(terminal, hide(screen, secrets), engine));
          if (keys === null) log(`Run ${runId}: the answer from ACE can not be typed into the terminal.`);
          else await terminals.press(address, keys);
          typed = true;
          quietSince = clock.now();
        }
      } else if (reported !== null) {
        if ((await reach(() => ace.wait(runId, null))) === GAVE_UP) return null;
        reported = null;
        typed = false;
      }
      await pause();
    }
  }

  /**
   * Removes the finished terminal of a run that completed or was cancelled, by the address its
   * start gave. It never throws: a terminal that is no longer this run's, that still runs, or that
   * hc can not remove stays where it is, with one line in the log.
   */
  async function removeTerminal(runId: number, address: string): Promise<void> {
    try {
      const step = entryStep(await terminals.entry(address), runId);
      if (step === "remove") await terminals.remove(address);
      else if (step === "live") log(`Run ${runId}: its terminal ${address} still runs, so it was left in place.`);
      else if (step === "not_this_run") log(`Run ${runId}: the terminal ${address} is not this run's, so it was left in place.`);
    } catch {
      log(`Run ${runId}: its finished terminal ${address} could not be removed, so it was left in place.`);
    }
  }

  /** One run, from its folder and the start of the agent to the cleanup. */
  async function serve(run: TakenRun & { readonly engine: Engine }): Promise<void> {
    const name = terminalName(run.id);
    const servers = run.mcpServers.flatMap((server) => (server.authorization === null ? [] : [authorizationSecret(server.authorization)]));
    const secrets = [...options.secrets, run.token, ...servers];
    let made = false;
    let config: string | null = null;
    let failed = false;
    // The address of the run's terminal, and how ACE ended the run. Null until known.
    let address: string | null = null;
    let end: RunEnd | null = null;
    try {
      if (stopping) {
        failed = true;
        return;
      }
      let folder: string;
      try {
        // The folder comes first: a repository git can not get fails the run before any terminal.
        made = true;
        folder = await checkouts.make(run.id, run.engine, run.repos, branchOf(run.cardId), run.reviewImage);
        config = await configs.write(run.engine, run.token, run.mcpServers);
        address = await terminals.start({
          engine: run.engine,
          name,
          label: terminalLabel(run.id),
          folder,
          mcpConfig: config,
          message: options.firstMessage(run.cardId, run.repos, Boolean(run.reviewImage)),
        });
      } catch {
        failed = true;
        return;
      }
      log(`Run ${run.id} started for card ${run.cardId} in ${folder}. Watch it with: ${attach} ${name}`);
      end = await watch(run.id, address, secrets, run.engine);
      failed = end === null;
    } finally {
      try {
        if (address !== null) await terminals.stop(address);
        if (failed) {
          log(`Run ${run.id} failed.`);
          // Older servers require a message. Send only a fixed sentence.
          if ((await reach(() => ace.fail(run.id, "The agent run ended without completing the work."))) === GAVE_UP) {
            log(`ACE was not told. Run ${run.id} stays running in ACE until the daemon starts again.`);
          }
        }
      } finally {
        try {
          if (config !== null) await configs.remove(config);
        } finally {
          if (made) await checkouts.remove(run.id, run.repos);
        }
      }
    }
    // Last, when every other cleanup is done: nothing waits on it, and it never throws.
    if (address !== null && end !== null && removesTerminal(end)) await removeTerminal(run.id, address);
  }

  return {
    /**
     * Works until `stop` is called. Returns at once when there is nothing to run agents in.
     * "removed": ACE no longer knows this computer. The terminal of the current run is stopped first.
     */
    async run(): Promise<"stopped" | "no_terminals" | "removed"> {
      if (!(await terminals.installed())) return "no_terminals";
      try {
        const left = await reach(() => ace.failRunning());
        if (left === GAVE_UP) return "stopped";
        log(`Failed ${left} run(s) left running by an earlier daemon.`);
        await checkouts.removeLeftovers();
        // A sweep that fails stops nothing: the next start tries again. Its error is not logged,
        // as it names files of the Codex base.
        await configs.removeLeftovers().catch(() => log("Could not remove the Codex profiles left by an earlier daemon. Going on."));
        log("Asking ACE for runs.");
        while (!stopping) {
          const report = await engineReport();
          const run = await reach(() => ace.take(report));
          if (run === null) {
            if (!stopping) planning?.idle();
            await pause();
          } else if (run !== GAVE_UP) {
            const engine = run.engine;
            if (!mayStart(engine, report)) {
              await refuse(run);
              continue;
            }
            const start = () => serve({ ...run, engine });
            if (planning) await planning.duringCard(start);
            else await start();
            if (!stopping) log("Asking ACE for runs.");
          }
        }
        return "stopped";
      } catch (error) {
        if (error instanceof ComputerRemoved) return "removed";
        throw error;
      } finally {
        await planning?.stop();
      }
    },

    /** Ends `run`: the current run is failed and its terminal stopped. */
    stop(): void {
      stopping = true;
      wake();
      void planning?.stop();
    },
  };
}
