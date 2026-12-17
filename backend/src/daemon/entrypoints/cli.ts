import type { Daemon } from "../application/daemon.js";
import { branchOf, folderOf } from "../domain/checkout.js";
import { MIN_HERDR_VERSION } from "../domain/herdr-version.js";

export const USAGE = [
  "Set ACE_URL (for example http://localhost:3000) and ACE_TOKEN (the token of this computer), then",
  'run the daemon from any folder. In the ACE web, "Connect a computer" shows the command.',
].join("\n");

export const COMPUTER_REMOVED = [
  "ACE does not know the token of this computer (401): the computer was removed, or the token is wrong.",
  'The daemon stopped. In the ACE web, open Computers and use "Connect a computer" to connect it again.',
].join("\n");

export const HC_MISSING = [
  "The daemon runs agents in terminals of Herdr's core (hc), and hc is not installed.",
  "On macOS or Linux, run this command and start the daemon again.",
  `  curl -fsSL https://releases.herdr.dev/core/install.sh | HC_VERSION=${MIN_HERDR_VERSION} sh`,
  'On Windows, use the command from "Connect a computer" in ACE.',
].join("\n");

/**
 * The first message to the agent of a card: the card, and the folders of the repositories of its
 * project. The process itself comes from the hints of the ACE tools.
 */
export function firstMessage(cardId: number, repos: string[], hasReviewImage = false): string {
  const brief = `Your card is ${cardId} in ACE. Read it and its comments with the ACE tools, then follow the hints the tools give you.`;
  const card = hasReviewImage ? `${brief} Open ./@review/image.png with Read to inspect the reviewer’s attached image.` : brief;
  if (repos.length === 0) return hasReviewImage ? card : `${card} This project has no repository: your folder is empty.`;
  const folders = repos.map((repo) => `${folderOf(repo)} (${repo})`).join(", ");
  return [
    card,
    `Your folder holds the repositories of the project: ${folders}.`,
    `Each one is a git worktree on the branch ${branchOf(cardId)}. Commit and push that branch.`,
    "Never push to the default branch. Open one pull request for each repository you changed.",
  ].join(" ");
}

export type Settings = { aceUrl: string; token: string };

/** The settings from the environment, or null when one is missing. */
export function settings(env: Record<string, string | undefined>): Settings | null {
  const aceUrl = env.ACE_URL?.replace(/\/+$/, "");
  const token = env.ACE_TOKEN;
  if (!aceUrl || !token) return null;
  return { aceUrl, token };
}

/** Runs the daemon until Ctrl+C. Returns the exit code. */
export async function daemonCommand(
  daemon: Daemon,
  onInterrupt: (stop: () => void) => void,
  log: (line: string) => void,
): Promise<number> {
  onInterrupt(() => {
    log("Stopping.");
    daemon.stop();
  });
  const end = await daemon.run();
  if (end === "no_terminals") {
    log(HC_MISSING);
    return 1;
  }
  if (end === "removed") {
    log(COMPUTER_REMOVED);
    return 1;
  }
  log("Stopped.");
  return 0;
}
