import { randomBytes } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { McpConfigs, McpServer } from "../application/ports.js";
import { type CodexProfile, codexProfile, isPrivateBase, leftoverProfiles, profileFile } from "../domain/codex.js";
import { alive } from "./git-checkouts.js";

/** A TOML basic string: `\`, `"` and every control character escaped, so no value can change the file's shape. */
function tomlString(text: string): string {
  const escaped = text.replace(/[\\"\u0000-\u001f\u007f]/g, (sign) =>
    sign === "\\" || sign === '"' ? `\\${sign}` : `\\u${sign.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `"${escaped}"`;
}

/** The profile as TOML. Server names follow the identity rule (lowercase letters, digits, - and _), so they are bare keys. */
function tomlOf(profile: CodexProfile): string {
  const lines = [
    `sandbox_mode = ${tomlString(profile.sandbox_mode)}`,
    `approval_policy = ${tomlString(profile.approval_policy)}`,
    "",
    "[sandbox_workspace_write]",
    `network_access = ${profile.sandbox_workspace_write.network_access}`,
    "",
    "[features]",
    `apps = ${profile.features.apps}`,
  ];
  for (const [name, server] of Object.entries(profile.mcp_servers)) {
    lines.push("", `[mcp_servers.${name}]`, `url = ${tomlString(server.url)}`);
    if (server.http_headers) lines.push(`http_headers = { Authorization = ${tomlString(server.http_headers.Authorization)} }`);
  }
  return `${lines.join("\n")}\n`;
}

/** True when the base is private: a real folder of this user that no other user can enter. False when it is not there. */
async function isPrivate(base: string): Promise<boolean> {
  const stat = await lstat(base).catch(() => null);
  return stat !== null &&
    isPrivateBase({ folder: stat.isDirectory(), link: stat.isSymbolicLink(), uid: stat.uid, mode: stat.mode }, process.getuid?.() ?? -1);
}

/**
 * The MCP config of a run. Claude Code: a JSON file in a new folder under the system temp folder.
 * Codex: a profile file in its private base `codex.base`, beside the login and the profiles of
 * other runs. Only their user can read them. `codex.pid`: this daemon's process id, in the name of
 * its profiles.
 */
export function tempMcpConfigs(aceUrl: string, codex: { base: string; pid: number }): McpConfigs {
  async function writeProfile(token: string, servers: McpServer[]): Promise<string> {
    // A server name the rule refuses stops here, before any file.
    const text = tomlOf(codexProfile(aceUrl, token, servers));
    // The base is made the first time, mode 0700 under ~/.ace. One that is a link, of another user
    // or open to others is never written to.
    await mkdir(dirname(codex.base), { recursive: true, mode: 0o700 });
    await mkdir(codex.base, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!(await isPrivate(codex.base))) throw new Error("The Codex base is not private.");
    const path = join(codex.base, profileFile(codex.pid, randomBytes(6).toString("hex")));
    try {
      // wx: never over a file that is there.
      await writeFile(path, text, { flag: "wx", mode: 0o600 });
      return path;
    } catch (error) {
      // A part written is this run's own file. A file that was there (EEXIST) is not.
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") await rm(path, { force: true });
      throw error;
    }
  }

  return {
    async write(engine, token, servers) {
      if (engine === "codex") return writeProfile(token, servers);
      const http = (url: string, authorization: string | null) =>
        authorization === null ? { type: "http", url } : { type: "http", url, headers: { Authorization: authorization } };
      // ACE's own server last: no server of the agent can take its place.
      const config = {
        mcpServers: {
          ...Object.fromEntries(servers.map((server) => [server.name, http(server.url, server.authorization)])),
          ace: http(`${aceUrl}/mcp`, `Bearer ${token}`),
        },
      };
      // mkdtemp makes the folder with mode 0700.
      const folder = await mkdtemp(join(tmpdir(), "ace-run-"));
      const path = join(folder, "mcp.json");
      try {
        await writeFile(path, JSON.stringify(config), { mode: 0o600 });
        return path;
      } catch (error) {
        await rm(folder, { recursive: true, force: true });
        throw error;
      }
    },

    async remove(path) {
      // A Codex profile: that file only. The base keeps the login and the profiles of other runs.
      if (dirname(path) === codex.base) await rm(path, { force: true });
      else await rm(dirname(path), { recursive: true, force: true });
    },

    async removeLeftovers() {
      // Only in a private base, never through a link. A base that is not there is not made.
      if (!(await isPrivate(codex.base))) return;
      const entries = await readdir(codex.base, { withFileTypes: true }).catch(() => []);
      // Regular files only: a link or a folder with the same name stays.
      const files = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
      for (const name of leftoverProfiles(files, codex.pid, alive)) await rm(join(codex.base, name), { force: true });
    },
  };
}
