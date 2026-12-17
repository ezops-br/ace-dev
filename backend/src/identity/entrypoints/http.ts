import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import type { Ids, Log } from "../../log/domain/line.js";
import type { Identity, ShownComputer } from "../application/identity.js";
import type { ProviderSignIn } from "../application/sign-in.js";
import type { SignUp } from "../application/sign-up.js";
import { NoSuchAgent } from "../domain/agent.js";
import type { Caller } from "../domain/caller.js";
import { InvalidComputer } from "../domain/computer.js";
import { ENGINES } from "../domain/engine.js";
import { LINK_GAP_SECONDS, LINK_MINUTES, LinkRefused, MailNotSent } from "../domain/email-link.js";
import { GitHubRefused, GitHubUnreachable, SIGN_IN_COOKIE, SIGN_IN_COOKIE_MINUTES } from "../domain/github.js";
import type { McpServer } from "../domain/mcp-server.js";
import { GOOGLE_COOKIE, GOOGLE_COOKIE_MINUTES, GoogleRefused, GoogleUnreachable } from "../domain/google.js";
import { AlreadyMember, NoSuchPerson, NotAllowed } from "../domain/people.js";
import { SignInRefused } from "../domain/sign-in.js";
import { SignUpClosed } from "../domain/sign-up.js";
import { InvalidUser, type Member, STARTS } from "../domain/user.js";
import { SESSION_COOKIE, SESSION_DAYS, secureCookie } from "../domain/session.js";
import { WRONG_LOGIN } from "../domain/password.js";

/**
 * What a route answers. `quiet`: the request changed nothing, so it writes no line to the log,
 * like a daemon's take that found no run (log/domain/request.ts).
 */
export type Reply = { status: number; body?: unknown; quiet?: boolean };

/**
 * One route of another package, plain data like an MCP tool. The handler runs only for a signed
 * in caller. There are two ways in:
 * - a workspace route, under /api/workspaces/:w, for a browser: the session cookie signs in, and
 *   the caller is a member of :w. The path is the part after the workspace, like "/cards/:id".
 * - a daemon route, under /api, for a daemon: "Authorization: Bearer <token>" signs in, with a
 *   computer token or the token of a cloud sandbox only, and the token gives the caller, the
 *   workspace and, for a sandbox, its one run. The path is the part after /api.
 */
export type Route = {
  maxBodyBytes?: number;
  method: string;
  path: string;
  handler(
    input: { params: Record<string, string>; query: Record<string, string>; body: unknown },
    caller: Caller,
  ): Promise<Reply>;
};

/** The Set-Cookie value. No Domain: the cookie stays with the host that set it. */
export function sessionCookie(value: string, maxAgeSeconds: number, secure: boolean): string {
  return `${SESSION_COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/api; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

/** The session secret in a Cookie header, or an empty text that matches no session. Other cookies are not read. */
export function sessionSecret(cookies: string | undefined): string {
  return new RegExp(`(?:^|; )${SESSION_COOKIE}=([^;]*)`).exec(cookies ?? "")?.[1] ?? "";
}

/** The Set-Cookie value of the secret of the browser's Google nonce. It goes only to the sign-in routes. */
export function googleCookie(value: string, maxAgeSeconds: number, secure: boolean): string {
  return `${GOOGLE_COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/api/sign-in; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

/** The secret of the Google nonce in a Cookie header, or an empty text when the browser has none. */
export function googleSecret(cookies: string | undefined): string {
  return new RegExp(`(?:^|; )${GOOGLE_COOKIE}=([^;]*)`).exec(cookies ?? "")?.[1] ?? "";
}

/** The Set-Cookie value of the secret of a trip to GitHub. It goes only to the sign-in routes. */
export function signInCookie(value: string, maxAgeSeconds: number, secure: boolean): string {
  return `${SIGN_IN_COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/api/sign-in; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

/** The secret of the trip to GitHub in a Cookie header, or an empty text when the browser has none. */
export function signInSecret(cookies: string | undefined): string {
  return new RegExp(`(?:^|; )${SIGN_IN_COOKIE}=([^;]*)`).exec(cookies ?? "")?.[1] ?? "";
}

const error = (status: number, message: string): Reply => ({ status, body: { error: message } });
const SIGNED_OUT = error(401, "Not signed in.");
const NOT_FOUND = error(404, "Not found.");
const NO_TOKEN = error(401, "A valid computer token is required.");

const credentials = z.object({ email: z.string(), password: z.string() });
const newComputer = z.object({ name: z.string() });
const idPath = z.object({ id: z.coerce.number().int().min(1).max(2 ** 31 - 1) });
const newPerson = z.object({ name: z.string(), email: z.string(), password: z.string() });
const start = z.enum(STARTS);
const engine = z.enum(ENGINES);
const newAgent = z.object({ name: z.string(), start: start.optional(), engine: engine.optional() });
// What is not given stays as it is. An older page sends only `start`.
const agentChange = z
  .object({ start: start.optional(), engine: engine.optional() })
  .refine((change) => change.start !== undefined || change.engine !== undefined);
const tokenPath = idPath.extend({ token: idPath.shape.id });
const newMcpServer = z.object({ name: z.string(), url: z.string(), token: z.string().optional() });
const mcpServerPath = idPath.extend({ server: idPath.shape.id });
const passwordChange = z.object({ current: z.string(), next: z.string() });
const signUpInput = z.object({ name: z.string(), email: z.string() });
const linkRequest = z.object({ email: z.string() });
const linkUse = z.object({ secret: z.string(), password: z.string() });
const googleCredential = z.object({ credential: z.string() });
const githubReturn = z.object({ code: z.string(), state: z.string() });

/**
 * The routes that need no session take only a JSON body. A page on another site can not send one
 * without CORS, which ACE allows none of, so it can not sign a browser in to an account it chose.
 */
const PUBLIC_POSTS = new Set(["/api/login", "/api/sign-up", "/api/password-link", "/api/password-link/use", "/api/sign-in/google", "/api/sign-in/github/callback"]);

/** `application/json`, with or without a charset. */
export function isJson(contentType: string | undefined): boolean {
  return /^application\/json\s*(;|$)/i.test(contentType ?? "");
}

/** Bad input is 400, closed sign up 403, a link that can not be used 400 with its reason as code, an email not sent 503. */
function accountFailure(problem: unknown): Reply {
  if (problem instanceof InvalidUser) return error(400, problem.message);
  if (problem instanceof SignUpClosed) return error(403, problem.message);
  if (problem instanceof LinkRefused) return { status: 400, body: { error: problem.message, code: `link_${problem.reason}` } };
  if (problem instanceof MailNotSent) return error(503, problem.message);
  throw problem;
}

/**
 * A sign-in with Google or GitHub that is refused: 403, never 401, because the web sends a 401 to the
 * login page and the person would lose the sentence. Google or GitHub out of reach is 503. Bad input
 * is 400.
 */
function signInFailure(problem: unknown): Reply {
  const refusals = [SignInRefused, SignUpClosed, GoogleRefused, GitHubRefused];
  if (refusals.some((kind) => problem instanceof kind)) return error(403, (problem as Error).message);
  if (problem instanceof GoogleUnreachable) return error(503, problem.message);
  if (problem instanceof GitHubUnreachable) return error(503, problem.message);
  if (problem instanceof InvalidUser) return error(400, problem.message);
  throw problem;
}

/** Bad input is 400, an action the caller may not do is 403, a missing person or agent is 404 and a person who is in already is 409. Anything else is a fault and is thrown on. */
function failure(problem: unknown): Reply {
  if (problem instanceof InvalidUser) return error(400, problem.message);
  if (problem instanceof NotAllowed) return error(403, problem.message);
  if (problem instanceof NoSuchPerson || problem instanceof NoSuchAgent) return error(404, problem.message);
  if (problem instanceof AlreadyMember) return error(409, problem.message);
  throw problem;
}

/**
 * A computer as the browser gets it. The token is never part of it. `engines`: the last check its
 * daemon reported, null when it sent none (never taken, or an older daemon).
 */
const shownComputer = ({ id, name, createdAt, lastSeenAt, connected, engines }: ShownComputer) => ({
  id,
  name,
  createdAt: createdAt.toISOString(),
  lastSeenAt: lastSeenAt?.toISOString() ?? null,
  connected,
  engines: engines && { ...engines.statuses, checkedAt: engines.checkedAt.toISOString(), current: engines.current },
});

/** The params of a path that fits the pattern, for example "/cards/:id" and "/cards/7". */
function match(pattern: string, path: string): Record<string, string> | null {
  const names = pattern.split("/");
  const parts = path.split("/");
  if (names.length !== parts.length) return null;
  const params: Record<string, string> = {};
  for (const [i, name] of names.entries()) {
    if (name.startsWith(":")) params[name.slice(1)] = parts[i]!;
    else if (name !== parts[i]) return null;
  }
  return params;
}

class BodyTooLarge extends Error {}

async function readJson(req: IncomingMessage, limit = Infinity): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) { req.resume(); throw new BodyTooLarge(); }
    chunks.push(chunk);
  }
  return chunks.length === 0 ? undefined : JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * The workspace routes for the caller's own computers. `aceUrl` is the address a daemon must use
 * to reach this server.
 */
export function computerRoutes(identity: Identity, aceUrl: string): Route[] {
  return [
    {
      method: "GET",
      path: "/computers",
      handler: async (_input, caller) => ({
        status: 200,
        body: (await identity.computers(caller)).map(shownComputer),
      }),
    },
    {
      // The only answer that ever holds the token.
      method: "POST",
      path: "/computers",
      handler: async ({ body }, caller) => {
        const input = newComputer.safeParse(body);
        if (!input.success) return error(400, "Give the computer a name.");
        try {
          const made = await identity.addComputer(caller, input.data.name);
          return { status: 201, body: { computer: shownComputer(made.computer), token: made.token, aceUrl } };
        } catch (problem) {
          if (problem instanceof InvalidComputer) return error(400, problem.message);
          throw problem;
        }
      },
    },
    {
      method: "DELETE",
      path: "/computers/:id",
      handler: async ({ params }, caller) => {
        const path = idPath.safeParse(params);
        if (!path.success || !(await identity.removeComputer(caller, path.data.id))) return NOT_FOUND;
        return { status: 204 };
      },
    },
  ];
}

/**
 * The workspace routes for the people of the workspace. `left` is told who left the workspace,
 * after they left: the other packages then settle what they hold for those users.
 */
export function peopleRoutes(identity: Identity, left: Left): Route[] {
  const routes: Route[] = [
    {
      method: "GET",
      path: "/people",
      handler: async (_input, caller) => ({ status: 200, body: await identity.people(caller.workspaceId) }),
    },
    {
      method: "POST",
      path: "/people",
      handler: async ({ body }, caller) => {
        const input = newPerson.safeParse(body);
        if (!input.success) return error(400, "Give a name, an email and a first password.");
        return { status: 201, body: await identity.addPerson(caller, input.data) };
      },
    },
    {
      method: "DELETE",
      path: "/people/:id",
      handler: async ({ params }, caller) => {
        const path = idPath.safeParse(params);
        if (!path.success) return NOT_FOUND;
        await left(caller, await identity.removePerson(caller, path.data.id));
        return { status: 204 };
      },
    },
  ];
  return routes.map((route) => ({
    ...route,
    handler: (input, caller) => route.handler(input, caller).catch(failure),
  }));
}

/** Called with the users who left the caller's workspace: a removed human and their agents, or a removed agent. */
export type Left = (caller: Caller, userIds: number[]) => Promise<void>;

/** Called with the agents of the caller's workspace whose way to start changed, after the change. */
export type StartChanged = (caller: Caller, agentIds: number[]) => Promise<void>;

/**
 * The workspace routes for the caller's own agents, their tokens and their MCP servers. `mcpUrl` is the address a
 * tool must use to reach the MCP tools. `left` and `startChanged` tell the other packages, so
 * they settle what they hold for the agent.
 */
export function agentRoutes(identity: Identity, mcpUrl: string, left: Left, startChanged: StartChanged): Route[] {
  const routes: Route[] = [
    {
      method: "GET",
      path: "/default-agent",
      handler: async (_input, caller) => ({ status: 200, body: await identity.defaultAgent(caller) }),
    },
    {
      method: "PUT",
      path: "/default-agent",
      handler: async ({ body }, caller) => {
        const input = z.strictObject({ agentId: z.number().int().positive() }).safeParse(body);
        if (!input.success) return error(400, "Choose a default agent.");
        return { status: 200, body: await identity.saveDefaultAgent(caller, input.data.agentId) };
      },
    },
    {
      method: "GET",
      path: "/agents",
      handler: async (_input, caller) => ({ status: 200, body: await identity.agents(caller) }),
    },
    {
      method: "POST",
      path: "/agents",
      handler: async ({ body }, caller) => {
        const input = newAgent.safeParse(body);
        if (!input.success) {
          return error(400, `Give a name, how the agent starts (${identity.writableStarts.join(" or ")}) and its engine (${ENGINES.join(" or ")}).`);
        }
        return { status: 201, body: await identity.createAgent(caller, input.data) };
      },
    },
    {
      method: "PATCH",
      path: "/agents/:id",
      handler: async ({ params, body }, caller) => {
        const path = idPath.safeParse(params);
        if (!path.success) return NOT_FOUND;
        const input = agentChange.safeParse(body);
        if (!input.success) {
          return error(400, `Say how the agent starts (${identity.writableStarts.join(" or ")}) and/or its engine (${ENGINES.join(" or ")}).`);
        }
        await identity.changeAgent(caller, path.data.id, input.data);
        // A new engine is for the runs queued after it: no run is settled again or ended for it.
        if (input.data.start !== undefined) await startChanged(caller, [path.data.id]);
        return { status: 204 };
      },
    },
    {
      method: "DELETE",
      path: "/agents/:id",
      handler: async ({ params }, caller) => {
        const path = idPath.safeParse(params);
        if (!path.success) return NOT_FOUND;
        await left(caller, await identity.removeAgent(caller, path.data.id));
        return { status: 204 };
      },
    },
    {
      method: "GET",
      path: "/agents/:id/mcp-servers",
      handler: async ({ params }, caller) => {
        const path = idPath.safeParse(params);
        if (!path.success) return NOT_FOUND;
        return { status: 200, body: (await identity.mcpServers(caller, path.data.id)).map(shownMcpServer) };
      },
    },
    {
      // The token goes in and never comes out: the answer says only that one is saved.
      method: "POST",
      path: "/agents/:id/mcp-servers",
      handler: async ({ params, body }, caller) => {
        const path = idPath.safeParse(params);
        if (!path.success) return NOT_FOUND;
        const input = newMcpServer.safeParse(body);
        if (!input.success) return error(400, "Give a name and an address, and a token when the server asks for one.");
        return { status: 201, body: shownMcpServer(await identity.addMcpServer(caller, path.data.id, input.data)) };
      },
    },
    {
      method: "DELETE",
      path: "/agents/:id/mcp-servers/:server",
      handler: async ({ params }, caller) => {
        const path = mcpServerPath.safeParse(params);
        if (!path.success || !(await identity.removeMcpServer(caller, path.data.id, path.data.server))) return NOT_FOUND;
        return { status: 204 };
      },
    },
    {
      method: "GET",
      path: "/agents/:id/tokens",
      handler: async ({ params }, caller) => {
        const path = idPath.safeParse(params);
        if (!path.success) return NOT_FOUND;
        return { status: 200, body: (await identity.agentTokens(caller, path.data.id)).map(shownToken) };
      },
    },
    {
      // The only answer that ever holds the token.
      method: "POST",
      path: "/agents/:id/tokens",
      handler: async ({ params }, caller) => {
        const path = idPath.safeParse(params);
        if (!path.success) return NOT_FOUND;
        const { token, ...made } = await identity.addAgentToken(caller, path.data.id);
        return { status: 201, body: { ...shownToken(made), token, mcpUrl } };
      },
    },
    {
      method: "DELETE",
      path: "/agents/:id/tokens/:token",
      handler: async ({ params }, caller) => {
        const path = tokenPath.safeParse(params);
        if (!path.success || !(await identity.removeAgentToken(caller, path.data.id, path.data.token))) return NOT_FOUND;
        return { status: 204 };
      },
    },
  ];
  return routes.map((route) => ({
    ...route,
    handler: (input, caller) => route.handler(input, caller).catch(failure),
  }));
}

/** An MCP server of an agent as the browser gets it. `token` says only that one is saved. */
const shownMcpServer = ({ id, name, url, token, createdAt }: McpServer) => ({ id, name, url, token, createdAt: createdAt.toISOString() });

/** A token of an agent as the browser gets it. The token itself is never part of it. */
const shownToken = ({ id, createdAt }: { id: number; createdAt: Date }) => ({ id, createdAt: createdAt.toISOString() });

/** The members as the assignee picker gets them: an agent also says the name of its owner. */
const shownMembers = (members: Member[]) =>
  members.map((member) => ({
    ...member,
    ownerName: members.find((owner) => owner.id === member.ownerId)?.name ?? null,
  }));

/** The ids of a caller, for every line of its request: a human is `userId`, an agent `agentId`. */
export function callerIds(caller: Caller): Ids {
  const who = caller.kind === "agent" ? { agentId: caller.userId } : { userId: caller.userId };
  return { workspaceId: caller.workspaceId, ...who, runId: caller.runId ?? undefined, computerId: caller.computerId ?? undefined };
}

/** The route of a list that fits the method and the path, with the params of the path. */
function find(routes: Route[], method: string | undefined, path: string): { route: Route; params: Record<string, string> } | null {
  for (const route of routes) {
    const params = route.method === method && match(route.path, path);
    if (params) return { route, params };
  }
  return null;
}

/**
 * Serves /api: login, logout, me, the password, sign up and the password link, the members, the
 * people, the computers and the agents of a workspace, and the routes of the other packages. The
 * log of the request gets the pattern of the route, the caller's ids, the reason of a refusal and
 * whether the reply is quiet. No body, header or query string goes to the log. `localEdition` tells
 * the sign-in page that the password link is in the server's log (domain/settings.ts).
 */
export function apiHandler(
  identity: Identity,
  accounts: SignUp,
  signIns: ProviderSignIn,
  aceUrl: string,
  workspaceRoutes: Route[],
  daemonRoutes: Route[],
  left: Left,
  startChanged: StartChanged,
  log: Log,
  localEdition = false,
) {
  const routes: Route[] = [
    {
      method: "GET",
      path: "/members",
      handler: async (_input, caller) => ({ status: 200, body: shownMembers(await identity.workspaceRoster(caller.workspaceId)) }),
    },
    ...peopleRoutes(identity, left),
    ...agentRoutes(identity, `${aceUrl}/mcp`, left, startChanged),
    ...computerRoutes(identity, aceUrl),
    ...workspaceRoutes,
  ];
  const secure = secureCookie(aceUrl);

  type Answer = Reply & { cookie?: string | string[] };

  /** The routes of the account, each at its own path under /api, by "METHOD path". */
  const own: Record<string, (body: unknown, secret: string, req: IncomingMessage) => Promise<Answer>> = {
    "POST /api/login": async (body) => {
      const input = credentials.safeParse(body);
      if (!input.success) return error(400, "Give an email and a password.");
      const newSecret = await identity.login(input.data.email, input.data.password);
      if (newSecret === null) return error(401, WRONG_LOGIN);
      return { status: 204, cookie: sessionCookie(newSecret, SESSION_DAYS * 24 * 60 * 60, secure) };
    },
    "GET /api/sign-in": async (_body, _secret, req) => {
      // With Google on, the browser's nonce: a browser that has its secret keeps it (domain/google.ts).
      const google = signIns.google?.nonce(googleSecret(req.headers.cookie));
      return {
        status: 200,
        body: {
          signUp: accounts.open,
          passwordLinkMinutes: LINK_MINUTES,
          passwordLinkWaitSeconds: LINK_GAP_SECONDS,
          google: google ? { clientId: signIns.google!.clientId, nonce: google.nonce } : null,
          github: signIns.github !== null,
          localEdition,
        },
        cookie: google?.fresh ? googleCookie(google.secret, GOOGLE_COOKIE_MINUTES * 60, secure) : undefined,
      };
    },
    "POST /api/sign-in/google": async (body, _secret, req) => {
      if (signIns.google === null) return NOT_FOUND;
      const input = googleCredential.safeParse(body);
      if (!input.success) return error(400, "Give the Google credential.");
      const cookieSecret = googleSecret(req.headers.cookie);
      // The session starts, and the nonce is used: an ID token signs in once.
      return signIns.google.signIn({ credential: input.data.credential, cookieSecret, origin: req.headers.origin }).then(
        (newSecret): Answer => ({
          status: 204,
          cookie: [sessionCookie(newSecret, SESSION_DAYS * 24 * 60 * 60, secure), googleCookie("", 0, secure)],
        }),
        signInFailure,
      );
    },
    // No body: it changes no account, it only starts a trip in this browser.
    "POST /api/sign-in/github": async () => {
      if (signIns.github === null) return NOT_FOUND;
      const { secret, url } = signIns.github.start();
      return { status: 200, body: { url }, cookie: signInCookie(secret, SIGN_IN_COOKIE_MINUTES * 60, secure) };
    },
    "POST /api/sign-in/github/callback": async (body, _secret, req) => {
      if (signIns.github === null) return NOT_FOUND;
      const input = githubReturn.safeParse(body);
      if (!input.success) return error(400, "Give the code and the state from GitHub.");
      // A trip is used once, whatever its answer: its cookie goes.
      const used = signInCookie("", 0, secure);
      return signIns.github.signIn({ ...input.data, cookieSecret: signInSecret(req.headers.cookie) }).then(
        (newSecret): Answer => ({ status: 204, cookie: [sessionCookie(newSecret, SESSION_DAYS * 24 * 60 * 60, secure), used] }),
        (problem: unknown): Answer => ({ ...signInFailure(problem), cookie: used }),
      );
    },
    "POST /api/sign-up": async (body) => {
      const input = signUpInput.safeParse(body);
      if (!input.success) return error(400, "Give a name and an email.");
      return accounts.signUp(input.data).then((): Reply => ({ status: 204 }), accountFailure);
    },
    "POST /api/password-link": async (body) => {
      const input = linkRequest.safeParse(body);
      if (!input.success) return error(400, "Give an email.");
      return accounts.sendPasswordLink(input.data.email).then((): Reply => ({ status: 204 }), accountFailure);
    },
    "POST /api/password-link/use": async (body) => {
      const input = linkUse.safeParse(body);
      if (!input.success) return error(400, "Give the link secret and a new password.");
      // The cookie is set only once everything the link does is saved.
      return accounts.usePasswordLink(input.data.secret, input.data.password).then(
        (newSecret): Answer => ({ status: 204, cookie: sessionCookie(newSecret, SESSION_DAYS * 24 * 60 * 60, secure) }),
        accountFailure,
      );
    },
    "POST /api/logout": async (_body, secret) => {
      await identity.logout(secret);
      return { status: 204, cookie: sessionCookie("", 0, secure) };
    },
    "POST /api/password": async (body, secret) => {
      const input = passwordChange.safeParse(body);
      if (!input.success) return error(400, "Give the current password and a new one.");
      const changed = await identity.changePassword(secret, input.data.current, input.data.next).catch(failure);
      if (typeof changed !== "boolean") return changed;
      return changed ? { status: 204 } : SIGNED_OUT;
    },
    "GET /api/me": async (_body, secret) => {
      const me = await identity.me(secret);
      if (me === null) return SIGNED_OUT;
      const { id, name, email } = me.user;
      // The account menu offers "Change password" only to a human who has one.
      const hasPassword = me.user.passwordHash !== null;
      return {
        status: 200,
        body: { writableStarts: identity.writableStarts, user: { id, name, email, hasPassword }, workspaces: me.workspaces, ...(me.signupDemo ? { signupDemo: me.signupDemo } : {}) },
      };
    },
  };

  async function answer(req: IncomingMessage): Promise<Answer> {
    const url = new URL(req.url ?? "", "http://localhost");
    const secret = sessionSecret(req.headers.cookie);
    const query = Object.fromEntries(url.searchParams);
    const [, workspaceId, rest] = /^\/api\/workspaces\/(\d{1,9})(\/.*)$/.exec(url.pathname) ?? [];
    const key = `${req.method} ${url.pathname}`;
    const ownRoute = Object.hasOwn(own, key) ? own[key] : undefined;
    const daemonRoute = ownRoute ? null : find(daemonRoutes, req.method, url.pathname.slice("/api".length));
    const workspaceRoute = ownRoute || daemonRoute ? null : find(routes, req.method, rest ?? "");
    // The pattern, never the address: an address holds ids, a pattern names the route.
    if (ownRoute) log.note({ route: url.pathname });
    if (daemonRoute) log.note({ route: `/api${daemonRoute.route.path}` });
    if (workspaceRoute) log.note({ route: `/api/workspaces/:w${workspaceRoute.route.path}` });

    if (req.method === "POST" && PUBLIC_POSTS.has(url.pathname) && !isJson(req.headers["content-type"])) {
      return error(415, "Send a JSON body.");
    }
    if (!ownRoute && !daemonRoute && !workspaceRoute) return NOT_FOUND;
    let computer: Caller | null = null;
    if (daemonRoute) {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
      computer = token ? await identity.authenticate(token, "daemon") : null;
      if (!computer) return NO_TOKEN;
      log.note(callerIds(computer));
    }
    const limit = daemonRoute?.route.maxBodyBytes ?? workspaceRoute?.route.maxBodyBytes;
    if (limit !== undefined && Number(req.headers["content-length"]) > limit) return error(413, "The request is too large.");
    let body: unknown;
    try {
      body = await readJson(req, limit);
    } catch (cause) {
      if (cause instanceof BodyTooLarge) return error(413, "The request is too large.");
      return error(400, "The body is not valid JSON.");
    }

    if (ownRoute) return ownRoute(body, secret, req);
    if (daemonRoute && computer) return daemonRoute.route.handler({ params: daemonRoute.params, query, body }, computer);
    if (workspaceRoute) {
      const caller = await identity.callerIn(secret, Number(workspaceId));
      if (caller === "signed_out") return SIGNED_OUT;
      // The same answer as for a workspace that does not exist.
      if (caller === "not_a_member") return NOT_FOUND;
      log.note(callerIds(caller));
      return workspaceRoute.route.handler({ params: workspaceRoute.params, query, body }, caller);
    }
    return NOT_FOUND;
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // The same API URL can return different private data for each session or computer.
    res.setHeader("cache-control", "no-store");
    const { status, body, cookie, quiet } = await answer(req);
    // A refusal's reason is the message the caller gets. It can name a person or a repository
    // that was typed, never a password, a token or the text of a card.
    const message = (body as { error?: unknown } | undefined)?.error;
    log.note({ reason: status >= 400 && typeof message === "string" ? message : undefined, quiet });
    // An oversized request can still be arriving when the 413 is sent.
    if (status === 413) res.setHeader("connection", "close");
    if (cookie) res.setHeader("set-cookie", cookie);
    if (body === undefined) res.writeHead(status).end();
    else res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  };
}
