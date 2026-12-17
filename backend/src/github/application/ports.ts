import type { Workflow, WORKFLOW_READ_PERMISSIONS } from "../domain/workflow.js";
import type { Account, GitHubUser } from "../domain/author.js";
import type { PR_READ_PERMISSIONS } from "../domain/pull.js";
import type { ReviewAnswer } from "../domain/review.js";
import type { Choice, State } from "../domain/state.js";
import type { GitHubPerson } from "../../identity/domain/github.js";

/**
 * ACE's GitHub App. GitHub's answers that ACE can not use throw `GitHubDown`. No method keeps a
 * token: the user token lives inside `whoAuthorized` only.
 */
export interface GitHubApp {
  /** The address of GitHub's sign-in page for this App, with this state. */
  authorizeUrl(state: string): string;
  /** The address to install the App on a GitHub account. */
  installUrl(): string;
  /**
   * Trades the code GitHub gave back for a user token, asks who the human is and which
   * installations of the App they can see, then drops the token. Null when GitHub refuses the code.
   */
  whoAuthorized(code: string): Promise<{ user: GitHubUser; installations: Choice[] } | null>;
  /**
   * Trades the code of a sign-in (step 24) for a user token, asks who the human is (`GET /user`)
   * and their emails (`GET /user/emails`), then drops the token. Null when GitHub refuses the code.
   * With no "Email addresses" permission, `emails` is empty.
   */
  whoSignsIn(code: string): Promise<GitHubPerson | null>;
  /** The installation of the App that covers this repository ("owner/name"). Null when none does. */
  installationOf(repo: string): Promise<{ id: number; actions: boolean } | null>;
  latestDeployment(token: string, repo: string): Promise<{
    id: number; environment: string; ref: string; sha: string; status: string; createdAt: string;
    statusAt?: string; logUrl?: string;
  } | null>;
  workflows(token: string, repo: string, sha: string): Promise<Workflow[]>;
  /**
   * A token of this installation for these repository names (no owner part), with these
   * permissions, valid for 1 hour. Null when the installation is gone.
   */
  token(
    installationId: number,
    names: string[],
    permissions: { deployments: "read" } | typeof PR_READ_PERMISSIONS | typeof WORKFLOW_READ_PERMISSIONS,
  ): Promise<string | null>;
  /**
   * What GitHub says of a pull request now: its state and merge commit. The review fields
   * (`mergeable` and `base`) are there only when GitHub's answer has a usable pair; without them the
   * PR state and the merge workflows still work, and only step 31's review line is left out.
   * `mergeable` is null while GitHub computes it. Null when the token does not reach it, or it does
   * not exist.
   */
  pull(
    token: string,
    repo: string,
    number: number,
  ): Promise<
    { state: string; draft: boolean; merged: boolean; title?: string; headSha?: string; mergeSha?: string; mergeable?: boolean | null; base?: string } | null
  >;
  /** The reviews of a pull request, oldest first, as GitHub lists them. */
  reviews(token: string, repo: string, number: number): Promise<ReviewAnswer[]>;
}

/** Signs a state, and reads a signed one back. */
export interface States {
  sign(state: State): string;
  /** Null when the text is not a state this server signed. */
  read(text: string): State | null;
}

/** An installation linked to a workspace. */
export type Installation = { id: number; account: string; connectedAt: Date };

export interface GitHubStore {
  /**
   * Links an installation to a workspace. A link is never moved: `elsewhere` when another
   * workspace has it, `here` when this one has it already.
   */
  link(workspaceId: number, installation: Choice): Promise<"added" | "here" | "elsewhere">;
  /** The installations of one workspace, oldest first. */
  list(workspaceId: number): Promise<Installation[]>;
  /** False when the workspace has no such installation. */
  unlink(workspaceId: number, installationId: number): Promise<boolean>;
  /** Saves who a human is on GitHub. A new link starts at the commit author `me`; linking again keeps the choice. */
  setAccount(userId: number, user: GitHubUser): Promise<void>;
  /** Null when the human has no link. */
  account(userId: number): Promise<Account | null>;
  /** Removes the link and the choice. */
  unlinkAccount(userId: number): Promise<void>;
  /** The humans who linked this GitHub account, ordered by id. Step 24 signs one in; two or more are refused. */
  linkedTo(githubUserId: number): Promise<number[]>;
}
