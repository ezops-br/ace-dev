import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_ENGINE,
  ENGINE_CHECK_FRESH_SECONDS,
  ENGINE_CHECK_REFRESH_SECONDS,
  type EngineStatuses,
  checkOf,
  isCurrentCheck,
  readyEngines,
  replacesCheck,
} from "./engine.js";

const both: EngineStatuses = { claude: "ready", codex: "ready" };
const onlyCodex: EngineStatuses = { claude: "signed_out", codex: "ready" };
const none: EngineStatuses = { claude: "missing", codex: "unknown" };
const at = (seconds: number) => new Date(Date.UTC(2026, 11, 7, 12, 0, seconds));

test("Claude Code is the default engine", () => {
  assert.equal(DEFAULT_ENGINE, "claude");
});

test("a take may give a run of the engines the report says are ready", () => {
  assert.deepEqual(readyEngines({ statuses: both, checkedSecondsAgo: 0 }), ["claude", "codex"]);
  assert.deepEqual(readyEngines({ statuses: onlyCodex, checkedSecondsAgo: 3 }), ["codex"]);
});

test("a report with no ready engine, or an old check, gives no run", () => {
  assert.deepEqual(readyEngines({ statuses: none, checkedSecondsAgo: 0 }), []);
  assert.deepEqual(readyEngines({ statuses: both, checkedSecondsAgo: ENGINE_CHECK_FRESH_SECONDS + 1 }), []);
  assert.deepEqual(readyEngines({ statuses: both, checkedSecondsAgo: ENGINE_CHECK_FRESH_SECONDS }), ["claude", "codex"]);
});

test("an older daemon sends no report: it may take Claude Code runs only", () => {
  assert.deepEqual(readyEngines(null), ["claude"]);
});

test("the time of a check is moved back by its age, on the server's clock", () => {
  assert.deepEqual(checkOf({ statuses: both, checkedSecondsAgo: 12 }, at(30)), { statuses: both, checkedAt: at(18) });
});

test("a check is kept when it is the first, when a status changed, or when it is newer by the refresh time", () => {
  const kept = { statuses: both, checkedAt: at(10) };
  assert.equal(replacesCheck(null, kept), true);
  assert.equal(replacesCheck(kept, { statuses: onlyCodex, checkedAt: at(11) }), true);
  assert.equal(replacesCheck(kept, { statuses: both, checkedAt: at(10 + ENGINE_CHECK_REFRESH_SECONDS - 1) }), false);
  assert.equal(replacesCheck(kept, { statuses: both, checkedAt: at(10 + ENGINE_CHECK_REFRESH_SECONDS) }), true);
});

test("a cached check sent again is not stamped as new, and an older check never replaces a newer one", () => {
  const kept = { statuses: both, checkedAt: at(40) };
  // The same check, reported 20 s later with its age: the same time, so nothing is written.
  assert.equal(replacesCheck(kept, checkOf({ statuses: both, checkedSecondsAgo: 20 }, at(60))), false);
  assert.equal(replacesCheck(kept, { statuses: onlyCodex, checkedAt: at(39) }), false);
});

test("a check is current while the computer is connected and the check is fresh", () => {
  const check = { statuses: both, checkedAt: at(0) };
  assert.equal(isCurrentCheck(check, true, at(ENGINE_CHECK_FRESH_SECONDS)), true);
  // Busy: the daemon asks about its run but takes nothing, so the check gets old while it is connected.
  assert.equal(isCurrentCheck(check, true, at(45)), false);
  // A fresh check never hides a lost connection.
  assert.equal(isCurrentCheck(check, false, at(1)), false);
});
