import assert from "node:assert/strict";
import { test } from "node:test";
import { ENGINE_NAMES, OFFERED_ENGINES, engineReadiness, enginesLine } from "./engines.ts";

const when = (iso: string) => "at " + iso;
const check = (claude: "ready" | "signed_out", current: boolean) =>
  ({ claude, codex: "unknown", checkedAt: "T", current }) as const;

test("only Claude Code is offered until a daemon can start Codex", () => {
  assert.deepEqual(OFFERED_ENGINES, ["claude"]);
  assert.deepEqual(ENGINE_NAMES, { claude: "Claude Code", codex: "Codex" });
});

test("a computer's engine line says the last check, and whether it is current", () => {
  assert.equal(enginesLine({ lastSeenAt: "S", engines: check("ready", true) }, when), "Claude Code ready. Checked at T.");
  assert.equal(enginesLine({ lastSeenAt: "S", engines: check("signed_out", true) }, when), "Claude Code needs a sign-in. Checked at T.");
  assert.equal(
    enginesLine({ lastSeenAt: "S", engines: check("ready", false) }, when),
    "Claude Code ready at the last check, at T. It may have changed since.",
  );
});

test("a daemon that sends no check is not verified; one never seen says nothing", () => {
  assert.equal(enginesLine({ lastSeenAt: "S", engines: null }, when), "Engines not checked. Update the daemon on this computer.");
  assert.equal(enginesLine({ lastSeenAt: null, engines: null }, when), null);
});


test("settings and queued cards use the eligible computers and M3 freshness flags", () => {
  const checkedAt = "2026-12-07T18:00:00.000Z";
  const computer = {
    id: 1, name: "Laptop", createdAt: checkedAt, lastSeenAt: checkedAt, connected: true,
    engines: { claude: "ready", codex: "ready", checkedAt, current: true },
  } as const;
  const status = (claude: "missing" | "signed_out" | "unknown") => ({
    ...computer, engines: { ...computer.engines, claude },
  });
  const stale = { ...computer, engines: { ...computer.engines, current: false } };
  assert.match(engineReadiness("claude", [stale]).text, /Last checked/);
  assert.ok(engineReadiness("claude", [stale]).text.includes(new Date(checkedAt).toLocaleString()));
  assert.equal(engineReadiness("claude", [{ ...computer, connected: false }]).text, "Computer offline.");
  assert.equal(engineReadiness("claude", []).action, "Connect a computer");
  assert.equal(engineReadiness("claude", [{ ...computer, engines: null }]).action, "Check the computer");
  assert.equal(engineReadiness("claude", [status("signed_out")]).action, "Sign in to Claude Code");
  assert.equal(engineReadiness("claude", [status("missing")]).action, "Install Claude Code");
  assert.equal(engineReadiness("claude", [status("unknown")]).text, "Could not verify Claude Code.");
  assert.equal(engineReadiness("claude", [status("unknown"), stale, computer]).ready, true);
  assert.equal(engineReadiness("codex", [computer]).text, "Codex is unavailable.");
});
