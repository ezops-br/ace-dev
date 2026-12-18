import type { Pool } from "pg";
import type { GitHubStore } from "../application/ports.js";
import type { Account } from "../domain/author.js";

// The ids are GitHub's, kept as bigint. pg gives a bigint as text, so each one is read with Number().

const ACCOUNT = `github_user_id AS "githubUserId", login`;

const account = (row: Account | undefined): Account | null => row ? { ...row, githubUserId: Number(row.githubUserId) } : null;

export function postgresGitHubStore(pool: Pool): GitHubStore {
  return {
    async link(workspaceId, { id, account }) {
      for (;;) {
        // Never DO UPDATE: an installation of another workspace is never moved.
        const added = await pool.query(
          `INSERT INTO github_installations (installation_id, workspace_id, account_login) VALUES ($1, $2, $3)
           ON CONFLICT (installation_id) DO NOTHING`,
          [id, workspaceId, account],
        );
        if (added.rowCount) return "added";
        const { rows } = await pool.query<{ workspaceId: number }>(
          `SELECT workspace_id AS "workspaceId" FROM github_installations WHERE installation_id = $1`,
          [id],
        );
        if (rows[0]) return rows[0].workspaceId === workspaceId ? "here" : "elsewhere";
        // Disconnected between the two statements: try again.
      }
    },

    async list(workspaceId) {
      const { rows } = await pool.query(
        `SELECT installation_id AS id, account_login AS account, created_at AS "connectedAt"
         FROM github_installations WHERE workspace_id = $1 ORDER BY created_at, installation_id`,
        [workspaceId],
      );
      return rows.map((row) => ({ ...row, id: Number(row.id) }));
    },

    async unlink(workspaceId, installationId) {
      const gone = await pool.query("DELETE FROM github_installations WHERE workspace_id = $1 AND installation_id = $2", [
        workspaceId,
        installationId,
      ]);
      return (gone.rowCount ?? 0) > 0;
    },

    async setAccount(userId, user) {
      await pool.query(
        `INSERT INTO github_accounts (user_id, github_user_id, login) VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET github_user_id = EXCLUDED.github_user_id, login = EXCLUDED.login, linked_at = now()`,
        [userId, user.id, user.login],
      );
    },

    async account(userId) {
      const { rows } = await pool.query<Account>(`SELECT ${ACCOUNT} FROM github_accounts WHERE user_id = $1`, [userId]);
      return account(rows[0]);
    },

    async unlinkAccount(userId) {
      await pool.query("DELETE FROM github_accounts WHERE user_id = $1", [userId]);
    },

    async linkedTo(githubUserId) {
      const { rows } = await pool.query<{ user_id: number }>(
        "SELECT user_id FROM github_accounts WHERE github_user_id = $1 ORDER BY user_id",
        [githubUserId],
      );
      return rows.map((row) => row.user_id);
    },
  };
}
