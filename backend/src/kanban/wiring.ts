import { resultRoutes } from "./entrypoints/result-routes.js";
import { projectResults } from "./application/results.js";
import { postgresResultStore } from "./adapters/postgres-result-store.js";
import { board } from "./application/board.js";
import { boardRoutes } from "./entrypoints/board-routes.js";
import { postgresBoardStore } from "./adapters/postgres-board-store.js";
import { AsyncResource } from "node:async_hooks";
import { Pool } from "pg";
import type { Caller } from "../identity/domain/caller.js";
import type { Log } from "../log/domain/line.js";
import type { Route } from "../identity/entrypoints/http.js";
import type { Tool } from "../mcp/domain/tool.js";
import { storyRoutes, storyTools } from "./entrypoints/story-actions.js";
import { stories } from "./application/stories.js";
import { postgresStoryStore } from "./adapters/postgres-story-store.js";
import { postgresCardStore } from "./adapters/postgres-card-store.js";
import { postgresCommentStore } from "./adapters/postgres-comment-store.js";
import { postgresProjectStore } from "./adapters/postgres-project-store.js";
import { postgresKnowledgeStore } from "./adapters/postgres-knowledge-store.js";
import { postgresPlanningStore } from "./adapters/postgres-planning-store.js";
import { postgresRunStore } from "./adapters/postgres-run-store.js";
import { postgresScheduleStore } from "./adapters/postgres-schedule-store.js";
import { postgresFixTicketStore } from "./adapters/postgres-fix-ticket-store.js";
import { schedules } from "./application/schedules.js";
import { scheduleRoutes } from "./entrypoints/schedule-routes.js";
import { cards } from "./application/cards.js";
import { daemon } from "./application/daemon.js";
import type { CloudRuns, EngineReports, McpServers, Members, OwnedAgents, RunTokens } from "./application/ports.js";
import type { CodeHost } from "./application/ports.js";
import { comments } from "./application/comments.js";
import { fixTicket } from "./application/fix-ticket.js";
import { projects } from "./application/projects.js";
import { knowledge } from "./application/knowledge.js";
import { planning } from "./application/planning.js";
import { planningMcp } from "./application/planning-mcp.js";
import { planningAssistance } from "./application/planning-assistance.js";
import { prChecks } from "./application/prs.js";
import { runs } from "./application/runs.js";
import { daemonRoutes } from "./entrypoints/daemon-routes.js";
import { fixComment } from "./entrypoints/fix-ticket.js";
import { fixTicketRoutes } from "./entrypoints/fix-ticket-routes.js";
import { kanbanInstructions } from "./entrypoints/instructions.js";
import { knowledgeRoutes, knowledgeTools } from "./entrypoints/knowledge.js";
import { STORY_COORDINATOR_SKILL } from "./entrypoints/story-coordinator-skill.js";
import { kanbanRoutes } from "./entrypoints/routes.js";
import { planningDaemonRoutes, planningRoutes, readGuestPlan } from "./entrypoints/planning-routes.js";
import { planningTools } from "./entrypoints/planning-tools.js";
import { kanbanTools, loggedTool } from "./entrypoints/tools.js";

const SCHEDULE_INTERVAL_MS = 30_000;

/** The folder of the numbered SQL files that make the tables of this package. */
export const kanbanMigrations = new URL("./adapters/migrations/", import.meta.url);

export function kanbanOnPostgres(
  databaseUrl: string,
  members: Members,
  agents: OwnedAgents,
  runTokens: RunTokens,
  mcpServers: McpServers,
  engineReports: EngineReports,
  settings: {
    webUrl: string;
    /** This edition has the ACE agent of each workspace: a new card of a human with no chosen agent gets it. */
    managedAgent: boolean;
    subscriptionPlanning: boolean;
  },
  cloudRuns: CloudRuns | null,
  codeHost: CodeHost | null,
  log: Log,
): {
  tools: Tool<Caller>[];
  instructions: string;
  routes: Route[];
  daemonRoutes: Route[];
  guestPlan: ReturnType<typeof readGuestPlan>;
  /** Gives to nobody every card of the caller's workspace that is given to one of these users. */
  unassign(caller: Caller, userIds: number[]): Promise<void>;
  /** Settles again the runs of every card of the caller's workspace that is given to one of these agents. */
  resettle(caller: Caller, agentIds: number[]): Promise<void>;
} {
  const pool = new Pool({ connectionString: databaseUrl });
  // A database that goes away must not stop the process. The handler is bound to the start, where
  // no request runs: a connection opened during a request keeps that request's context, and the
  // request's id must not go on this line.
  pool.on("error", AsyncResource.bind((error: Error) => log.error("The database connection failed", error)));
  const projectStore = postgresProjectStore(pool);
  const cardCases = cards(postgresCardStore(pool), projectStore, members, settings.managedAgent);
  const storyCases = stories(postgresStoryStore(pool), cardCases, STORY_COORDINATOR_SKILL);
  const runStore = postgresRunStore(pool);
  const commentStore = postgresCommentStore(pool);
  const runCases = runs(runStore, cardCases, runTokens, cloudRuns, log);
  // Locked schedule commands can wait for other commands while their card/start checks use the main pool.
  const schedulePool = new Pool({ connectionString: databaseUrl });
  schedulePool.on("error", AsyncResource.bind((error: Error) => log.error("The schedule connection failed", error)));
  const scheduleCases = schedules(
    postgresScheduleStore(schedulePool), projectStore, members, runCases.settleChange, () => new Date(), log, settings.managedAgent,
  );
  const resultStore = postgresResultStore(pool);
  const tick = async () => {
    await scheduleCases.fireDue().catch((error) => log.error("Schedule timer failed", error));
    setTimeout(tick, SCHEDULE_INTERVAL_MS).unref();
  };
  void tick();
  const projectCases = projects(projectStore);
  const knowledgeCases = knowledge(postgresKnowledgeStore(pool), projectStore);
  const commentCases = comments(commentStore, cardCases, members);
  const prCases = prChecks(postgresCardStore(pool), projectStore, codeHost);
  const fixCases = fixTicket(cardCases, prCases, postgresFixTicketStore(pool), fixComment);
  const planningStore = postgresPlanningStore(pool);
  const planningCases = planning(planningStore);
  const assistance = planningAssistance(planningStore);
  return {
    guestPlan: readGuestPlan(planningCases),
    tools: [
      ...storyTools(storyCases).map(tool => loggedTool(tool, log)),
      ...kanbanTools(runCases, projectCases, commentCases, log),
      ...knowledgeTools(knowledgeCases).map((tool) => loggedTool(tool, log)),
      ...planningTools(planningMcp(planningStore), settings.webUrl).map((tool) => loggedTool(tool, log)),
    ],
    instructions: kanbanInstructions,
    routes: [
      ...resultRoutes(projectResults(resultStore, projectStore, codeHost)),
      ...storyRoutes(storyCases),
      ...kanbanRoutes(runCases, projectCases, commentCases, prCases),
      ...boardRoutes(board(postgresBoardStore(pool), projectStore, cardCases, members, runCases.settleChange)),
      ...knowledgeRoutes(knowledgeCases),
      ...fixTicketRoutes(fixCases),
      ...planningRoutes(planningCases, assistance),
      ...scheduleRoutes(scheduleCases),
    ],
    daemonRoutes: [
      ...daemonRoutes(daemon(runStore, cardCases, commentStore, agents, runTokens, mcpServers, projectStore, engineReports, log)),
      ...planningDaemonRoutes(assistance, settings.subscriptionPlanning),
    ],
    unassign: async (caller, userIds) => {
      await scheduleCases.membersLeft(caller.workspaceId, userIds);
      await runCases.unassign(caller.workspaceId, caller, userIds);
    },
    resettle: async (caller, agentIds) => {
      await scheduleCases.startChanged(caller.workspaceId, agentIds);
      await runCases.resettle(caller.workspaceId, caller, agentIds);
    },
  };
}
