// A pull request on GitHub, as ACE reads its state for a card (step 27).

/** A pull request: its repository, "owner/name" in lower case (GitHub does not tell case apart there), and its number. */
export type Pull = { repo: string; number: number };

const ADDRESS = /^https:\/\/github\.com\/([a-z0-9][a-z0-9-]*)\/((?!\.\.?\/)[a-z0-9._-]+)\/pull\/([1-9]\d{0,9})\/?$/i;

/**
 * The pull request of an address "https://github.com/<owner>/<name>/pull/<number>", with or
 * without a last "/". Null for any other address. A PR is matched by these parts, never by the
 * text of its address.
 */
export function pullOf(url: string): Pull | null {
  const match = ADDRESS.exec(url);
  if (!match) return null;
  return { repo: `${match[1]}/${match[2]}`.toLowerCase(), number: Number(match[3]) };
}

/** The same pull request as a text, for a table of them. */
export const pullKey = ({ repo, number }: Pull) => `${repo}#${number}`;

/**
 * GitHub's answer for a pull request (`GET /repos/{o}/{r}/pulls/{n}`) in ACE's words. A merged PR
 * is closed too, so merged comes first; a draft is open.
 */
export function pullState(pull: { state: string; draft: boolean; merged: boolean }): "open" | "draft" | "merged" | "closed" {
  if (pull.merged) return "merged";
  if (pull.state === "closed") return "closed";
  return pull.draft ? "draft" : "open";
}

/** What the token of a read of pull requests may do, and nothing more. */
export const PR_READ_PERMISSIONS = { pull_requests: "read" } as const;

/** What ACE says of one PR after a read: its state, `unknown` when no linked installation reaches it, `unanswered` when GitHub did not answer. */
export type PullRead = ReturnType<typeof pullState> | "unknown" | "unanswered";

/**
 * The repositories each installation may read, by installation: only an installation linked to
 * the workspace, and only the repositories GitHub says it covers. `reached` holds, for each
 * repository, the installation of the App that covers it (null for none). A repository that no
 * linked installation covers is left out, so its PRs stay unknown.
 */
export function readers(reached: { repo: string; installationId: number | null }[], linked: number[]): Map<number, string[]> {
  const found = new Map<number, string[]>();
  for (const { repo, installationId } of reached) {
    if (installationId !== null && linked.includes(installationId)) found.set(installationId, [...(found.get(installationId) ?? []), repo]);
  }
  return found;
}
