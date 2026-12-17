import { type Engine, type EngineReport, readyEngines } from "../../identity/domain/engine.js";
import type { Log } from "../../log/domain/line.js";
import type { Member } from "../domain/card.js";
import { NotFound } from "../domain/errors.js";
import {
  type FailureOutcome,
  type Run,
  STEPS,
  type Server,
  agentOf,
  asked,
  checkCanFail,
  checkCanWait,
  failureComment,
  notRunning,
  runIds,
  runNotFound,
  servedRuns,
  serves,
} from "../domain/run.js";
import type { Cards } from "./cards.js";
import type { CommentStore, EngineReports, McpServers, OwnedAgents, ProjectStore, RunMcpServer, RunStore, RunTokens } from "./ports.js";

export type Daemon = ReturnType<typeof daemon>;

/**
 * A run taken by a daemon, with what it needs to start the agent. The token is shown only here.
 * `engine` is the one the run was queued with. `repos` are the repositories of the card's project,
 * "owner/name" in lower case, sorted. `mcpServers` are the outside MCP servers of the agent: their
 * tokens leave ACE only here.
 */
export type TakenRun = {
  reviewImage?: string;
  id: number;
  cardId: number;
  engine: Engine;
  agent: { id: number; name: string };
  token: string;
  repos: string[];
  mcpServers: RunMcpServer[];
};

/**
 * What a daemon may do. Every use case sees only the runs of the agents the caller owns, on cards
 * of the caller's workspace, and only the runs this daemon serves (`serves` in domain/run.ts): a
 * dev's computer never a cloud run, a cloud sandbox only its one run. Each change of a run writes
 * a line to `log`; the request gives the computer's id.
 */
export function daemon(
  store: RunStore,
  cards: Pick<Cards, "read">,
  comments: CommentStore,
  agents: OwnedAgents,
  tokens: RunTokens,
  mcpServers: McpServers,
  projects: Pick<ProjectStore, "find">,
  engineReports: EngineReports,
  log: Log,
) {
  async function servedAgents(workspaceId: number, server: Server): Promise<Member[]> {
    if (server.runId !== null) {
      const run = await store.find(server.runId);
      if (run?.managedBy !== undefined) {
        if (run.managedBy !== server.userId || !serves(server, run)) return [];
        const card = await cards.read(workspaceId, run.cardId);
        return card.assignee?.managed && card.assignee.id === run.agentId ? [card.assignee] : [];
      }
    }
    return agents.list(server.userId, workspaceId);
  }

  /** The run and its agent. "Not found" for an unknown id, another human's agent, another workspace and a run this daemon does not serve alike. */
  async function own(workspaceId: number, server: Server, id: number): Promise<{ run: Run; agent: Member }> {
    const owned = await servedAgents(workspaceId, server);
    const run = await store.find(id);
    const agent = run && agentOf(run, owned);
    if (!run || !agent || !serves(server, run)) throw runNotFound(id);
    await cards.read(workspaceId, run.cardId).catch((error) => {
      throw error instanceof NotFound ? runNotFound(id) : error;
    });
    return { run, agent };
  }

  async function failed(workspaceId: number, run: Run, agent: Member, outcome: FailureOutcome): Promise<Run> {
    const moved = await store.move(run.id, STEPS.fail);
    if (!moved) throw notRunning(run);
    await tokens.revoke([run.id]);
    log.info("Run failed", { workspaceId, ...runIds(run), outcome });
    const { id, name, kind } = agent;
    await comments.insert({ cardId: run.cardId, author: { id, name, kind }, body: failureComment(outcome), isRunFailure: true });
    return moved;
  }

  return {
    /**
     * Takes the oldest queued run of the caller's agents that the caller can start now, and makes
     * its token. Null when none waits. A computer sends the report of its engines with each take:
     * it is kept to show, and only a run of an engine it says is ready is taken (domain/engine.ts).
     * With no report it is an older daemon, which starts Claude Code only. A cloud sandbox serves
     * its one run: its report is not kept and does not choose.
     */
    async take(workspaceId: number, server: Server, images = false, report: EngineReport | null = null): Promise<TakenRun | null> {
      let engines: Engine[] | null = null;
      if (server.runId === null) {
        if (server.computerId !== null) await engineReports.save(server.computerId, report);
        engines = readyEngines(report);
        if (engines.length === 0) return null;
      }
      const owned = await servedAgents(workspaceId, server);
      const run = await store.take(
        owned.map((agent) => agent.id),
        workspaceId,
        servedRuns(server),
        engines,
        server.computerName, images,
      );
      if (!run) return null;
      // The card can be deleted right after the take, and its run with it.
      const card = await cards.read(workspaceId, run.cardId).catch((error) => {
        if (error instanceof NotFound) return null;
        throw error;
      });
      if (!card) return null;
      const repos = (await projects.find(card.projectId))?.repos ?? [];
      const servers = await mcpServers.read(run.agentId);
      const token = await tokens.create(run.id, run.agentId, workspaceId);
      // The run can end between the take and the new token. Then nobody else deletes the token.
      if ((await store.find(run.id))?.state !== STEPS.take.to) {
        await tokens.revoke([run.id]);
        return null;
      }
      const agent = agentOf(run, owned)!;
      log.info("Run taken", { workspaceId, projectId: card.projectId, ...runIds(run) });
      return { id: run.id, cardId: run.cardId, engine: run.engine, agent: { id: agent.id, name: agent.name }, token, repos, mcpServers: servers, ...(run.reviewImage && { reviewImage: run.reviewImage }) };
    },

    async read(workspaceId: number, server: Server, id: number): Promise<Run> {
      return (await own(workspaceId, server, id)).run;
    },

    /** Fails a running run and records a safe outcome in the agent's name. */
    async fail(workspaceId: number, server: Server, id: number): Promise<Run> {
      const { run, agent } = await own(workspaceId, server, id);
      checkCanFail(run);
      return failed(workspaceId, run, agent, "agent");
    },

    /**
     * The agent's terminal waits for a human, with this text and these choices. Null: it goes on
     * again. Each report replaces the one before, with its answer.
     */
    async wait(
      workspaceId: number,
      server: Server,
      id: number,
      shown: { text: string; choices: string[] } | null,
    ): Promise<Run> {
      const { run } = await own(workspaceId, server, id);
      checkCanWait(run);
      const saved = await store.setWait(id, shown && asked(shown.text, shown.choices));
      if (!saved) throw notRunning(run);
      // Never what the terminal shows: it is the screen of the owner's computer.
      log.info(shown ? "Run waits for a human" : "Run goes on", { workspaceId, ...runIds(run) });
      return saved;
    },

    /**
     * Fails every running run the caller's computer left behind. A daemon calls it when it starts:
     * another computer of the same human, serving other runs, is not touched.
     */
    async failRunning(workspaceId: number, server: Server): Promise<Run[]> {
      const owned = await servedAgents(workspaceId, server);
      const running = await store.running(
        owned.map((agent) => agent.id),
        workspaceId,
        servedRuns(server),
        server.computerName,
      );
      const done: Run[] = [];
      for (const run of running) done.push(await failed(workspaceId, run, agentOf(run, owned)!, "restarted"));
      return done;
    },
  };
}
