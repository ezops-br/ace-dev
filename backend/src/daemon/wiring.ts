import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { gitCheckouts } from "./adapters/git-checkouts.js";
import { claudePlanning } from "./adapters/claude-planning.js";
import { localEngineChecks } from "./adapters/engine-checks.js";
import { hcTerminals } from "./adapters/hc-terminals.js";
import { httpAce } from "./adapters/http-ace.js";
import { tempMcpConfigs } from "./adapters/temp-mcp-configs.js";
import { daemon } from "./application/daemon.js";
import { planningWorker } from "./application/planning.js";
import type { Clock } from "./application/ports.js";
import { QUALIFIED_CODEX_VERSIONS, managedCodexFiles } from "./domain/codex.js";
import { USAGE, daemonCommand, firstMessage, settings } from "./entrypoints/cli.js";
import { planningPrompt } from "./entrypoints/planning-prompt.js";

const POLL_MS = 3000;

/** The tokens, credentials and provider keys set in this env. In a cloud sandbox ACE set them all; on a laptop, those the dev set. */
export function envSecrets(env: NodeJS.ProcessEnv): string[] {
  return [
    env.GH_TOKEN,
    env.CLAUDE_CODE_OAUTH_TOKEN,
    env.ANTHROPIC_AUTH_TOKEN,
    env.ANTHROPIC_API_KEY,
    env.OPENAI_API_KEY,
    env.CODEX_API_KEY,
    env.AWS_ACCESS_KEY_ID,
    env.AWS_SECRET_ACCESS_KEY,
    env.AWS_SESSION_TOKEN,
  ].filter((secret) => secret !== undefined);
}

/**
 * The engine adapters of this computer. Codex uses one private base, ~/.ace/codex, for its check,
 * the profile of each run and its launch. No Codex version is qualified yet (domain/codex.ts), so
 * Codex is not ready here and no Codex run starts.
 */
export function engineAdapters(aceUrl: string, core: string, home = homedir(), user = userInfo().username) {
  const base = join(home, ".ace", "codex");
  const configs = tempMcpConfigs(aceUrl, { base, pid: process.pid });
  const checks = localEngineChecks(
    { base, qualified: QUALIFIED_CODEX_VERSIONS, managed: managedCodexFiles(user), profiles: configs },
    { core, home },
  );
  return { terminals: hcTerminals(core, base), configs, checks };
}

/** The daemon on this computer: ACE over HTTP, run folders under ~/.ace, agents in hc terminals. Returns the exit code. */
export async function daemonOnHc(set = settings(process.env), core = "hc"): Promise<number> {
  const log = (line: string) => console.log(line);
  if (set === null) {
    log(USAGE);
    return 1;
  }
  const secrets = [set.token, ...envSecrets(process.env)];
  const ace = httpAce(set.aceUrl, set.token);
  const clock: Clock = { now: Date.now, sleep: (ms, signal) => sleep(ms, undefined, { signal }) };
  const attachCommand = core === "hc" ? "hc attach" : process.platform === "win32"
    ? `& '${core.replace(/['\u2018-\u201b]/g, "$&$&")}' attach`
    : `'${core.replaceAll("'", "'\\''")}' attach`;
  const engines = engineAdapters(set.aceUrl, core);
  const use = daemon(
    ace,
    engines.terminals,
    gitCheckouts(join(homedir(), ".ace"), process.pid, log),
    engines.configs,
    engines.checks,
    clock,
    { pollMs: POLL_MS, firstMessage, secrets, log, attachCommand },
    planningWorker(ace, claudePlanning(process.env, userInfo(), planningPrompt), clock, log),
  );
  // Ctrl+C under npm gives node two SIGINTs: the terminal's and the one npm passes on. Only the
  // first one stops the daemon; the next ones do nothing, so none ends the process before the
  // daemon has failed its run and removed its folder.
  let interrupted = false;
  const onInterrupt = (stop: () => void) => {
    const interrupt = () => {
      if (!interrupted) stop();
      interrupted = true;
    };
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", interrupt);
  };
  return daemonCommand(use, onInterrupt, log);
}
