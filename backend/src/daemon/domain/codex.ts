import { ACE_SERVER, type RunMcpServer, checkServerName } from "../../identity/domain/mcp-server.js";
import { leftovers } from "./checkout.js";

// Codex runs: one private base for the check and the runs (CODEX_HOME), a profile file for each
// run in it, and what the base may hold. Codex reads its base and the profile; the facts below are
// those of Codex 0.174.

/**
 * The Codex CLI versions qualified for runs. None yet, so Codex is never ready and no Codex run
 * starts. A version comes here only after the live checks of gate R1 pass on it: the sandbox,
 * approval and network values the run really has (no offline command shows them for a signed-in
 * base), the built-in tools and where their work goes, the files Codex adds to its base, the policy
 * of the cloud account, and no run token left in the base after the run.
 */
export const QUALIFIED_CODEX_VERSIONS: readonly string[] = [];

/** True when `codex --version` printed a version in `qualified` ("codex-cli 0.174.0"). */
export function isQualified(versionOutput: string, qualified: readonly string[]): boolean {
  const version = /^codex-cli (\S+)$/m.exec(versionOutput)?.[1];
  return version !== undefined && qualified.includes(version);
}

/** A server in a profile: its address and, when it has a token, its Authorization header. Never a command. */
export type CodexServer = { url: string; http_headers?: { Authorization: string } };

/** The profile of a run, as Codex reads it. */
export type CodexProfile = {
  sandbox_mode: "workspace-write";
  approval_policy: "on-request";
  sandbox_workspace_write: { network_access: false };
  features: { apps: false };
  mcp_servers: Record<string, CodexServer>;
};

/**
 * The profile of a run. It sets the safety values itself, never leaving them to a default: the
 * agent writes only in its folder, asks before anything else, and has no network. The apps of the
 * account are off. Each server gets only its address and its Authorization header. The servers of
 * the agent keep the name rule of identity, checked again here; ACE's own server comes last and is
 * the only one named `ace`. A name the rule refuses throws: the run never starts.
 */
export function codexProfile(aceUrl: string, token: string, servers: RunMcpServer[]): CodexProfile {
  const server = (url: string, authorization: string | null): CodexServer =>
    authorization === null ? { url } : { url, http_headers: { Authorization: authorization } };
  const taken: string[] = [];
  for (const { name } of servers) {
    if (checkServerName(name, taken) !== name) throw new Error("A server name of the agent is not valid.");
    taken.push(name);
  }
  return {
    sandbox_mode: "workspace-write",
    approval_policy: "on-request",
    sandbox_workspace_write: { network_access: false },
    features: { apps: false },
    mcp_servers: Object.fromEntries([
      ...servers.map((one) => [one.name, server(one.url, one.authorization)] as const),
      [ACE_SERVER, server(`${aceUrl}/mcp`, `Bearer ${token}`)],
    ]),
  };
}

/** A profile file of this daemon: `ace-run-<daemon pid>-<random>.config.toml`. */
const PROFILE = /^ace-run-(\d+)-[0-9a-f]+\.config\.toml$/;
const SUFFIX = ".config.toml";
/** A profile file of ACE, from this daemon or another one. */
const isProfileFile = (name: string) => name.startsWith("ace-run-") && name.endsWith(SUFFIX);

export function profileFile(pid: number, random: string): string {
  return `ace-run-${pid}-${random}${SUFFIX}`;
}

/** The name Codex takes with `--profile` for a profile file of this daemon. Null for any other file. */
export function profileNameOf(file: string): string | null {
  return PROFILE.test(file) ? file.slice(0, -SUFFIX.length) : null;
}

/**
 * The profile files in the base that a daemon removes when it starts: every `ace-run-*.config.toml`
 * but those of another daemon still alive, as for run folders (checkout.ts). A crash leaves them,
 * with a token ACE has revoked since.
 */
export function leftoverProfiles(names: string[], self: number, alive: (pid: number) => boolean): string[] {
  return names.filter((name) => {
    if (!isProfileFile(name)) return false;
    const pid = PROFILE.exec(name)?.[1];
    return pid === undefined || leftovers([pid], self, alive).length > 0;
  });
}

/** What lstat says of the base. */
export type BaseStat = { folder: boolean; link: boolean; uid: number; mode: number };

/** The base is private: a real folder, not a link, of this user, that no other user can read or enter. */
export function isPrivateBase(base: BaseStat, uid: number): boolean {
  return base.folder && !base.link && base.uid === uid && (base.mode & 0o077) === 0;
}

/** An entry at the top of the base. */
export type BaseEntry = { name: string; kind: "file" | "folder" | "other" };

/**
 * What Codex 0.174 makes in an empty base with offline commands, and the login. mcp-oauth-locks
 * comes with a server that has no token.
 */
const CODEX_FILES = ["auth.json", "installation_id", ".sandbox_migration"];
const CODEX_FOLDERS = ["shell_snapshots", "tmp", "mcp-oauth-locks"];

/**
 * The entries of the base that Codex may load and ACE did not check: Codex loads more than the
 * profile from its base (config.toml, AGENTS.md, skills, prompts, rules, hooks, plugins...). The
 * base may hold only Codex's own files, its system skills (a real folder, never a link), an empty
 * config.toml and the profiles of ACE. `skills`: the entries in the skills folder. `config`: the
 * text of config.toml.
 */
export function unexpectedInBase(entries: BaseEntry[], skills: BaseEntry[], config: string | null): string[] {
  const systemSkills = skills.every((skill) => skill.name === ".system" && skill.kind === "folder");
  const expected = ({ name, kind }: BaseEntry) =>
    kind === "file"
      ? CODEX_FILES.includes(name) || (name === "config.toml" && config?.trim() === "") || isProfileFile(name)
      : kind === "folder" && (CODEX_FOLDERS.includes(name) || (name === "skills" && systemSkills));
  return entries.filter((entry) => !expected(entry)).map((entry) => entry.name);
}

/**
 * Where a policy an admin set on this computer is kept. The strings of the Codex 0.174 binary name
 * the files under /etc/codex, and on macOS the preference domain com.openai.codex (config_toml_base64,
 * requirements_toml_base64); macOS keeps managed preferences in /Library/Managed Preferences. Codex
 * is ready only when none of them is there. A policy of the cloud account can not be seen offline.
 */
export function managedCodexFiles(user: string): string[] {
  return [
    "/etc/codex/config.toml",
    "/etc/codex/managed_config.toml",
    "/etc/codex/requirements.toml",
    "/Library/Managed Preferences/com.openai.codex.plist",
    `/Library/Managed Preferences/${user}/com.openai.codex.plist`,
  ];
}

/**
 * True when the error lstat gave for a policy file says it is not there: no such file (ENOENT), or
 * a file on the way (ENOTDIR). Any other error, such as no access, may hide a policy.
 */
export function isAbsent(errorCode: string | undefined): boolean {
  return errorCode === "ENOENT" || errorCode === "ENOTDIR";
}

/**
 * The environment of a Codex check command: HOME, PATH and the base as CODEX_HOME. No other
 * variable of the daemon (a provider key, a setting) can make the check see what a run would not:
 * hc gives a run its own environment, not the daemon's.
 */
export function checkEnv(env: Record<string, string | undefined>, base: string): Record<string, string | undefined> {
  return { HOME: env.HOME, PATH: env.PATH, CODEX_HOME: base };
}

/**
 * True when `codex mcp list --json` lists ACE's server and no other. Only the names are read: the
 * list also shows each server's headers.
 */
export function onlyAce(listOutput: string): boolean {
  let listed: unknown;
  try {
    listed = JSON.parse(listOutput);
  } catch {
    return false;
  }
  return Array.isArray(listed) && listed.length === 1 && (listed[0] as { name?: unknown } | null)?.name === ACE_SERVER;
}
