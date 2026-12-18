import type { Caller } from "../../identity/domain/caller.js";
import {
  Elsewhere,
  GitHubDown,
  checkMayConnect,
} from "../domain/access.js";
import { type Account } from "../domain/author.js";
import { PR_READ_PERMISSIONS, type PullRead, pullKey, pullOf, pullState, readers } from "../domain/pull.js";
import { NotYours, checkState, newState } from "../domain/state.js";
import type { GitHubApp, GitHubStore, States } from "./ports.js";
import { mergeRuns } from "./merge-runs.js";
import { deploymentReport, pullReport } from "./project-reports.js";
import { prReviews } from "./pr-reviews.js";
import type { GitHubPerson } from "../../identity/domain/github.js";

export type GitHub = ReturnType<typeof github>;

/** A human's link as the web gets it. */
const shown = ({ login }: Account) => ({ login });

export function github(app: GitHubApp, states: States, store: GitHubStore, now: () => Date) {
  return {
    deploymentReport:(workspaceId:number,repo:string)=>deploymentReport(app,store,workspaceId,repo),
    pullReport: (workspaceId: number, repo: string, number: number) => pullReport(app, store, workspaceId, repo, number),
    mergeRuns: (workspaceId: number, urls: string[]) => mergeRuns(app, store, workspaceId, urls),
    /** The review and conflicts of the card's open PRs, for kanban's port `CodeHost`. */
    prReviews: (workspaceId: number, urls: string[]) => prReviews(app, store, workspaceId, urls),
    /** What every member sees: the App is there, the installations of the workspace, and the caller's own link. */
    async status(caller: Caller) {
      const account = await store.account(caller.userId);
      return {
        available: true,
        installUrl: app.installUrl(),
        installations: await store.list(caller.workspaceId),
        me: account && shown(account),
      };
    },

    /** The address of GitHub's sign-in page, with a signed state. Only an owner connects. */
    async authorize(caller: Caller, purpose: "connect" | "link"): Promise<{ url: string }> {
      if (purpose === "connect") checkMayConnect(caller.role);
      return { url: app.authorizeUrl(states.sign(newState(caller, purpose, now()))) };
    },

    /**
     * GitHub sent the human back with a code. Saves who they are on GitHub. For a connect, also
     * gives the installations GitHub lists for them (`here`: linked to this workspace already) and
     * a signed state to pick one with.
     */
    async callback(caller: Caller, input: { code: string; state: string }) {
      const state = checkState(states.read(input.state), { ...caller, purposes: ["connect", "link"], now: now() });
      const who = await app.whoAuthorized(input.code);
      if (who === null) throw new NotYours();
      await store.setAccount(caller.userId, who.user);
      const me = shown((await store.account(caller.userId))!);
      if (state.purpose === "link") return { purpose: "link" as const, me };
      const here = new Set((await store.list(caller.workspaceId)).map(({ id }) => id));
      return {
        purpose: "connect" as const,
        me,
        choices: who.installations.map((choice) => ({ ...choice, here: here.has(choice.id) })),
        pick: states.sign(newState(caller, "pick", now(), who.installations)),
      };
    },

    /** Links the picked installation to the workspace. Only one GitHub showed the caller can be picked. */
    async pick(caller: Caller, input: { installationId: number; pick: string }): Promise<"added" | "here"> {
      checkMayConnect(caller.role);
      const state = checkState(states.read(input.pick), { ...caller, purposes: ["pick"], now: now() });
      const choice = state.choices.find(({ id }) => id === input.installationId);
      if (!choice) throw new NotYours();
      const linked = await store.link(caller.workspaceId, choice);
      if (linked === "elsewhere") throw new Elsewhere();
      return linked;
    },

    /** Removes the link in ACE; the App stays installed on GitHub. False when the workspace has no such installation. */
    async disconnect(caller: Caller, installationId: number): Promise<boolean> {
      checkMayConnect(caller.role);
      return store.unlink(caller.workspaceId, installationId);
    },

    async unlinkMe(caller: Caller): Promise<void> {
      await store.unlinkAccount(caller.userId);
    },

    /**
     * The state of each of these PR addresses, read now, with one key for each address (kanban's
     * port `CodeHost`). Only through an installation linked to this workspace that GitHub says
     * covers the repository: every other address is `unknown`, and a workspace with none asks
     * GitHub nothing. Each installation gets a token that only reads pull requests, for its
     * repositories and this call only; it is never kept. The PRs are read one after another, as
     * GitHub asks of one client. When GitHub does not answer, the PRs not read yet are `unanswered`.
     */
    async prStates(workspaceId: number, urls: string[]): Promise<Record<string, PullRead>> {
      const pulls = [...new Map(urls.flatMap((url) => {
        const pull = pullOf(url);
        return pull ? [[pullKey(pull), pull] as const] : [];
      })).values()];
      const read = new Map<string, PullRead>();
      /** The PRs of these repositories that have no word yet get this one. */
      const mark = (repos: string[], word: PullRead) => {
        for (const pull of pulls) if (repos.includes(pull.repo) && !read.has(pullKey(pull))) read.set(pullKey(pull), word);
      };
      const linked = (await store.list(workspaceId)).map(({ id }) => id);
      if (linked.length > 0) {
        const reached: { repo: string; installationId: number | null }[] = [];
        for (const repo of new Set(pulls.map(({ repo }) => repo))) {
          try {
            reached.push({ repo, installationId: (await app.installationOf(repo))?.id ?? null });
          } catch (error) {
            if (!(error instanceof GitHubDown)) throw error;
            mark([repo], "unanswered");
          }
        }
        for (const [installationId, repos] of readers(reached, linked)) {
          try {
            const token = await app.token(installationId, repos.map((repo) => repo.split("/")[1]!), PR_READ_PERMISSIONS);
            if (token === null) continue;
            for (const pull of pulls.filter(({ repo }) => repos.includes(repo))) {
              const answer = await app.pull(token, pull.repo, pull.number);
              read.set(pullKey(pull), answer === null ? "unknown" : pullState(answer));
            }
          } catch (error) {
            if (!(error instanceof GitHubDown)) throw error;
            mark(repos, "unanswered");
          }
        }
      }
      return Object.fromEntries(urls.map((url) => {
        const pull = pullOf(url);
        return [url, (pull && read.get(pullKey(pull))) ?? "unknown"];
      }));
    },

    /**
     * GitHub's side of a sign-in (step 24), for identity: plain data only. `unreachable` when GitHub
     * gives no answer ACE can use.
     */
    signIn: {
      authorizeUrl: (state: string) => app.authorizeUrl(state),
      async person(code: string): Promise<GitHubPerson | "refused" | "unreachable"> {
        try {
          return (await app.whoSignsIn(code)) ?? "refused";
        } catch (error) {
          if (error instanceof GitHubDown) return "unreachable";
          throw error;
        }
      },
      linkedHumans: (githubUserId: number) => store.linkedTo(githubUserId),
    },
  };
}
