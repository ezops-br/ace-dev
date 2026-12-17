// Every call to the ACE server. The session is a cookie the server sets, so no token is kept here.

/** The five columns, in board order. The values are the ones the API uses. */
export const STATUSES = [
  { value: "backlog", label: "Backlog", dot: "bg-muted-foreground" },
  { value: "todo", label: "To do", dot: "bg-info" },
  { value: "in_progress", label: "In progress", dot: "bg-primary" },
  { value: "review", label: "Review", dot: "bg-warning" },
  { value: "done", label: "Done", dot: "bg-success" },
] as const;

/** How often a page asks the server again, so an agent's work shows up without a reload. */
export const REFRESH_MS = 3000;

export type Status = (typeof STATUSES)[number]["value"];

/** How an agent starts: a connected computer of its owner starts it, ACE starts it in the cloud, or its owner does by hand. */
export type Start = "computer" | "cloud" | "hand";

/**
 * A user of a workspace, a human or an agent. `ownerId` is the human who owns an agent and
 * `start` is how the agent starts. A human has neither.
 */
export type Member = {
  id: number;
  name: string;
  kind: "human" | "agent";
  ownerId: number | null;
  start: Start | null;
  managed?: boolean;
};

/** A member in the list of a workspace: an agent also says the name of its owner. */
export type ListedMember = Member & { ownerName: string | null };

/** The engine an agent started by a computer runs with. A run keeps the one its agent had when it was queued. */
export type Engine = "claude" | "codex";
/** What a computer's daemon found for an engine: ready, not installed, signed out, or no clear answer. */
export type EngineStatus = "ready" | "missing" | "signed_out" | "unknown";

export type Agent = { id: number; name: string; start: Start; engine: Engine; tokens: number };
/** `managedAgentId` is null when the server has no ACE agent; `defaultAgentId` is null when no agent is chosen. */
export type DefaultAgent = { managedAgentId: number | null; defaultAgentId: number | null };

/** A token of an agent. The token itself is never in it. */
export type AgentToken = { id: number; createdAt: string };

/** An outside MCP server of an agent. `token` says only that one is saved: the token itself is never sent. */
export type McpServer = { id: number; name: string; url: string; token: boolean; createdAt: string };

export type ScheduleInput = { title: string; brief: string; agentId: number; days: number[]; at: string; timeZone: string };
export type Schedule = ScheduleInput & {
  id: number;
  enabled: boolean;
  nextAt: string | null;
  problem: string | null;
  lastCard: { id: number; status: Status } | null;
};

export type StoryTask = {
  id: number; title: string; status: Status; assignee: Member | null;
  approval: { taskId: number; agentId: number; approvedBy: number; coordinatorId: number; runId: number | null } | null;
  evidence: { commentId: number; author: string; body: string } | null;
};

export type ProjectLabel = { id: number; name: string };
export type CardDecision = { image?: string; occurrence: number; decision: "approve" | "request_changes"; reason: string };
export type ReviewReceipt = Omit<CardDecision, "image"> & { hasImage?: true; actorId: number; actorName: string; createdAt: string };
export type Card = {
  labels?: ProjectLabel[];
  reviewOccurrence?: number;
  manualRank?: number | null;
  isStory: boolean;
  parentId: number | null;
  id: number;
  projectId: number;
  title: string;
  description: string;
  status: Status;
  /** The pull requests of the card, oldest first. */
  prs: Pr[];
  /** Who the card is given to. Null when it is given to nobody. */
  assignee: Member | null;
  /**
   * The work asked of the assigned agent: queued until a daemon takes it, then running. Null when there is none.
   * `engine`: the engine of the run. `waits`: the agent's terminal asks a human something. `wait`: what it asks,
   * for the owner of the agent only.
   */
  run: { state: "queued" | "running"; agentId: number; engine: Engine; waits: boolean; wait: Wait | null } | null;
  /** Set when the card waits for a human to start its agent: the id of the agent's owner, the only one who can. */
  startBy: number | null;
  createdAt: string;
  updatedAt: string;
};

/** What a waiting agent's terminal shows, with its choices. `answered`: the answer is given and not typed yet. */
export type Wait = { text: string; choices: string[]; answered: boolean };

/** An answer to a wait: one of its choices, counted from 0, or a typed text. */
export type Answer = { choice: number } | { text: string };

/** The state of a PR as the server read it from GitHub, or null when ACE does not know it. The values are the ones the API uses. */
export type PrState = "open" | "draft" | "merged" | "closed";

/** The words the card page and the tile show for each state. */
export const PR_STATE_WORDS: Record<PrState, string> = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };

/**
 * How often a page asks the server to read the PR states from GitHub: the board every 5 minutes,
 * the card page every minute. Never in the 3-second refresh: the server reads GitHub then.
 */
export const PR_CHECK_BOARD_MS = 5 * 60_000;
export const PR_CHECK_CARD_MS = 60_000;

/**
 * Runs `check` now, then `every` ms after each answer, until the function it returns is called.
 * The wait starts after the answer, so two checks are never less than `every` apart: the server
 * reads a PR at most once a minute, and a check a moment early would find nothing to read.
 * `check` must not fail.
 */
export function repeat(check: () => Promise<void>, every: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const next = () =>
    void check().finally(() => {
      if (!stopped) timer = setTimeout(next, every);
    });
  next();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** A pull request linked to a card. */
export type Pr = { id: number; url: string; state: PrState | null };

export type Workflow = { id: number; name: string; url: string; result: "running" | "passed" | "failed" | "cancelled" | null };
export type MergeGroup = {
  id: number; url: string; state?: PrState; note?: string; temporary?: boolean; workflows?: Workflow[];
};
export type MergePanel = {
  state: "ready" | "app_off" | "no_installation" | "temporarily_unavailable" | "rate_limited";
  groups: MergeGroup[];
  retryAfterMs?: number;
};

/** The review of an open PR: GitHub's last review of each reviewer, in ACE's three words. */
export type ReviewState = "approved" | "changes_requested" | "waiting";

/** Whether the PR's base branch can take it; `checking` is GitHub still computing it. */
export type ConflictState = "none" | "conflicts" | "checking";

/** What one open PR shows under its line: its review, its conflicts, and the base branch. */
export type ReviewGroup = { id: number; url: string; review: ReviewState; conflicts: ConflictState; base: string };

/** The review and conflicts of a card's open PRs, read live when the page opens. Nothing is stored. */
export type ReviewPanel = {
  state: "ready" | "app_off" | "no_installation" | "temporarily_unavailable" | "rate_limited";
  groups: ReviewGroup[];
  retryAfterMs?: number;
};

/** The words the review line shows. */
export const REVIEW_STATE_WORDS: Record<ReviewState, string> = {
  approved: "Approved",
  changes_requested: "Changes requested",
  waiting: "Waiting for review",
};

/** The pull number when the address ends in one, like /pull/151. */
const pullNumber = (url: string) => /\/pull\/(\d+)\/?$/.exec(url)?.[1];

/** "api #151" for a GitHub pull request, "PR #151" for another address with a pull number, else "Pull request". */
export const prLabel = (url: string) => {
  const github = /^https:\/\/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)\/?$/.exec(url);
  if (github) return `${github[1]} #${github[2]}`;
  const number = pullNumber(url);
  return number ? `PR #${number}` : "Pull request";
};

/** The one tag of a board tile: "PR #151" or "PR" for one pull request, "2 PRs" for more. */
export const prTag = (prs: Pr[]) => {
  if (prs.length > 1) return `${prs.length} PRs`;
  const number = prs[0] && pullNumber(prs[0].url);
  return number ? `PR #${number}` : "PR";
};

/**
 * The second tag of a tile, after `prTag`: the state of its PRs, or null when no state is known.
 * Some merged and not all: "1 of 2 merged", where a PR with no word counts in the second number.
 * Else the one word they share, or the first of Open, Draft, Closed that one of them has.
 */
export const prStateTag = (prs: Pr[]): string | null => {
  const known = prs.flatMap((pr) => (pr.state ? [pr.state] : []));
  if (known.length === 0) return null;
  const merged = known.filter((state) => state === "merged").length;
  if (merged > 0 && merged < prs.length) return `${merged} of ${prs.length} merged`;
  if (known.every((state) => state === known[0])) return PR_STATE_WORDS[known[0]!];
  return PR_STATE_WORDS[(["open", "draft", "closed"] as const).find((state) => known.includes(state))!];
};

/** The author is who wrote it. An agent is marked, so its text is not read as a person's. */
export type Comment = {
  id: number;
  cardId: number;
  author: { id: number; name: string; kind: "human" | "agent" };
  body: string;
  createdAt: string;
  mention?: { id: number; name: string };
  isRunFailure?: true;
};

export type CardText = Pick<Card, "title" | "description">;
export type MentionLink = { cardId: number; commentId: number; authorName: string };

/** `repos`: the GitHub repositories of the project, "owner/name" in lower case. */
/** The longest description of a project. The server refuses a longer one. */
export const MAX_PROJECT_DESCRIPTION = 500;

export type Project = { id: number; workspaceId: number; name: string; key: string; description: string; repos: string[] };
export type ProjectLinkReference = { projectId: number } | { cardId: number } | { key: string; cardRef?: string };
export type KnowledgeName = { kind: "doc" | "skill"; name: string };
export type KnowledgeEntry = KnowledgeName & { markdown: string };
export type PlanningComputer = { id: number; name: string; connected: boolean };
export type PlanningAgent = { id: number; name: string; connected: boolean; computers: PlanningComputer[] };
/** An explicit agent selection. With several available computers, its target stays empty until chosen. */
export type PlanningTarget = {
  id: number; name: string; computerId: number | null; computerName: string | null; connected: boolean;
  computerChoice: "automatic" | "required" | "explicit";
};
export type WorkState = "offline" | "queued" | "running" | "completed" | "failed";
export type TurnWork = {
  agentId: number; agentName: string; computerId: number | null; computerName: string | null;
  state: WorkState; reason: string | null;
};
export type TurnIntent = { kind: "chat" | "plan" | "refine"; revision: number | null; taskKey: string | null };
export type ChatTurn = {
  hasImage?: true;
  id: number;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  agentName: string | null;
  origin?: "mcp";
  /** What a personal agent did through MCP: created the plan, or proposed scope for a shared one. */
  mcpAction?: "intake" | "proposal";
  agentId?: number;
  work: TurnWork | null;
  proposal: PlanProposal | null;
  intent: TurnIntent | null;
};
export type NewTurn = { image?: string; clientRequestId: string; text: string; agentId: number | null; computerId: number | null };
export type RetryTurn = { clientRequestId: string; agentId: number; computerId: number };
export type NewPlanTurn = NewTurn & { kind: "chat" | "plan" | "refine"; revision?: number; taskKey?: string };
export type PlanRef = { id: number; projectId: number };
export type ConversationSummary = {
  id: number;
  title: string;
  projectId: number | null;
  updatedAt: string;
  plan: PlanRef | null;
};
export type Conversation = ConversationSummary & { turns: ChatTurn[]; result?: {id:number; context:string} };

export type PlanPhase = { id: string; label: string };
export type PlanTask = {
  key: string;
  title: string;
  description: string;
  phaseId?: string | null;
  dependsOn?: string[];
};
export type PlanDraft = {
  title: string;
  overview: string;
  assumptions: string[];
  tasks: PlanTask[];
  phases?: PlanPhase[];
};
/** Scope writes can start from a full creator view or a stored proposal. Only these fields are shareable. */
function scopeFields({ title, overview, assumptions, tasks, phases }: PlanDraft): PlanDraft {
  return {
    title,
    overview,
    assumptions,
    phases: phases?.map(({ id, label }) => ({ id, label })),
    tasks: tasks.map(({ key, title, description, phaseId, dependsOn }) => ({
      key, title, description, phaseId, dependsOn,
    })),
  };
}
export type PlanProposal = { revision: number; taskKey: string | null; draft: PlanDraft };
export type GuestPlan = PlanDraft & { brief: string; revision: number };
export type GuestPlanLink = { token: string; revision: number; expiresAt: string };
export type PlanSummary = PlanRef & {
  title: string;
  revision: number;
  status: "draft" | "published";
  updatedAt: string;
  access: "creator" | "reader";
  visibility: "private" | "project";
};
export type Plan = PlanSummary & PlanDraft & {
  brief: string;
  /** Ordered like the tasks in the published revision. */
  cardIds: number[];
} & (
  | { access: "creator"; sourceConversationId: number | null; sourceTurns: ChatTurn[]; turns: ChatTurn[] }
  | { access: "reader" }
);

/**
 * What a visitor with no session needs: is public sign up open, how long a password link works,
 * and how long the server waits before it sends a human a new link.
 */
export type SignIn = {
  signUp: boolean;
  passwordLinkMinutes: number;
  passwordLinkWaitSeconds: number;
  /** Null when Google is off. Else what Google's script needs to draw its button. */
  google: { clientId: string; nonce: string } | null;
  github: boolean;
  /** The local edition: the password link is in the server's log, not in an email. */
  localEdition: boolean;
};

export type Me = {
  writableStarts: Start[];
  user: { id: number; name: string; email: string; hasPassword: boolean };
  workspaces: { id: number; name: string; slug: string; role: "owner" | "member" }[];
};

/** A human member of a workspace. */
export type Person = { id: number; name: string; email: string; role: "owner" | "member" };

/** A computer of the signed in human: a daemon connects with its token. The token is never in it. */
export type Computer = {
  id: number;
  name: string;
  createdAt: string;
  /** Null when its daemon never asked the server. */
  lastSeenAt: string | null;
  /** The server saw its daemon a moment ago. */
  connected: boolean;
  /**
   * The last engine check its daemon sent. `current`: the daemon is connected and the check is fresh.
   * Null when its daemon sent none: never seen, or a daemon too old to check.
   */
  engines: { claude: EngineStatus; codex: EngineStatus; checkedAt: string; current: boolean } | null;
};

/** The GitHub account the signed in human linked, for all their workspaces. */
export type GitHubMe = { login: string };

/**
 * GitHub as the web sees it. `available` is false when the server has no GitHub App: then the
 * rest is empty. `installations`: the GitHub accounts connected to this workspace. `me`: null
 * when the signed in human has not linked a GitHub account.
 */
export type GitHub = {
  available: boolean;
  installUrl: string | null;
  installations: { id: number; account: string; connectedAt: string }[];
  me: GitHubMe | null;
};

/** What the server says after GitHub sent the human back. `connect` lists the accounts to pick from. */
export type GitHubSignIn =
  | { purpose: "link"; me: GitHubMe }
  | { purpose: "connect"; me: GitHubMe; choices: { id: number; account: string; here: boolean }[]; pick: string };

/**
 * A refusal from the server. The message is the server's own text. `code` names some refusals,
 * like `link_used`.
 */
export class ApiError extends Error {
  // Plain fields, not constructor parameter fields: Node runs the tests by only removing types.
  readonly status: number;
  readonly code?: string;
  readonly current?: CardText;
  constructor(status: number, message: string, code?: string, current?: CardText) {
    super(message);
    this.status = status;
    this.code = code;
    this.current = current;
  }
}

async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    signal,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => undefined);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `The server answered ${res.status}.`, data?.code, data?.current);
  return data;
}

/** Other tabs share the cookie. This marker contains no account data or credential. */
export const SESSION_CHANGE = "ace.session.change";
export function sessionVersion(): string | null {
  try {
    return localStorage.getItem(SESSION_CHANGE);
  } catch {
    return null;
  }
}

function sessionChanged() {
  try {
    localStorage.setItem(SESSION_CHANGE, crypto.getRandomValues(new Uint32Array(4)).join("-"));
  } catch {
    // When storage is unavailable the signed-in routes still check the user returned by /me.
  }
}

export type ProjectResult = {
  id:number; projectId:number; kind:"pull_request"|"deployment"|"aws_cost"; source:string; title:string;
  status:string; facts:Record<string,string>; url:string|null; observedAt:string; cardId:number|null; cardDeleted:boolean;
};
const resultsPath = (w:number,p:number) => `/workspaces/${w}/projects/${p}/results`;
export const api = {
  readDeploymentResult:(w:number,p:number,repo:string)=>call<{result:ProjectResult|null}>("POST",resultsPath(w,p)+"/deployment",{repo}),
  results:(w:number,p:number)=>call<ProjectResult[]>("GET",resultsPath(w,p)),
  result:(w:number,p:number,id:number)=>call<ProjectResult>("GET",resultsPath(w,p)+"/"+id),
  readPullResult:(w:number,p:number,url:string)=>call<ProjectResult>("POST",resultsPath(w,p)+"/pull-request",{url}),
  discussResult:(w:number,p:number,id:number)=>call<{id:number}>("POST",resultsPath(w,p)+"/"+id+"/discussion"),
  createResultCard:(w:number,p:number,id:number,input:{title:string;description:string})=>
    call<{id:number}>("POST",resultsPath(w,p)+"/"+id+"/card",input),
  signIn: () => call<SignIn>("GET", "/sign-in"),
  /** `credential` is the ID token of Google's window. Signed in, or a refusal with the server's sentence. */
  googleSignIn: (credential: string) => call<void>("POST", "/sign-in/google", { credential }).then(sessionChanged),
  /** The address of GitHub's sign-in page. The web goes there in the same tab. */
  githubSignIn: () => call<{ url: string }>("POST", "/sign-in/github"),
  /** GitHub sent the human back with a state that starts with `sign-in.`. Signed in, or a refusal. */
  githubSignInCallback: (code: string, state: string) =>
    call<void>("POST", "/sign-in/github/callback", { code, state }).then(sessionChanged),
  /** The same answer for every email: the server never says whether the email has an account. */
  signUp: (name: string, email: string) => call<void>("POST", "/sign-up", { name, email }),
  /** Asks for the email with the link that chooses a password. The same answer for every email. */
  passwordLink: (email: string) => call<void>("POST", "/password-link", { email }),
  /** Uses the secret of the link: the password is set and the human is signed in. */
  choosePassword: (secret: string, password: string) =>
    call<void>("POST", "/password-link/use", { secret, password }).then(sessionChanged),
  login: (email: string, password: string) => call<void>("POST", "/login", { email, password }).then(sessionChanged),
  logout: () => call<void>("POST", "/logout").then(sessionChanged),
  me: () => call<Me>("GET", "/me"),
  /** The other sessions of the signed in human end. */
  changePassword: (current: string, next: string) => call<void>("POST", "/password", { current, next }),

  members: (w: number) => call<ListedMember[]>("GET", `/workspaces/${w}/members`),

  /** The agents of the signed in human only. */
  agents: (w: number) => call<Agent[]>("GET", `/workspaces/${w}/agents`),
  defaultAgent: (w: number, signal?: AbortSignal) =>
    call<DefaultAgent>("GET", `/workspaces/${w}/default-agent`, undefined, signal),
  setDefaultAgent: (w: number, agentId: number) =>
    call<DefaultAgent>("PUT", `/workspaces/${w}/default-agent`, { agentId }),
  createAgent: (w: number, input: { name: string; start: Start; engine?: Engine }) =>
    call<Agent>("POST", `/workspaces/${w}/agents`, input),
  setAgentStart: (w: number, id: number, start: Start) =>
    call<void>("PATCH", `/workspaces/${w}/agents/${id}`, { start }),
  setAgentEngine: (w: number, id: number, engine: Engine) =>
    call<void>("PATCH", `/workspaces/${w}/agents/${id}`, { engine }),
  removeAgent: (w: number, id: number) => call<void>("DELETE", `/workspaces/${w}/agents/${id}`),
  agentTokens: (w: number, id: number) => call<AgentToken[]>("GET", `/workspaces/${w}/agents/${id}/tokens`),
  /** The answer holds the token, this once, and the address of the MCP tools. */
  addAgentToken: (w: number, id: number) =>
    call<AgentToken & { token: string; mcpUrl: string }>("POST", `/workspaces/${w}/agents/${id}/tokens`),
  removeAgentToken: (w: number, id: number, tokenId: number) =>
    call<void>("DELETE", `/workspaces/${w}/agents/${id}/tokens/${tokenId}`),
  mcpServers: (w: number, id: number) => call<McpServer[]>("GET", `/workspaces/${w}/agents/${id}/mcp-servers`),
  /** The token goes in and never comes back. */
  addMcpServer: (w: number, id: number, server: { name: string; url: string; token: string }) =>
    call<McpServer>("POST", `/workspaces/${w}/agents/${id}/mcp-servers`, server),
  removeMcpServer: (w: number, id: number, serverId: number) =>
    call<void>("DELETE", `/workspaces/${w}/agents/${id}/mcp-servers/${serverId}`),

  people: (w: number) => call<Person[]>("GET", `/workspaces/${w}/people`),
  /** `created` is false when the email already had a user: their name and password were not changed. */
  addPerson: (w: number, input: { name: string; email: string; password: string }) =>
    call<{ person: Person; created: boolean }>("POST", `/workspaces/${w}/people`, input),
  removePerson: (w: number, id: number) => call<void>("DELETE", `/workspaces/${w}/people/${id}`),

  computers: (w: number) => call<Computer[]>("GET", `/workspaces/${w}/computers`),
  /** The answer holds the token, this once, and the address the daemon must use. */
  addComputer: (w: number, name: string) =>
    call<{ computer: Computer; token: string; aceUrl: string }>("POST", `/workspaces/${w}/computers`, { name }),
  removeComputer: (w: number, id: number) => call<void>("DELETE", `/workspaces/${w}/computers/${id}`),

  projects: (w: number) => call<Project[]>("GET", `/workspaces/${w}/projects`),
  resolveProjectLink: (w: number, reference: ProjectLinkReference) =>
    call<{ projectId: number; key: string; cardId?: number }>("GET", `/workspaces/${w}/project-link?${new URLSearchParams(
      Object.entries(reference).map(([key, value]) => [key, String(value)]),
    )}`),
  createProject: (w: number, name: string, description: string) =>
    call<Project>("POST", `/workspaces/${w}/projects`, { name, description }),
  updateProject: (w: number, p: number, details: Partial<Pick<Project, "name" | "key" | "description">>) =>
    call<Project>("PATCH", `/workspaces/${w}/projects/${p}`, details),
  /** Saves the whole list: a repository left out is removed. Only an owner may. */
  setRepos: (w: number, p: number, repos: string[]) =>
    call<Project>("PUT", `/workspaces/${w}/projects/${p}/repos`, { repos }),

  projectKnowledge: (w: number, p: number) =>
    call<KnowledgeName[]>("GET", `/workspaces/${w}/projects/${p}/knowledge`),
  readProjectKnowledge: (w: number, p: number, entry: KnowledgeName) =>
    call<KnowledgeEntry>("GET", `/workspaces/${w}/projects/${p}/knowledge/${entry.kind}/${encodeURIComponent(entry.name)}`),
  createProjectKnowledge: (w: number, p: number, entry: KnowledgeEntry) =>
    call<KnowledgeEntry>("POST", `/workspaces/${w}/projects/${p}/knowledge`, entry),
  editProjectKnowledge: (w: number, p: number, entry: KnowledgeName, fields: Omit<KnowledgeEntry, "kind">) =>
    call<KnowledgeEntry>("PATCH", `/workspaces/${w}/projects/${p}/knowledge/${entry.kind}/${encodeURIComponent(entry.name)}`, fields),

  planningAgents: (w: number) => call<PlanningAgent[]>("GET", `/workspaces/${w}/planning/agents`),
  conversations: (w: number) => call<ConversationSummary[]>("GET", `/workspaces/${w}/conversations`),
  createConversation: (w: number, input: NewTurn & { projectId: number | null }) =>
    call<Conversation>("POST", `/workspaces/${w}/conversations`, input),
  conversation: (w: number, id: number) => call<Conversation>("GET", `/workspaces/${w}/conversations/${id}`),
  conversationImage: (w: number, id: number, turn: number) => call<string>("GET", `/workspaces/${w}/conversations/${id}/turns/${turn}/image`),
  addConversationTurn: (w: number, id: number, input: NewTurn) =>
    call<Conversation>("POST", `/workspaces/${w}/conversations/${id}/turns`, input),
  retryConversationTurn: (w: number, id: number, turnId: number, input: RetryTurn) =>
    call<Conversation>("POST", `/workspaces/${w}/conversations/${id}/turns/${turnId}/retry`, input),
  handoffConversation: (w: number, id: number, projectId: number, brief: string) =>
    call<Plan>("POST", `/workspaces/${w}/conversations/${id}/plan`, { projectId, brief }),

  plans: (w: number, p?: number) =>
    call<PlanSummary[]>("GET", p === undefined ? `/workspaces/${w}/plans` : `/workspaces/${w}/projects/${p}/plans`),
  createPlan: (w: number, p: number, input: NewTurn & { shareScope: true }) =>
    call<Plan>("POST", `/workspaces/${w}/projects/${p}/plans`, input),
  plan: (w: number, p: number, id: number) =>
    call<Plan>("GET", `/workspaces/${w}/projects/${p}/plans/${id}`),
  savePlan: (w: number, p: number, id: number, revision: number, draft: PlanDraft) =>
    call<Plan>("PATCH", `/workspaces/${w}/projects/${p}/plans/${id}`, { ...scopeFields(draft), revision }),
  sharePlan: (w: number, p: number, id: number, revision: number, brief: string, draft: PlanDraft) =>
    call<Plan>("POST", `/workspaces/${w}/projects/${p}/plans/${id}/share`, { ...scopeFields(draft), revision, brief }),
  planGuestLink: (w: number, p: number, id: number) =>
    call<GuestPlanLink | null>("GET", `/workspaces/${w}/projects/${p}/plans/${id}/guest-link`),
  createPlanGuestLink: (w: number, p: number, id: number, revision: number) =>
    call<GuestPlanLink>("POST", `/workspaces/${w}/projects/${p}/plans/${id}/guest-link`, { revision }),
  revokePlanGuestLink: (w: number, p: number, id: number, token: string) =>
    call<void>("DELETE", `/workspaces/${w}/projects/${p}/plans/${id}/guest-link`, { token }),
  async guestPlan(token: string, signal: AbortSignal): Promise<GuestPlan> {
    if (!/^[a-f0-9-]{36}$/i.test(token)) throw new ApiError(404, "Guest link unavailable.");
    const response = await fetch("/api/guest/plan", {
      headers: { authorization: `Bearer ${token}` }, credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", signal,
    });
    if (!response.ok) throw new ApiError(response.status, "Guest link unavailable.");
    return response.json();
  },
  addPlanTurn: (w: number, p: number, id: number, input: NewPlanTurn) =>
    call<Plan>("POST", `/workspaces/${w}/projects/${p}/plans/${id}/turns`, input),
  retryPlanTurn: (w: number, p: number, id: number, turnId: number, input: RetryTurn) =>
    call<Plan>("POST", `/workspaces/${w}/projects/${p}/plans/${id}/turns/${turnId}/retry`, input),
  publishPlan: (w: number, p: number, id: number, revision: number) =>
    call<Plan>("POST", `/workspaces/${w}/projects/${p}/plans/${id}/publish`, { revision }),

  schedules: (w: number, p: number) => call<Schedule[]>("GET", `/workspaces/${w}/projects/${p}/schedules`),
  createSchedule: (w: number, p: number, input: ScheduleInput) =>
    call<Schedule>("POST", `/workspaces/${w}/projects/${p}/schedules`, input),
  changeSchedule: (w: number, id: number, input: ScheduleInput | { enabled: boolean }) =>
    call<Schedule>("PATCH", `/workspaces/${w}/schedules/${id}`, input),
  fireSchedule: (w: number, id: number) =>
    call<{ schedule: Schedule; outcome: "created" | "skipped" }>("POST", `/workspaces/${w}/schedules/${id}/fire`, {}),
  deleteSchedule: (w: number, id: number) => call<void>("DELETE", `/workspaces/${w}/schedules/${id}`),

  cards: (w: number, p: number) => call<Card[]>("GET", `/workspaces/${w}/projects/${p}/cards`),
  projectLabels: (w: number, p: number) => call<ProjectLabel[]>("GET", `/workspaces/${w}/projects/${p}/labels`),
  createLabel: (w: number, p: number, name: string) =>
    call<ProjectLabel>("POST", `/workspaces/${w}/projects/${p}/labels`, { name }),
  setLabels: (w: number, id: number, labelIds: number[]) =>
    call<void>("PUT", `/workspaces/${w}/cards/${id}/labels`, { labelIds }),
  orderCard: (w: number, p: number, column: "todo" | "backlog", cardId: number, anchorId: number, side: "before" | "after") =>
    call<void>("PUT", `/workspaces/${w}/projects/${p}/columns/${column}/order`, { cardId, anchorId, side }),
  reviewImage: (w: number, id: number, occurrence: number) => call<string>("GET", `/workspaces/${w}/cards/${id}/reviews/${occurrence}/image`),
  reviewHistory: (w: number, id: number) => call<ReviewReceipt[]>("GET", `/workspaces/${w}/cards/${id}/reviews`),
  decideReview: (w: number, id: number, input: CardDecision) => call<ReviewReceipt>("POST", `/workspaces/${w}/cards/${id}/reviews`, input),
  promoteStory: (w: number, id: number) => call<{ storyId: number }>("POST", `/workspaces/${w}/cards/${id}/story`, {}),
  storyTasks: (w: number, id: number) => call<StoryTask[]>("GET", `/workspaces/${w}/cards/${id}/tasks`),
  approveTasks: (w: number, id: number, coordinatorId: number, pairs: { taskId: number; agentId: number }[]) =>
    call<StoryTask[]>("POST", `/workspaces/${w}/cards/${id}/approvals`, { coordinatorId, pairs }),
  createCard: (w: number, p: number, input: { title: string; description: string; status?: Status; assigneeId?: number | null; parentId?: number; clientRequestId?: string }) =>
    call<Card>("POST", `/workspaces/${w}/projects/${p}/cards`, input),
  /** The card of a failed workflow run: a normal todo card, unassigned, and a comment on this card. */
  fixCard: (w: number, id: number, input: { workflowId: number; title: string; description: string }) =>
    call<Card>("POST", `/workspaces/${w}/cards/${id}/fix`, input),
  card: (w: number, id: number) => call<Card>("GET", `/workspaces/${w}/cards/${id}`),
  updateCard: (
    w: number,
    id: number,
    edit: {
      title?: string;
      description?: string;
      expected?: Partial<CardText>;
      status?: Status;
      assigneeId?: number | null;
    },
  ) => call<Card>("PATCH", `/workspaces/${w}/cards/${id}`, edit),
  /** The same address twice is kept once. */
  addPr: (w: number, id: number, url: string) => call<Card>("POST", `/workspaces/${w}/cards/${id}/prs`, { url }),
  removePr: (w: number, id: number, prId: number) =>
    call<Card>("DELETE", `/workspaces/${w}/cards/${id}/prs/${prId}`),
  /** The server reads from GitHub the PRs of the project not read in the last minute. `checked`: how many got a state. */
  checkProjectPrs: (w: number, p: number) =>
    call<{ checked: number }>("POST", `/workspaces/${w}/projects/${p}/prs/check`),
  /** The same for the PRs of one card. */
  checkCardPrs: (w: number, id: number) => call<{ checked: number }>("POST", `/workspaces/${w}/cards/${id}/prs/check`),
  pipelines: (w: number, id: number, signal: AbortSignal) => call<MergePanel>("GET", `/workspaces/${w}/cards/${id}/pipelines`, undefined, signal),
  /** The review and conflicts of the card's open PRs, read when the page opens. */
  reviews: (w: number, id: number, signal: AbortSignal) => call<ReviewPanel>("GET", `/workspaces/${w}/cards/${id}/prs/review`, undefined, signal),
  /** `to` is the text being answered: the server refuses an answer to a text the terminal no longer shows. */
  answerAgent: (w: number, id: number, to: string, answer: Answer) =>
    call<Card>("POST", `/workspaces/${w}/cards/${id}/answer`, { to, ...answer }),
  deleteCard: (w: number, id: number) => call<void>("DELETE", `/workspaces/${w}/cards/${id}`),

  github: (w: number) => call<GitHub>("GET", `/workspaces/${w}/github`),
  /** The address of GitHub's sign-in page. `connect` is for an owner only. */
  githubAuthorize: (w: number, purpose: "connect" | "link") =>
    call<{ url: string }>("POST", `/workspaces/${w}/github/authorize`, { purpose }),
  githubCallback: (w: number, code: string, state: string) =>
    call<GitHubSignIn>("POST", `/workspaces/${w}/github/callback`, { code, state }),
  /** `pick` is the signed text the callback gave with the choices. */
  connectGitHub: (w: number, installationId: number, pick: string) =>
    call<unknown>("POST", `/workspaces/${w}/github/installations`, { installationId, pick }),
  disconnectGitHub: (w: number, id: number) => call<void>("DELETE", `/workspaces/${w}/github/installations/${id}`),
  unlinkGitHub: (w: number) => call<void>("DELETE", `/workspaces/${w}/github/me`),

  comments: (w: number, id: number) =>
    call<Comment[]>("GET", `/workspaces/${w}/cards/${id}/comments`),
  addComment: (w: number, id: number, body: string, mentionUserId?: number) =>
    call<Comment>("POST", `/workspaces/${w}/cards/${id}/comments`, { body, mentionUserId }),
  cardMentions: (w: number) => call<MentionLink[]>("GET", `/workspaces/${w}/card-mentions`),
};
