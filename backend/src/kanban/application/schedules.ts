import type { Actor } from "../domain/permission.js";
import { NotFound } from "../domain/errors.js";
import { projectNotFound, inWorkspace } from "../domain/project.js";
import {
  changeSchedule, requireStandingOrder, checkManager, checkReader, checkSchedule, nextTime, refusedCard, scheduledTitle, shownSchedule, skipProblem, standingOrder,
  type ScheduleChange, type Schedule, type ScheduleInput,
} from "../domain/schedule.js";
import type { Log } from "../../log/domain/line.js";
import { cards } from "./cards.js";
import type { Members, ProjectStore, ScheduleStore } from "./ports.js";
import type { SettleChange } from "./runs.js";

export type Schedules = ReturnType<typeof schedules>;

export function schedules(
  store: ScheduleStore,
  projects: ProjectStore,
  members: Members,
  settleChange: SettleChange,
  now: () => Date,
  log: Log,
  managedAgent = false,
) {
  async function checkProject(workspaceId: number, projectId: number) {
    const project = await projects.find(projectId);
    if (!project || !inWorkspace(project, workspaceId)) throw projectNotFound(projectId);
  }
  const ids = (s: Schedule) => ({ scheduleId: s.id, projectId: s.projectId, workspaceId: s.workspaceId, agentId: s.agentId });

  async function fire(workspace: number, id: number, at: Date, source: { actor: Actor } | { due: Date }) {
    const timer = "due" in source ? { due: source.due, next: (row: Schedule) => nextTime(row, now()) } : null;
    let afterCommit: (() => Promise<void>) | undefined;
    const fired = await store.fire(workspace, id, timer, async (current, cardStore, settle) => {
      const all = await members.list(workspace);
      if ("actor" in source) checkManager(source.actor, all.find(m => m.id === current.agentId));
      const order = "actor" in source ? requireStandingOrder(current.agentId, all) : standingOrder(current.agentId, all);
      if (order.state !== "ready") return order;
      const problem = skipProblem(current, timer?.due ?? at);
      if (problem) return { state: "skipped", problem };

      const cardCases = cards(cardStore, projects, members, managedAgent);
      const created = await cardCases.create(workspace, order.actor, {
        projectId: current.projectId, title: scheduledTitle(current, at), description: current.brief,
      });
      const edit = { assigneeId: current.agentId, status: "in_progress" } as const;
      const card = await cardCases.update(workspace, order.actor, created.id, edit);
      const { runId, refusal, afterSave } = await settleChange(workspace, card, order.actor, edit, settle);
      afterCommit = afterSave;
      return {
        state: "created", cardId: card.id, userId: order.actor.userId, runId,
        problem: refusal === null ? null : refusedCard(card.id, refusal),
      };
    });
    if (!fired?.schedule) return null;
    const { decision: result, schedule } = fired;
    if (result.state === "created") {
      await afterCommit!();
      log.info("Schedule fired", { ...ids(schedule), userId: result.userId, cardId: result.cardId, runId: result.runId, reason: result.problem });
    } else if (result.state === "paused" || result.state === "skipped") {
      log.info(result.state === "paused" ? "Schedule paused" : "Schedule skipped", { ...ids(schedule), reason: result.problem });
    }
    return { outcome: result.state, schedule: shownSchedule(schedule) };
  }
  return {
    async list(workspaceId: number, actor: Actor, projectId: number) {
      await checkProject(workspaceId, projectId);
      checkReader(actor);
      return (await store.list(projectId)).map(shownSchedule);
    },
    async create(workspaceId: number, actor: Actor, projectId: number, input: ScheduleInput) {
      await checkProject(workspaceId, projectId);
      const all = await members.list(workspaceId);
      checkManager(actor, all.find(m => m.id === input.agentId));
      requireStandingOrder(input.agentId, all);
      const checked = checkSchedule(input);
      return store.insert(projectId, checked, nextTime(checked, now()));
    },
    async change(workspaceId: number, actor: Actor, id: number, change: ScheduleChange) {
      const row = await store.change(workspaceId, id, async current =>
        changeSchedule(current, change, actor, await members.list(workspaceId), now()));
      if (!row) throw new NotFound(`Schedule ${id} not found.`);
      return shownSchedule(row);
    },
    async fireNow(workspaceId: number, actor: Actor, id: number) {
      const result = await fire(workspaceId, id, now(), { actor });
      if (!result) throw new NotFound(`Schedule ${id} not found.`);
      return result;
    },
    async remove(workspaceId: number, actor: Actor, id: number) {
      const row = await store.change(workspaceId, id, async current => {
        checkManager(actor, (await members.list(workspaceId)).find(m => m.id === current.agentId));
        return "delete";
      });
      if (!row) throw new NotFound(`Schedule ${id} not found.`);
    },
    async membersLeft(workspaceId: number, userIds: number[]) {
      await store.removeAgents(workspaceId, userIds);
    },
    async startChanged(workspaceId: number, agentIds: number[]) {
      const all = await members.list(workspaceId);
      for (const id of agentIds) {
        const order = standingOrder(id, all);
        if (order.state !== "paused") continue;
        for (const schedule of await store.pauseAgent(workspaceId, id, order.problem)) {
          log.info("Schedule paused", { ...ids(schedule), reason: order.problem });
        }
      }
    },
    async fireDue() {
      const at = now();
      for (const schedule of await store.due(at)) {
        try {
          await fire(schedule.workspaceId, schedule.id, at, { due: schedule.nextAt! });
        } catch (error) {
          log.error("Schedule fire failed", error, ids(schedule));
        }
      }
    },
  };
}
