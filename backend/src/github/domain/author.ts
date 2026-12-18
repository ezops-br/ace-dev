/** The stable identity of a GitHub user. */
export type GitHubUser = { id: number; login: string };

/** The GitHub account linked to a human in ACE. */
export type Account = { githubUserId: number; login: string };
