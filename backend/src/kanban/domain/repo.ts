import { Invalid } from "./errors.js";

// A GitHub repository of a project, written "owner/name" in lower case. Each one gets the folder
// of its name in a run, so two repositories of one project never share a name.

const GITHUB = "https://github.com/";
const OWNER = /^[a-z0-9][a-z0-9-]{0,38}$/;
const NAME = /^(?!-)(?!\.\.?$)[a-z0-9._-]{1,100}$/;

export function notARepo(text: string): string {
  return `${text.trim() || "An empty text"} is not a repository: write it as owner/name.`;
}

export function sameName(one: string, other: string): string {
  return `Two repositories of one project need different names: ${one} and ${other}.`;
}

export function twice(repo: string): string {
  return `${repo} is in the list twice.`;
}

/** The name part of "owner/name": the folder the repository gets in a run. */
export function nameOf(repo: string): string {
  return repo.split("/")[1]!;
}

/**
 * Takes "owner/name" or "https://github.com/owner/name[.git][/]" and returns "owner/name" in lower
 * case. The address may end with "/", as a browser often shows it.
 */
export function checkRepo(text: string): string {
  const given = text.trim().toLowerCase();
  const path = given.startsWith(GITHUB) ? given.slice(GITHUB.length).replace(/\/$/, "").replace(/\.git$/, "") : given;
  const [owner = "", name = "", ...rest] = path.split("/");
  if (rest.length > 0 || !OWNER.test(owner) || !NAME.test(name)) throw new Invalid(notARepo(text));
  return `${owner}/${name}`;
}

/** The repositories of one project: each one valid, none twice, no two with the same name. */
export function checkRepos(list: string[]): string[] {
  const repos = list.map(checkRepo);
  for (const [i, repo] of repos.entries()) {
    const earlier = repos.slice(0, i);
    if (earlier.includes(repo)) throw new Invalid(twice(repo));
    const clash = earlier.find((other) => nameOf(other) === nameOf(repo));
    if (clash) throw new Invalid(sameName(clash, repo));
  }
  return repos;
}
