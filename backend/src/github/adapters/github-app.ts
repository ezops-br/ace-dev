import { type KeyObject, createPrivateKey, sign } from "node:crypto";
import type { Log } from "../../log/domain/line.js";
import type { GitHubApp } from "../application/ports.js";
import { workflowResult, type Workflow } from "../domain/workflow.js";
import { REVIEW_STATES, type ReviewAnswer } from "../domain/review.js";
import { GitHubDown } from "../domain/access.js";
import type { AppSettings } from "../domain/settings.js";

// GitHub over its REST API, with plain fetch: a few calls, so no SDK.

const WEB = "https://github.com";
const API = "https://api.github.com";
const TIMEOUT_MS = 15_000;

/** The App's private key, or null when the text is not an RSA private key in PEM form. */
export function readPrivateKey(pem: string): KeyObject | null {
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === "rsa" ? key : null;
  } catch {
    return null;
  }
}

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * A JWT of the App, RS256, valid for 9 minutes (GitHub takes 10 at most). Its `iss` is the Client
 * ID, which GitHub accepts in place of the App ID. It starts 60 seconds back, for a clock that runs
 * a little ahead of GitHub's.
 */
export function appJwt(clientId: string, key: KeyObject, now: Date): string {
  const seconds = Math.floor(now.getTime() / 1000);
  const signed = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url({ iat: seconds - 60, exp: seconds + 9 * 60, iss: clientId })}`;
  return `${signed}.${sign("sha256", Buffer.from(signed), key).toString("base64url")}`;
}

/** What was asked, for the log: the method and the path, never the query string. */
const asked = (method: string, url: string) => `${method} ${new URL(url).pathname}`;

/** Each call writes a line to `log`. */
export function githubApp(settings: Omit<AppSettings, "privateKey"> & { key: KeyObject }, log: Log): GitHubApp {
  /** One call. The status and the JSON body (null when it is not JSON). No answer at all is `GitHubDown`. */
  async function call(url: string, init: { method?: string; headers: Record<string, string>; body?: unknown }) {
    const method = init.method ?? "GET";
    const response = await log
      .call(
        "github",
        asked(method, url),
        () =>
          fetch(url, {
            method,
            headers: { "user-agent": "ACE", "content-type": "application/json", ...init.headers },
            body: init.body === undefined ? undefined : JSON.stringify(init.body),
            signal: AbortSignal.timeout(TIMEOUT_MS),
          }),
        (answer) => answer.status,
      )
      .catch(() => {
        throw new GitHubDown(null);
      });
    const body = await response.json().catch(() => null) as any;
    if (response.status === 429 || (response.status === 403 && (response.headers.has("retry-after") ||
      response.headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(body?.message ?? "")))) {
      const delay = Number(response.headers.get("retry-after")) * 1000;
      const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000 - Date.now();
      return { status: response.status, body, retryAfterMs: Math.max(60_000, delay || 0, reset || 0) };
    }
    return { status: response.status, body };
  }

  /** A REST API call with a token: a user token, an installation token, or the App's JWT. */
  const api = (path: string, token: string, init: { method?: string; body?: unknown } = {}) =>
    call(`${API}${path}`, {
      ...init,
      headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", authorization: `Bearer ${token}` },
    });

  /** The body of an answer with this status. Any other status is `GitHubDown`. */
  function expect(answer: { status: number; body: any; retryAfterMs?: number }, status: number) {
    if (answer.status !== status) throw new GitHubDown(answer.status, answer.retryAfterMs);
    if (!answer.body) throw new GitHubDown(null);
    return answer.body;
  }

  const jwt = () => appJwt(settings.clientId, settings.key, new Date());

  return {
    // No redirect_uri: GitHub uses the App's callback URL.
    authorizeUrl: (state) => `${WEB}/login/oauth/authorize?${new URLSearchParams({ client_id: settings.clientId, state })}`,

    installUrl: () => `${WEB}/apps/${settings.slug}/installations/new`,

    async whoAuthorized(code) {
      const traded = expect(
        await call(`${WEB}/login/oauth/access_token`, {
          method: "POST",
          headers: { accept: "application/json" },
          body: { client_id: settings.clientId, client_secret: settings.clientSecret, code },
        }),
        200,
      );
      // An expired, used or wrong code. Any other error is the server's: its Client ID or secret.
      if (traded?.error === "bad_verification_code") return null;
      if (typeof traded?.access_token !== "string") throw new Error(`GitHub refused the sign-in: ${traded?.error ?? "no token"}.`);
      // The user token lives only in this call. The refresh token is never read.
      const token: string = traded.access_token;
      const user = expect(await api("/user", token), 200);
      const listed = expect(await api("/user/installations?per_page=100", token), 200);
      return {
        user: { id: user.id, login: user.login },
        installations: listed.installations.map((installation: any) => ({ id: installation.id, account: installation.account.login })),
      };
    },

    async whoSignsIn(code) {
      const traded = expect(
        await call(`${WEB}/login/oauth/access_token`, {
          method: "POST",
          headers: { accept: "application/json" },
          body: { client_id: settings.clientId, client_secret: settings.clientSecret, code },
        }),
        200,
      );
      // As in whoAuthorized: an expired, used or wrong code. Any other error is the server's.
      if (traded?.error === "bad_verification_code") return null;
      if (typeof traded?.access_token !== "string") throw new Error(`GitHub refused the sign-in: ${traded?.error ?? "no token"}.`);
      // The user token lives only in this call.
      const token: string = traded.access_token;
      const user = expect(await api("/user", token), 200);
      // With no "Email addresses" permission the App gets no emails: GitHub lists 403 and 404 for it.
      const emails = await api("/user/emails?per_page=100", token);
      const listed = emails.status === 403 || emails.status === 404 ? [] : expect(emails, 200);
      return {
        id: user.id,
        login: user.login,
        name: typeof user.name === "string" ? user.name : null,
        emails: listed.map((one: any) => ({ email: one.email, primary: one.primary === true, verified: one.verified === true })),
      };
    },

    async installationOf(repo) {
      const answer = await api(`/repos/${repo}/installation`, jwt());
      if (answer.status === 404) return null;
      const installation = expect(answer, 200);
      if (!Number.isSafeInteger(installation?.id)) throw new GitHubDown(null);
      return { id: installation.id, actions: ["read", "write"].includes(installation.permissions?.actions) };
    },

    async token(installationId, names, permissions) {
      const answer = await api(`/app/installations/${installationId}/access_tokens`, jwt(), {
        method: "POST",
        body: { repositories: names, permissions },
      });
      if (answer.status === 404) return null;
      const token = expect(answer, 201).token;
      if (typeof token !== "string" || !token) throw new GitHubDown(null);
      return token;
    },

    async pull(token, repo, number) {
      const answer = await api(`/repos/${repo}/pulls/${number}`, token);
      if (answer.status === 404) return null;
      const { state, draft, merged_at, merge_commit_sha, mergeable, base, title, head } = expect(answer, 200);
      if (!["open", "closed"].includes(state) || !(merged_at === null || typeof merged_at === "string")) throw new GitHubDown(null);
      const merge = merged_at && typeof merge_commit_sha === "string" && /^[0-9a-f]{40}$/i.test(merge_commit_sha) ? { mergeSha: merge_commit_sha } : {};
      // The review fields are optional. An answer with only the old fields still serves the PR state
      // (step 27) and the merge workflows (step 29); only step 31's review line is left out. GitHub
      // answers mergeable: null while it computes the conflicts.
      const review = typeof base?.ref === "string" && base.ref.trim() &&
        (mergeable === null || typeof mergeable === "boolean")
        ? { base: base.ref, mergeable: mergeable === true ? true : mergeable === false ? false : null }
        : {};
      return { state, draft: draft === true, merged: merged_at != null, ...merge, ...review,
        ...(typeof title === "string" ? { title } : {}), ...(typeof head?.sha === "string" ? { headSha: head.sha } : {}) };
    },

    async reviews(token, repo, number) {
      const found: ReviewAnswer[] = [];
      for (let page = 1; page <= 10; page++) {
        const answers = expect(await api(`/repos/${repo}/pulls/${number}/reviews?per_page=100&page=${page}`, token), 200);
        if (!Array.isArray(answers)) throw new GitHubDown(null);
        for (const review of answers) {
          if (!review || !Number.isSafeInteger(review.id) || review.id <= 0 ||
            typeof review.user?.login !== "string" || !review.user.login ||
            !(REVIEW_STATES as readonly string[]).includes(review.state)) throw new GitHubDown(null);
          found.push({ login: review.user.login, state: review.state });
        }
        if (answers.length !== 100) return found;
      }
      throw new GitHubDown(null);
    },

    async latestDeployment(token, repo) {
      const path = "/repos/" + repo + "/deployments";
      const items = expect(await api(path + "?per_page=1", token), 200);
      if (!Array.isArray(items)) throw new GitHubDown(null);
      if (!items.length) return null;
      const item = items[0];
      if (!Number.isSafeInteger(item?.id) || item.id <= 0 ||
          ![item.environment,item.ref,item.sha,item.created_at].every(v => typeof v === "string" && v.length > 0))
        throw new GitHubDown(null);
      const statuses = expect(await api(path + "/" + item.id + "/statuses?per_page=1", token), 200);
      if (!Array.isArray(statuses)) throw new GitHubDown(null);
      const status = statuses[0];
      if (statuses.length && (!status || typeof status.state !== "string" || typeof status.created_at !== "string"))
        throw new GitHubDown(null);
      const logUrl = typeof status?.log_url === "string" && URL.parse(status.log_url)?.protocol === "https:" ? status.log_url : null;
      return { id:item.id, environment:item.environment, ref:item.ref, sha:item.sha, createdAt:item.created_at,
        status:status?.state ?? "No status reported", ...(status && {statusAt:status.created_at}), ...(logUrl && {logUrl}) };
    },

    async workflows(token, repo, sha) {
      const runs = new Map<number, Workflow>();
      for (let page = 1; page <= 10; page++) {
        const path = `/repos/${repo}/actions/runs?head_sha=${sha}&per_page=100&page=${page}`;
        const data = expect(await api(path, token), 200);
        if (!Array.isArray(data?.workflow_runs) || !Number.isSafeInteger(data.total_count) ||
          data.total_count < 0 || data.total_count > 1000) throw new GitHubDown(null);
        for (const run of data.workflow_runs) {
          const result = workflowResult(run?.status, run?.conclusion);
          if (!run || !Number.isSafeInteger(run.id) || run.id <= 0 || run.head_sha !== sha ||
            typeof run.name !== "string" || !run.name.trim() ||
            typeof run.html_url !== "string" || run.html_url.toLowerCase() !== `https://github.com/${repo}/actions/runs/${run.id}`) throw new GitHubDown(null);
          runs.set(run.id, { id: run.id, name: run.name, url: run.html_url, result });
        }
        if (runs.size === data.total_count) return [...runs.values()];
        if (data.workflow_runs.length !== 100) break;
      }
      throw new GitHubDown(null);
    },
  };
}
