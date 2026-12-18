// The state ACE sends to GitHub's sign-in page and gets back. ACE signs it, so nobody can change it.

/** What a sign-in is for. `pick` is the state of the installations a connect sign-in showed. */
export type Purpose = "connect" | "link" | "pick";

/** An installation of the App, as GitHub showed it to the human. */
export type Choice = { id: number; account: string };

/** `expiresAt` is in milliseconds. `choices` are the ones a `pick` state allows, empty for the others. */
export type State = { workspaceId: number; userId: number; purpose: Purpose; expiresAt: number; choices: Choice[] };

export const STATE_MINUTES = 10;

/** The state was changed, expired, or is for another workspace, human or purpose. */
export class NotYours extends Error {
  constructor() {
    super("This GitHub sign-in expired or is not yours. Start again.");
  }
}

export function newState(caller: { workspaceId: number; userId: number }, purpose: Purpose, now: Date, choices: Choice[] = []): State {
  const { workspaceId, userId } = caller;
  return { workspaceId, userId, purpose, expiresAt: now.getTime() + STATE_MINUTES * 60 * 1000, choices };
}

/**
 * The state, when it is for this workspace, this human and one of these purposes, and has not
 * expired. `state` is null when its signature did not match.
 */
export function checkState(
  state: State | null,
  expected: { workspaceId: number; userId: number; purposes: readonly Purpose[]; now: Date },
): State {
  if (
    state === null ||
    state.workspaceId !== expected.workspaceId ||
    state.userId !== expected.userId ||
    !expected.purposes.includes(state.purpose) ||
    expected.now.getTime() >= state.expiresAt
  ) {
    throw new NotYours();
  }
  return state;
}
