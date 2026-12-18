import type { Engine, EngineReport } from "../../identity/domain/engine.js";
import type { ProjectResult, ResultFacts, ResultScope } from "../domain/result.js";
import type { Label, Review, ReviewInput } from "../domain/board.js";
import type { Approval, StoryRef, TaskPair, TaskSummary } from "../domain/story.js";
import type { CardEdit, Member, Status, StoredCard } from "../domain/card.js";
import type { Author, Comment, MentionLink } from "../domain/comment.js";
import type { KnowledgeEntry, KnowledgeKind, KnowledgeName, KnowledgeRun } from "../domain/knowledge.js";
import type { PrRead, PrState } from "../domain/pr.js";
import type { Project, ProjectDetails, ProjectLink, ProjectLinkLookup } from "../domain/project.js";
import type {
  ChatTurn,
  Conversation,
  ConversationSummary,
  GuestPlan,
  GuestPlanLink,
  NewTurn,
  Plan,
  PlanDraft,
  PlanningOwner,
  PlanRef,
  PlanSummary,
  PlanTask,
  PublicPlan,
} from "../domain/planning.js";
import type { AgentChoice, ComputerChoice, Dispatch, StoredRequest, WorkState } from "../domain/planning-agent.js";
import type { Run, RunStart, Settlement, Step, Wait } from "../domain/run.js";
import type { MergeReads } from "../../github/domain/workflow.js";
import type { ReviewReads } from "../../github/domain/review.js";
import type { Schedule, ScheduleInput } from "../domain/schedule.js";

// The stores find rows by id in any workspace. The use cases apply the workspace wall.

export interface ProjectStore {
  insert(project: { workspaceId: number; name: string; description: string }): Promise<Project>;
  find(id: number): Promise<Project | null>;
  /** The projects of one workspace, ordered by id. */
  list(workspaceId: number): Promise<Project[]>;
  resolveLink(workspaceId: number, reference: ProjectLinkLookup): Promise<ProjectLink | null>;
  setDetails(projectId: number, details: ProjectDetails): Promise<Project | null>;
  /** Replaces the description of a project. */
  setDescription(projectId: number, description: string): Promise<void>;
  /** Replaces the repositories of a project with these, in one step. */
  setRepos(projectId: number, repos: string[]): Promise<void>;
}

export interface KnowledgeStore {
  list(projectId: number, kind?: KnowledgeKind): Promise<KnowledgeName[]>;
  read(projectId: number, entry: KnowledgeName): Promise<KnowledgeEntry | null>;
  insert(projectId: number, entry: KnowledgeEntry): Promise<KnowledgeEntry>;
  update(projectId: number, oldName: string, entry: KnowledgeEntry): Promise<KnowledgeEntry | null>;
  findRun(runId: number): Promise<KnowledgeRun | null>;
}

/** Workspace membership bounds every read. Private rooms and all writes also require the creator. */
export interface PlanningReader {
  agents(): Promise<AgentChoice[]>;
  requireProject(id: number): Promise<void>;
  conversations(): Promise<ConversationSummary[]>;
  conversationImage(conversationId: number, turnId: number): Promise<string>;
  conversation(id: number): Promise<Conversation>;
  plans(projectId?: number): Promise<PlanSummary[]>;
  plan(projectId: number, id: number): Promise<Plan>;
  viewPlan(projectId: number, id: number): Promise<Plan | PublicPlan>;
}

export type TurnParent = { conversationId: number } | { planId: number };

export interface PlanningTransaction extends PlanningReader {
  requireComputer(id: number): Promise<void>;
  /** A null capability updates presence only and leaves queued work untouched. */
  heartbeat(id: number, available: boolean | null): Promise<void>;
  agent(id: number): Promise<Pick<AgentChoice, "id" | "name"> | null>;
  device(id: number): Promise<(ComputerChoice & { revoked: boolean }) | null>;
  latestRequest(turnId: number): Promise<StoredRequest | null>;
  requestByKey(turnId: number, key: string): Promise<StoredRequest | null>;
  createRequest(turnId: number, dispatch: Dispatch, agentName: string, device: ComputerChoice): Promise<void>;
  nextRequest(computerId: number, images: boolean): Promise<StoredRequest | null>;
  request(id: number, lock?: boolean): Promise<StoredRequest | null>;
  claim(id: number, computerId: number): Promise<string>;
  renew(id: number): Promise<void>;
  finish(id: number, state: Extract<WorkState, "completed" | "failed">, reason: string | null, hash?: string): Promise<void>;
  humanTurn(parent: TurnParent, id: number): Promise<{ text: string; submission: TurnOptions }>;
  lockConversation(id: number): Promise<void>;
  lockPlan(projectId: number, id: number): Promise<void>;
  guestLink(planId: number): Promise<GuestPlanLink | null>;
  saveGuestLink(planId: number, snapshot: GuestPlan, hours: number): Promise<GuestPlanLink>;
  revokeGuestLink(planId: number, token: string): Promise<void>;
  insertConversation(projectId: number | null, requestId: string, title: string): Promise<{ id: number }>;
  insertPlan(input: {
    projectId: number;
    brief: string;
    title: string;
    origin: { requestId: string } | { conversationId: number; throughTurnId: number; snapshot: ChatTurn[] };
  }): Promise<PlanRef>;
  append(
    parent: TurnParent,
    turn: Pick<NewTurn, "clientRequestId" | "text" | "image">,
    submission: TurnOptions,
  ): Promise<{ id: number; created: boolean; text: string; submission: TurnOptions }>;
  reply(parent: TurnParent, turnId: number, agentName: string, text: string, proposal: ChatTurn["proposal"]): Promise<void>;
  share(id: number, brief: string, draft: PlanDraft): Promise<void>;
  touchConversation(id: number): Promise<void>;
  touchPlan(id: number): Promise<void>;
  replaceDraft(id: number, draft: PlanDraft): Promise<void>;
  insertTodoCard(projectId: number, task: PlanTask): Promise<number>;
  recordPublication(id: number, cardIds: number[]): Promise<void>;
}

export type TurnOptions = {
  agentId?: number | null;
  computerId?: number | null;
  kind?: "chat" | "plan" | "refine";
  revision?: number;
  taskKey?: string;
  roomContext?: { brief: string; draft: PlanDraft };
};

export interface PlanningStore {
  guestSnapshot(token: string): Promise<GuestPlan | null>;
  read(owner: PlanningOwner): PlanningReader;
  write<T>(owner: PlanningOwner, work: (transaction: PlanningTransaction) => Promise<T>): Promise<T>;
  asAgent<T>(agent: PlanningOwner, writing: boolean, work: (transaction: PlanningMcpTransaction) => Promise<T>): Promise<T>;
}

export type McpSubmission = {
  action: "intake" | "proposal";
  clientRequestId: string;
  input: object;
};
export type McpReceipt = { projectId: number; planId: number; revision: number; turnId: number };

/** An agent sees reviewed board scope. It can submit attributed material to its current owner's room. */
export interface PlanningMcpTransaction {
  requireProject(id: number): Promise<void>;
  sharedPlans(projectId: number): Promise<PlanSummary[]>;
  sharedPlan(projectId: number, planId: number): Promise<PublicPlan>;
  lockOwnerSharedPlan(projectId: number, planId: number): Promise<void>;
  receipt(submission: McpSubmission): Promise<(McpReceipt & { matches: boolean }) | null>;
  createIntake(projectId: number, title: string, brief: string): Promise<number>;
  record(submission: McpSubmission, projectId: number, planId: number, revision: number, text: string, draft?: PlanDraft): Promise<McpReceipt>;
}

/**
 * The default agent of a new card: the one this human chose for new cards in the workspace, or
 * nobody. With `managedAgent`, the workspace's ACE when the human chose none.
 */
export type DefaultFor = { humanId: number; managedAgent: boolean };

export interface CardStore {
  /** A receipt replay reads its saved Task. Check a new assignment only when inserting a new card. */
  insert(
    card: { projectId: number; title: string; description: string; status: Status; assigneeId?: number | null; defaultFor?: DefaultFor; parentId?: number; clientRequestId?: string },
    checkNewAssignment?: () => void,
  ): Promise<StoredCard>;
  find(id: number): Promise<StoredCard | null>;
  unfinishedTask(storyId: number): Promise<number | null>;
  /** The cards of one project, ordered by id. */
  list(projectId: number, status?: Status): Promise<StoredCard[]>;
  /** Applies the fields only if the expected text still matches. Null on a mismatch or missing card. */
  update(id: number, changes: CardEdit): Promise<StoredCard | null>;
  /** False when the card does not exist. */
  delete(id: number): Promise<boolean>;
  /** Adds a PR address to a card. Does nothing when the card has it already. */
  addPr(cardId: number, url: string): Promise<void>;
  /** False when the card has no PR with this id. */
  removePr(cardId: number, prId: number): Promise<boolean>;
  /**
   * Claims the PRs of the cards of a project, or of one card, that are due for a read (`isDue` and
   * `prKey` in domain/pr.ts), in one statement: every row of such a PR on any card of the workspace
   * that is not merged is marked checked now and returned. Two callers never claim the same PR. Just
   * before, every row of a PR of the scope that is known as merged (`knownMerged`) gets the word
   * `merged`, with no read.
   */
  claimDuePrs(workspaceId: number, of: { projectId: number } | { cardId: number }): Promise<{ id: number; url: string }[]>;
  /** Saves the words read. A merged PR keeps its word: it is final. A PR removed meanwhile is skipped. */
  setPrStates(states: { id: number; state: PrState | null }[]): Promise<void>;
  /** The ids of the cards of one workspace given to one of these users, ordered by id. */
  assignedTo(assigneeIds: number[], workspaceId: number): Promise<number[]>;
}

/** Who belongs to a workspace. Another package owns the members; wiring gives the answer. */
export interface Members {
  list(workspaceId: number): Promise<Member[]>;
}

export interface CommentStore {
  insert(comment: Omit<Comment, "id" | "createdAt">): Promise<Comment>;
  find(cardId: number, commentId: number): Promise<Comment | null>;
  /** Only links addressed to this member, in this workspace. */
  mentions(workspaceId: number, userId: number): Promise<MentionLink[]>;
  /** The comments of one card, oldest first. */
  list(cardId: number): Promise<Comment[]>;
}

/**
 * The card of a fix ticket and the comment on the card it came from, written in one step: either
 * both are saved or neither is (step 30). The comment is built from the id the new card gets, so
 * the card is inserted first and the words are built while the transaction is open.
 */
export interface FixTicketStore {
  insert(ticket: {
    projectId: number;
    title: string;
    description: string;
    status: Status;
    sourceCardId: number;
    author: Author;
    comment: (newCardId: number) => string;
  }): Promise<StoredCard>;
}

export interface CloudRuns {
  check(agent: Member, workspaceId: number, managedBy?: number): Promise<{ problem: string | null; plan: unknown }>;
  launch(run: Run, agent: Member, workspaceId: number, projectId: number, plan: unknown): Promise<void>;
}

export interface RunStore {
  managedAgentFor(workspaceId: number, humanId: number): Promise<number | null>;
  /** The active runs of the given cards. At most one per card. */
  active(cardIds: number[]): Promise<Run[]>;
  /**
   * Gives the card's active run to `decide` and applies the answer, all in one step. A new run is
   * queued with the start `queueAs`. Returns the run that ended (removed, completed or stopped) and the
   * run that was queued. Does nothing when the card no longer has this status and assignee: a
   * newer change settles it instead. Nothing is changed when `decide` throws.
   */
  settle(
    card: { id: number; status: Status; assigneeId: number | null; managedBy?: number },
    queueAs: RunStart | null,
    decide: (active: Run | null) => Settlement,
  ): Promise<{ ended: Run | null; queued: Run | null; refusal?: string }>;
  find(id: number): Promise<Run | null>;
  /**
   * Takes the oldest queued run of these agents on a card of the workspace, in one atomic
   * statement: two callers never get the same run. Only a run with the start `of.start`, with
   * the id `of.id` when that is not null, and of one of `engines` when that is not null. The run is
   * claimed by the computer of the caller (`computerName`), so only that computer fails it when it
   * starts again. Null when none waits.
   */
  take(
    agentIds: number[],
    workspaceId: number,
    of: RunFilter,
    engines: readonly Engine[] | null,
    computerName: string | null,
    images?: boolean,
  ): Promise<(Run & { reviewImage?: string }) | null>;
  /**
   * The running runs of these agents on cards of the workspace, with the same filter, oldest
   * first. With a `computerName`, only the runs that computer took.
   */
  running(agentIds: number[], workspaceId: number, of: RunFilter, computerName: string | null): Promise<Run[]>;
  /** Moves one run through a step, in one statement. Null when the run is not in the step's `from`. */
  move(id: number, step: Step): Promise<Run | null>;
  /**
   * Sets the wait of a running run, or clears it with null, in one statement. With `from`, only
   * when the run still has exactly that wait. Null when nothing was changed.
   */
  setWait(id: number, wait: Wait | null, from?: Wait): Promise<Run | null>;
}

/** The runs one daemon may serve (`servedRuns` in domain/run.ts). */
export type RunFilter = { start: RunStart; id: number | null };

/** The engine checks of computers, kept to show their humans. Another package owns the computers; wiring gives the answer. */
export interface EngineReports {
  /** Keeps what a computer's daemon reported with its take. Null: an older daemon, which sends none. */
  save(computerId: number, report: EngineReport | null): Promise<void>;
}

/** The agents a human owns in one workspace. Another package owns the users; wiring gives the answer. */
export interface OwnedAgents {
  list(ownerId: number, workspaceId: number): Promise<Member[]>;
}

/** The token of a run. Another package owns the tokens; wiring gives the answer. */
export interface RunTokens {
  /** Makes the token the agent uses during this run. Returns it, the only time it exists in clear text. */
  create(runId: number, agentId: number, workspaceId: number): Promise<string>;
  /** Deletes the tokens of these runs, the sandbox's too. A run with no token is skipped. */
  revoke(runIds: number[]): Promise<void>;
}

/** An outside MCP server of an agent, as its run needs it. `authorization` is in clear text, or null when it needs no token. */
export type RunMcpServer = { name: string; url: string; authorization: string | null };

/** The MCP servers of an agent, for its runs. Another package keeps them; wiring gives the answer. */
export interface McpServers {
  read(agentId: number): Promise<RunMcpServer[]>;
}

/**
 * Where the code of a workspace lives, as kanban reads it: GitHub today, served by the github
 * package through main.ts. Its words are kanban's, so another host can serve it. Null: the server
 * has no GitHub App.
 */
export interface CodeHost {
  deploymentReport?(workspaceId:number, repo:string): Promise<{accessible:false} | {accessible:true;deployment:{
    id:number;environment:string;ref:string;sha:string;status:string;createdAt:string;statusAt?:string;logUrl?:string;
  } | null}>;
  pullReport?(workspaceId: number, repo: string, number: number): Promise<{ title: string; status: string; facts: Record<string,string> } | null>;
  mergeRuns(workspaceId: number, urls: string[]): Promise<MergeReads>;
  /** The review and conflicts of the open PRs among these addresses, with a key for each one it could read. */
  prReviews(workspaceId: number, urls: string[]): Promise<ReviewReads>;
  /**
   * What the host says now of each of these PR addresses, with one key for each address given.
   * It reads only through what the workspace connected (`unknown` otherwise).
   */
  prStates(workspaceId: number, urls: string[]): Promise<Record<string, PrRead>>;
}

export interface ResultStore {
  list(scope: ResultScope): Promise<ProjectResult[]>;
  read(scope: ResultScope, id: number): Promise<ProjectResult>;
  save(scope: ResultScope, data: ResultFacts, repo?: string): Promise<ProjectResult>;
  discuss(scope: ResultScope, id: number, userId: number): Promise<{ id: number }>;
  card(scope: ResultScope, id: number, title: string, description: string): Promise<{ id: number }>;
}

/** A due time is claimed before it acts. A crash can lose that time, but cannot give it to two servers. */
export interface ScheduleStore {
  list(projectId: number): Promise<Schedule[]>;
  insert(projectId: number, input: ScheduleInput, next: Date): Promise<Schedule>;
  change(workspaceId: number, id: number, decide: (row: Schedule) => Promise<(ScheduleInput & Pick<Schedule, "enabled" | "nextAt">) | "delete" | null>): Promise<Schedule | null>;
  removeAgents(workspaceId: number, agentIds: number[]): Promise<void>;
  pauseAgent(workspaceId: number, agentId: number, reason: string): Promise<Schedule[]>;
  due(now: Date): Promise<Schedule[]>;
  /** A timer commits its claim before card creation. Manual fire preserves the timer. */
  fire(workspaceId: number, id: number, timer: { due: Date; next: (current: Schedule) => Date } | null,
    decide: (schedule: Schedule, cards: CardStore, settle: RunStore["settle"]) => Promise<FireDecision>
  ): Promise<{ decision: FireDecision; schedule: Schedule | null } | null>;
}

export type FireDecision =
  | { state: "removed" }
  | { state: "paused" | "skipped"; problem: string }
  | { state: "created"; cardId: number; userId: number; runId?: number; problem: string | null };

export interface BoardStore {
  labels(projectId: number): Promise<Label[]>;
  createLabel(projectId: number, name: string): Promise<Label>;
  setLabels(projectId: number, cardId: number, ids: number[]): Promise<void>;
  reorder(projectId: number, column: "backlog" | "todo", order: (ids: number[]) => number[]): Promise<void>;
  reviewImage(cardId: number, occurrence: number): Promise<string>;
  reviews(cardId: number): Promise<Review[]>;
  review(cardId: number, input: ReviewInput, actor: { id: number; name: string },
    decide: (card: StoredCard, prior?: Review) => "done" | "in_progress" | null,
    settle: (card: StoredCard, save: RunStore["settle"]) => Promise<void>): Promise<Review>;
}

/** Row locks and the approval receipt share one transaction with the ordinary local run queue. */
export interface StoryTransaction {
  lockDispatchOwner(storyId: number, pair: TaskPair): Promise<boolean>;
  card(id: number, parentId?: number): Promise<StoryRef>;
  member(id: number): Promise<Member | null>;
  promote(id: number, projectId: number, skill: KnowledgeEntry): Promise<void>;
  approval(taskId: number): Promise<Approval | null>;
  approve(storyId: number, approval: Omit<Approval, "runId">): Promise<void>;
  runningHere(storyId: number, agentId: number, runId: number | null): Promise<boolean>;
  queue(taskId: number, agentId: number): Promise<number>;
}
export interface StoryStore {
  write<T>(workspaceId: number, work: (tx: StoryTransaction) => Promise<T>): Promise<T>;
  tasks(workspaceId: number, storyId: number): Promise<TaskSummary[]>;
}
