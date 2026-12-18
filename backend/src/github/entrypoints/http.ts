import { z } from "zod";
import type { Caller } from "../../identity/domain/caller.js";
import type { Reply, Route } from "../../identity/entrypoints/http.js";
import type { GitHub } from "../application/github.js";
import { Elsewhere, GitHubDown, NotAllowed } from "../domain/access.js";
import { NotYours } from "../domain/state.js";

const installationId = z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const authorizeInput = z.object({ purpose: z.enum(["connect", "link"]) });
const callbackInput = z.object({ code: z.string(), state: z.string() });
const pickInput = z.object({ installationId, pick: z.string() });
const installationPath = z.object({ id: installationId });

const error = (status: number, message: string): Reply => ({ status, body: { error: message } });
const NO_APP = error(404, "This server has no GitHub App.");
const NOT_CONNECTED = error(404, "This GitHub account is not connected to this workspace.");
const UNAVAILABLE: Reply = { status: 200, body: { available: false, installUrl: null, installations: [], me: null } };

/** Bad input and a state that is not the caller's are 400, a member is 403, no link is 404, another workspace's installation is 409. */
function failure(problem: unknown): Reply {
  if (problem instanceof z.ZodError) return error(400, z.prettifyError(problem));
  if (problem instanceof NotYours) return error(400, problem.message);
  if (problem instanceof NotAllowed) return error(403, problem.message);
  if (problem instanceof Elsewhere) return error(409, problem.message);
  if (problem instanceof GitHubDown) return error(502, problem.message);
  throw problem;
}

type Input = Parameters<Route["handler"]>[0];

const ROUTES: { method: string; path: string; handler(github: GitHub, input: Input, caller: Caller): Promise<Reply> }[] = [
  {
    method: "GET",
    path: "/github",
    handler: async (github, _input, caller) => ({ status: 200, body: await github.status(caller) }),
  },
  {
    method: "POST",
    path: "/github/authorize",
    handler: async (github, { body }, caller) => ({
      status: 200,
      body: await github.authorize(caller, authorizeInput.parse(body).purpose),
    }),
  },
  {
    method: "POST",
    path: "/github/callback",
    handler: async (github, { body }, caller) => ({ status: 200, body: await github.callback(caller, callbackInput.parse(body)) }),
  },
  {
    method: "POST",
    path: "/github/installations",
    handler: async (github, { body }, caller) => ({
      status: (await github.pick(caller, pickInput.parse(body))) === "added" ? 201 : 200,
    }),
  },
  {
    // The link goes in ACE only: the App stays installed on GitHub.
    method: "DELETE",
    path: "/github/installations/:id",
    handler: async (github, { params }, caller) => {
      const path = installationPath.safeParse(params);
      if (!path.success) return NOT_CONNECTED;
      return (await github.disconnect(caller, path.data.id)) ? { status: 204 } : NOT_CONNECTED;
    },
  },
  {
    method: "DELETE",
    path: "/github/me",
    handler: async (github, _input, caller) => {
      await github.unlinkMe(caller);
      return { status: 204 };
    },
  },
];

/**
 * The routes under /api/workspaces/:w. `github` is null when the server has no App: then
 * `GET /github` says so and every other route answers 404.
 */
export function githubRoutes(github: GitHub | null): Route[] {
  return ROUTES.map(({ method, path, handler }) => ({
    method,
    path,
    handler: async (input, caller) => {
      if (github === null) return path === "/github" ? UNAVAILABLE : NO_APP;
      return handler(github, input, caller).catch(failure);
    },
  }));
}
