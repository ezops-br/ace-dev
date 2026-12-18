import { z } from "zod";
import type { Route } from "../../identity/entrypoints/http.js";
import type { Comments } from "../application/comments.js";
import type { Projects } from "../application/projects.js";
import type { PrChecks } from "../application/prs.js";
import type { Runs } from "../application/runs.js";
import { CardTextConflict, STATUSES } from "../domain/card.js";
import { Forbidden, Invalid, NotFound } from "../domain/errors.js";
import { ProjectKeyConflict } from "../domain/project.js";
import { withFixPrefills } from "./fix-ticket.js";

const id = z.coerce.number().int().min(1).max(2 ** 31 - 1);
const status = z.enum(STATUSES);
const text = z.string();

const projectPath = z.object({ p: id });
const cardPath = z.object({ id });
const commentPath = z.object({ id, comment: id });
const prPath = z.object({ id, pr: id });
const newProject = z.object({ name: text, description: text.optional() });
const repoList = z.object({ repos: z.array(text) });
const projectDescription = z.object({ description: text });
const projectDetails = z.object({ name: text.optional(), key: text.optional(), description: text.optional() });
const linkReference = z.union([
  z.strictObject({ key: text, cardRef: text.optional() }),
  z.strictObject({ projectId: id }),
  z.strictObject({ cardId: id }),
]);
const newCard = z.object({ parentId: id.optional(), clientRequestId: z.uuid().optional(), assigneeId: id.nullable().optional(), title: text, description: text.optional(), status: status.optional() });
const cardEdit = z.object({
  parentId: z.never().optional(),
  isStory: z.never().optional(),
  title: text.optional(),
  description: text.optional(),
  expected: z.object({ title: text.optional(), description: text.optional() }).optional(),
  status: status.optional(),
  assigneeId: id.nullable().optional(),
});
const newPr = z.object({ url: text });
const newComment = z.object({ body: text, mentionUserId: id.optional() });
// `to` is the text the owner answers. Then one of the choices, counted from 0, or a typed text.
const answer = z.object({ to: text }).and(z.union([z.object({ choice: z.number().int() }), z.object({ text })]));
const cardFilter = z.object({ status: status.optional() });

/** Map rule failures to HTTP. Anything else is a fault and is thrown on. */
export function failure(error: unknown) {
  if (error instanceof z.ZodError) return { status: 400, body: { error: z.prettifyError(error) } };
  if (error instanceof Invalid) return { status: 400, body: { error: error.message } };
  if (error instanceof NotFound) return { status: 404, body: { error: error.message } };
  if (error instanceof Forbidden) return { status: 403, body: { error: error.message } };
  if (error instanceof ProjectKeyConflict) return { status: 409, body: { error: error.message } };
  if (error instanceof CardTextConflict) {
    return { status: 409, body: { error: error.message, code: "CARD_TEXT_CONFLICT", current: error.current } };
  }
  throw error;
}

/**
 * The routes under /api/workspaces/:w. The workspace id always comes from the caller. The card
 * routes go through `runs`, as the tools do, so both give the same card answer.
 */
export function kanbanRoutes(runs: Runs, projects: Projects, comments: Comments, prs: PrChecks): Route[] {
  /** A check that got no state from the code host is quiet in the log. */
  const checked = (count: number) => ({ status: 200, body: { checked: count }, quiet: count === 0 });
  const routes: Route[] = [
    {
      method: "GET",
      path: "/projects",
      handler: async (_input, caller) => ({ status: 200, body: await projects.list(caller.workspaceId) }),
    },
    {
      method: "POST",
      path: "/projects",
      handler: async ({ body }, caller) => ({
        status: 201,
        body: await projects.create(caller.workspaceId, caller, newProject.parse(body).name, newProject.parse(body).description),
      }),
    },
    {
      method: "GET",
      path: "/project-link",
      handler: async ({ query }, caller) => ({
        status: 200,
        body: await projects.resolveLink(caller.workspaceId, linkReference.parse(query)),
      }),
    },
    {
      method: "PATCH",
      path: "/projects/:p",
      handler: async ({ params, body }, caller) => ({
        status: 200,
        body: await projects.setDetails(caller.workspaceId, caller, projectPath.parse(params).p, projectDetails.parse(body)),
      }),
    },
    {
      method: "PUT",
      path: "/projects/:p/description",
      handler: async ({ params, body }, caller) => ({
        status: 200,
        body: await projects.setDescription(caller.workspaceId, caller, projectPath.parse(params).p, projectDescription.parse(body).description),
      }),
    },
    {
      // The whole list: the repositories left out are removed from the project.
      method: "PUT",
      path: "/projects/:p/repos",
      handler: async ({ params, body }, caller) => ({
        status: 200,
        body: await projects.setRepos(caller.workspaceId, caller, projectPath.parse(params).p, repoList.parse(body).repos),
      }),
    },
    {
      method: "GET",
      path: "/projects/:p/cards",
      handler: async ({ params, query }, caller) => ({
        status: 200,
        body: await runs.list(caller.workspaceId, caller, projectPath.parse(params).p, cardFilter.parse(query).status),
      }),
    },
    {
      method: "POST",
      path: "/projects/:p/cards",
      handler: async ({ params, body }, caller) => ({
        status: 201,
        body: await runs.create(caller.workspaceId, caller, {
          projectId: projectPath.parse(params).p,
          ...newCard.parse(body),
        }),
      }),
    },
    {
      method: "GET",
      path: "/cards/:id",
      handler: async ({ params }, caller) => ({
        status: 200,
        body: await runs.read(caller.workspaceId, caller, cardPath.parse(params).id),
      }),
    },
    {
      // The owner of the card's agent answers what its terminal asks.
      method: "POST",
      path: "/cards/:id/answer",
      handler: async ({ params, body }, caller) => {
        const { to, ...given } = answer.parse(body);
        return { status: 200, body: await runs.answer(caller.workspaceId, caller, cardPath.parse(params).id, to, given) };
      },
    },
    {
      method: "PATCH",
      path: "/cards/:id",
      handler: async ({ params, body }, caller) => ({
        status: 200,
        body: await runs.update(caller.workspaceId, caller, cardPath.parse(params).id, cardEdit.parse(body)),
      }),
    },
    {
      method: "DELETE",
      path: "/cards/:id",
      handler: async ({ params }, caller) => {
        await runs.remove(caller.workspaceId, caller, cardPath.parse(params).id);
        return { status: 204 };
      },
    },
    {
      // Answers the card. An address the card has already is kept once.
      method: "POST",
      path: "/cards/:id/prs",
      handler: async ({ params, body }, caller) => ({
        status: 200,
        body: await runs.addPr(caller.workspaceId, caller, cardPath.parse(params).id, newPr.parse(body).url),
      }),
    },
    {
      method: "DELETE",
      path: "/cards/:id/prs/:pr",
      handler: async ({ params }, caller) => {
        const { id, pr } = prPath.parse(params);
        return { status: 200, body: await runs.removePr(caller.workspaceId, caller, id, pr) };
      },
    },
    {
      // The board asks on open and every 5 minutes, the card page on open and every 60 s. Never
      // inside the 3-second answers: they carry the saved words.
      method: "POST",
      path: "/projects/:p/prs/check",
      handler: async ({ params }, caller) => checked(await prs.project(caller.workspaceId, projectPath.parse(params).p)),
    },
    {
      method: "POST",
      path: "/cards/:id/prs/check",
      handler: async ({ params }, caller) => checked(await prs.card(caller.workspaceId, cardPath.parse(params).id)),
    },
    {
      // The card page's panel. A failed workflow also carries the words of a fix card.
      method: "GET", path: "/cards/:id/pipelines",
      handler: async ({ params }, caller) => {
        const cardId = cardPath.parse(params).id;
        const [card, panel] = await Promise.all([
          runs.read(caller.workspaceId, caller, cardId),
          prs.pipelines(caller.workspaceId, cardId),
        ]);
        return { status: 200, body: withFixPrefills(panel, card) };
      },
    },
    {
      // Read when the card page opens, live: the review and conflicts of its open PRs. Nothing is saved.
      method: "GET", path: "/cards/:id/prs/review",
      handler: async ({ params }, caller) => ({
        status: 200, body: await prs.review(caller.workspaceId, cardPath.parse(params).id),
      }),
    },
    {
      method: "GET",
      path: "/cards/:id/comments",
      handler: async ({ params }, caller) => ({
        status: 200,
        body: await comments.list(caller.workspaceId, cardPath.parse(params).id),
      }),
    },
    {
      method: "POST",
      path: "/cards/:id/comments",
      // The author is the signed in caller. The body of the request can not name another one.
      handler: async ({ params, body }, caller) => {
        const input = newComment.parse(body);
        return {
          status: 201,
          body: await comments.add(
            caller.workspaceId,
            cardPath.parse(params).id,
            { id: caller.userId, name: caller.name, kind: caller.kind },
            input.body,
            input.mentionUserId,
          ),
        };
      },
    },
    {
      method: "GET",
      path: "/cards/:id/comments/:comment",
      handler: async ({ params }, caller) => {
        const { id, comment } = commentPath.parse(params);
        return { status: 200, body: await comments.read(caller.workspaceId, id, comment) };
      },
    },
    {
      method: "GET",
      path: "/card-mentions",
      handler: async (_input, caller) => ({
        status: 200,
        body: await comments.mentions(caller.workspaceId, caller.userId),
      }),
    },
  ];
  return routes.map((route) => ({
    ...route,
    handler: (input, caller) => route.handler(input, caller).catch(failure),
  }));
}
