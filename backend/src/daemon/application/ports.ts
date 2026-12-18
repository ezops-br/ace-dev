import type { Engine, EngineReport, EngineStatus } from "../../identity/domain/engine.js";
import type { AceState, Answer, Entry, Shown, Terminal } from "../domain/run.js";
import type { PlanningClaim, PlanningOutcome, PlanningResult } from "../domain/planning.js";

/**
 * An outside MCP server of the run's agent. `authorization` is the value of its Authorization
 * header, or null when it needs none: a secret, like the run token.
 */
export type McpServer = { name: string; url: string; authorization: string | null };

/**
 * A run taken from ACE. The token is made for this run only and must stay out of every log.
 * `engine`: the engine the run was queued with, null for one this daemon does not know.
 * `repos`: the repositories of the card's project, as owner/name. `mcpServers`: the servers the
 * agent has beside ACE's own.
 */
export type TakenRun = {
  reviewImage?: string;
  id: number;
  cardId: number;
  readonly engine: Engine | null;
  token: string;
  repos: string[];
  mcpServers: McpServer[];
};

/**
 * ACE, as a daemon sees it. Every call throws ComputerRemoved (domain/run.ts) when ACE no longer
 * knows the token, and AceUnreachable when ACE can not be reached.
 */
export interface Ace {
  /** Fails every run this human's daemon left running. Returns how many. */
  failRunning(): Promise<number>;
  /** Takes one queued run of an engine `report` says is ready. Null when none waits. */
  take(report: EngineReport): Promise<TakenRun | null>;
  /** The state of a run, and what its owner answered the wait reported last. Null: no answer. */
  read(runId: number): Promise<{ state: AceState; answer: Answer | null }>;
  /** Tells ACE what the terminal of a run asks a human. Null: it goes on. Does nothing when the run is over. */
  wait(runId: number, shown: Shown | null): Promise<void>;
  /** Fails a running run. Does nothing when the run is already over. */
  fail(runId: number, message: string): Promise<void>;
}

/** Only the computer that holds the opaque claim can renew it or deliver a result. */
export interface PlanningQueue {
  takePlanning(available: boolean): Promise<PlanningClaim | null>;
  renewPlanning(claim: PlanningClaim): Promise<"accepted" | "lost">;
  finishPlanning(claim: PlanningClaim, outcome: PlanningOutcome): Promise<"accepted" | "lost" | "invalid">;
}

export interface PlanningHarness {
  available(signal?: AbortSignal): Promise<boolean>;
  answer(claim: PlanningClaim, signal: AbortSignal): Promise<PlanningResult>;
}

/** The engines of this computer, checked without asking an engine to do any work (domain/engine.ts). */
export interface EngineChecks {
  check(engine: Engine): Promise<EngineStatus>;
}

/** Where agents run: terminals the dev can watch and take over. */
export interface Terminals {
  /** The engines `start` can run. */
  readonly engines: readonly Engine[];
  /** False when the program that gives the terminals is not installed. */
  installed(): Promise<boolean>;
  /**
   * Starts the agent in `folder`, with the MCP config file and its first message. Returns the
   * terminal's address: no other terminal ever gets it.
   */
  start(input: { engine: Engine; name: string; label: string; folder: string; mcpConfig: string; message: string }): Promise<string>;
  look(address: string): Promise<Terminal>;
  /** The text on the screen now. */
  screen(address: string): Promise<string>;
  /** Presses these keys in the terminal, in order. */
  press(address: string, keys: string[]): Promise<void>;
  /** Stops the program of the terminal. Does nothing when it is over or not there. */
  stop(address: string): Promise<void>;
  /** The terminal at this address, or null when it is not there. */
  entry(address: string): Promise<Entry | null>;
  /** Removes the finished terminal at this address. Does nothing when it is not there; throws when it can not. */
  remove(address: string): Promise<void>;
}

/** The folders runs work in, on this computer. */
export interface Checkouts {
  /** Removes the run folders that daemons no longer alive left behind. Called once, when the daemon starts. */
  removeLeftovers(): Promise<void>;
  /**
   * Makes the folder of a run, with each repository checked out on `branch` the way the run's
   * engine needs (domain/checkout.ts), and returns its path. Throws a message that names the
   * repository when git can not get it.
   */
  make(runId: number, engine: Engine, repos: string[], branch: string, reviewImage?: string): Promise<string>;
  /** Removes the folder of a run, also when `make` stopped half way. */
  remove(runId: number, repos: string[]): Promise<void>;
}

/** The MCP config file of a run. It holds the run token and the tokens of the agent's servers. */
export interface McpConfigs {
  /**
   * Writes the file, with ACE's server and these servers, and returns its path: for Claude Code in
   * a new private folder, for Codex as a profile in its private base.
   */
  write(engine: Engine, token: string, servers: McpServer[]): Promise<string>;
  /** Removes what `write` made: Claude Code's folder, or the Codex profile file alone. */
  remove(path: string): Promise<void>;
  /** Removes the Codex profiles that daemons no longer alive left behind. Called once, when the daemon starts. */
  removeLeftovers(): Promise<void>;
}

export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}
