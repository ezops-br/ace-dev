import { execFile } from "node:child_process";
import { basename, dirname } from "node:path";
import type { Terminals } from "../application/ports.js";
import { profileNameOf } from "../domain/codex.js";

type HcResult = { ok: true; value: any } | { ok: false; kind: string; message: string };

/** Runs one hc command with --json. hc prints the answer on stdout, or an error as JSON on stderr. */
function callHc(binary: string, command: string, args: string[]): Promise<HcResult> {
  return new Promise((resolve, reject) => {
    // --json comes first: what follows "--" in `args` belongs to the program that hc starts.
    execFile(binary, [command, "--json", ...args], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error === null) return resolve({ ok: true, value: JSON.parse(stdout) });
      // "hc" itself did not start, for example it is not installed.
      if (typeof error.code !== "number") return reject(error);
      let failure: { kind?: string; message?: string } = {};
      try {
        failure = JSON.parse(stderr).error ?? {};
      } catch {
        // Not JSON: keep the text.
      }
      resolve({ ok: false, kind: failure.kind ?? "unknown", message: failure.message ?? stderr.trim() });
    });
  });
}

const GONE = "not_found";

/**
 * Codex with the profile of the run, from the private base `codexBase`. hc does not pass the
 * caller's environment on, so CODEX_HOME goes through env(1). The token is in the profile, never here.
 */
function codexProgram(codexBase: string, profile: string, message: string): string[] {
  const name = profileNameOf(basename(profile));
  if (dirname(profile) !== codexBase || name === null) throw new Error("The Codex profile is not in the private base.");
  return ["/usr/bin/env", `CODEX_HOME=${codexBase}`, "codex", "--no-daemon", "--profile", name, message];
}

/**
 * Terminals from Herdr's core, through the hc command line. The agent is Claude Code or Codex.
 * `codexBase`: the private Codex base, the same the engine check uses.
 */
export function hcTerminals(binary: string, codexBase: string): Terminals {
  const hc = (command: string, args: string[]) => callHc(binary, command, args);
  return {
    // Codex is ready only with a qualified version (domain/codex.ts): until then no Codex run comes.
    engines: ["claude", "codex"],
    installed: () =>
      new Promise((resolve) => execFile(binary, ["--version"], (error) => resolve(error === null))),

    async start({ engine, name, label, folder, mcpConfig, message }) {
      // The caller's environment is not passed on by hc, so the token travels in the config file.
      const program = engine === "claude"
        ? ["claude", "--mcp-config", mcpConfig, "--strict-mcp-config", message]
        : codexProgram(codexBase, mcpConfig, message);
      const started = await hc("run", ["--bg", "--no-notify", "--name", name, "--label", label, "--cwd", folder, "--", ...program]);
      if (!started.ok) throw new Error(started.message);
      const address: unknown = started.value?.address;
      if (typeof address !== "string" || address === "") throw new Error("hc gave no address for the terminal.");
      return address;
    },

    async look(address) {
      const got = await hc("get", [address]);
      if (!got.ok) {
        if (got.kind === GONE) return { ended: true, ending: "it is not there", status: null, turn: 0, question: null };
        throw new Error(got.message);
      }
      const t = got.value;
      const ended = t.state !== "live";
      // "hc wait" exits 0 even on failure, so the end is read from these fields.
      const ending = [
        t.reason,
        t.exit_code === null ? null : `exit code ${t.exit_code}`,
        t.signal === null ? null : `signal ${t.signal}`,
      ].filter((part) => part !== null && part !== undefined);
      return {
        ended,
        ending: ended ? ending.join(", ") : null,
        status: t.status?.state ?? null,
        turn: t.turn ?? 0,
        // A kind alone ("permission") is no question: the card shows the screen, with its choices.
        question: t.status?.state === "blocked" && t.status.msg ? [t.status.kind, t.status.msg].filter(Boolean).join(": ") : null,
      };
    },

    async screen(address) {
      // The screen only: hc keeps about 1,000 lines of history, and only the end is used.
      const read = await hc("read", [address]);
      return read.ok ? String(read.value.text ?? "") : "";
    },

    async press(address, keys) {
      // "hc send" is refused on a blocked terminal. "hc keys" is not.
      const pressed = await hc("keys", [address, ...keys]);
      if (!pressed.ok) throw new Error(pressed.message);
    },

    async stop(address) {
      const killed = await hc("kill", [address]);
      if (!killed.ok && killed.kind !== GONE) throw new Error(killed.message);
    },

    async entry(address) {
      const got = await hc("get", [address]);
      if (!got.ok) {
        if (got.kind === GONE) return null;
        throw new Error(got.message);
      }
      return { name: got.value.name ?? null, labels: got.value.labels ?? {}, ended: got.value.state !== "live" };
    },

    async remove(address) {
      // "hc rm" refuses a live terminal ("live"): that one stays.
      const removed = await hc("rm", [address]);
      if (!removed.ok && removed.kind !== GONE) throw new Error(removed.message);
    },
  };
}
