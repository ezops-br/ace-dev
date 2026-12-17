import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  type AceState,
  AceUnreachable,
  ATTACH_WAIT,
  type Answer,
  ComputerRemoved,
  type Entry,
  type Terminal,
} from "../domain/run.js";
import { daemon } from "./daemon.js";
import { planningWorker } from "./planning.js";
import { planningClaim, PlanningError } from "../domain/planning.js";
import { setImmediate as flush } from "node:timers/promises";
import type { Engine, EngineReport, EngineStatuses } from "../../identity/domain/engine.js";
import type { TakenRun } from "./ports.js";

const TOKEN = "secret-run-token";
const working: Terminal = { ended: false, ending: null, status: "working", turn: 0, question: null };
const idle: Terminal = { ...working, status: "idle", turn: 1 };
const run7: TakenRun = { id: 7, cardId: 42, engine: "claude", token: TOKEN, repos: ["acme/api", "acme/web"], mcpServers: [] };
const NOT_GOT = "Could not get acme/web with the git login of this computer: remote: Repository not found.";

/**
 * A daemon on fake ports. `states` and `looks` are what ACE and the terminal answer, look after
 * look; the last one repeats. The daemon is stopped when no run is left to take, unless `onLook`
 * stops it first. Every call is kept in `events`, in order.
 */
function setup(script: {
  runs?: TakenRun[];
  states?: AceState[];
  looks?: Terminal[];
  /** What the screen shows, read after read; the last one repeats. */
  screens?: string[];
  /** What the owner answers in ACE, once a wait is reported. */
  answer?: Answer;
  installed?: boolean;
  /** Git can not get the second repository. */
  makeFails?: boolean;
  startFails?: boolean;
  startAddress?: string;
  cleanupFailure?: "config" | "checkout";
  /** The start sweep of Codex profiles fails, as an unlink in a base of mode 0500 does. */
  sweepFails?: boolean;
  /** How many takes find no run before the daemon is stopped. 0 when not given. */
  idleTakes?: number;
  /** What the checks of the engines find, check after check; the last one repeats. Both ready when not given. */
  statuses?: EngineStatuses[];
  terminalEngines?: Engine[];
  /** ACE answers 401 from this look on, or on the first take when it is 0. */
  removedAtLook?: number;
  /** The tokens the daemon knows from its env. */
  secrets?: string[];
  /**
   * What hc gives for the terminal at an address once the run is over. Not given: the finished
   * terminal of that run (name and label of its run). Null: not there.
   */
  entry?: (address: string) => Entry | null;
  /** "hc rm" fails. */
  removeFails?: boolean;
  /** Called at each look of a terminal. `owner` answers the wait ACE holds then, as on the card. */
  onLook?: (count: number, stop: () => void, owner: (answer: Answer) => void) => void;
  /**
   * Whether ACE does not answer this call: true, or "hang" for a call that never ends. The call is
   * named as in `events`: "failRunning", "take", "state 7", "wait 7", "fail 7". `stop` is Ctrl+C.
   */
  down?: (call: string, stop: () => void) => boolean | "hang";
}) {
  const events: string[] = [];
  const logs: string[] = [];
  const queue = [...(script.runs ?? [run7])];
  const states = [...(script.states ?? ["running"])];
  const looks = [...(script.looks ?? [working])];
  const screens = [...(script.screens ?? ["line one\nline two"])];
  const statuses = [...(script.statuses ?? [{ claude: "ready", codex: "ready" }])];
  let idle = script.idleTakes ?? 0;
  /** The engine report of each take, and each check: its engine and time. */
  const reports: EngineReport[] = [];
  const checks: string[] = [];
  let answer: Answer | null = null;
  /** ACE holds a wait. The owner can answer only then. */
  let held = false;
  const owner = (given: Answer) => void (held && (answer = given));
  let now = 0;
  let lookCount = 0;
  let asked = 0;
  const next = <T>(list: T[]): T => (list.length > 1 ? list.shift()! : list[0]!);
  /** A call ACE does not answer, when the script says so: it fails, or it never ends. */
  const answers = async (call: string) => {
    const no = script.down?.(call, () => d.stop());
    if (!no) return;
    events.push(`${call}: no answer at ${now / 1000} s`);
    if (no === "hang") await new Promise(() => {});
    throw new AceUnreachable(REFUSED);
  };

  const d = daemon(
    {
      failRunning: async () => (await answers("failRunning"), events.push("failRunning"), 2),
      take: async (report) => {
        reports.push(report);
        await answers("take");
        if (script.removedAtLook === 0) throw new ComputerRemoved();
        const run = queue.shift() ?? null;
        events.push(run ? `take ${run.id}` : "take none");
        if (!run && idle-- <= 0) d.stop();
        return run;
      },
      read: async (id) => {
        await answers(`state ${id}`);
        events.push(`state ${id}`);
        if (script.removedAtLook !== undefined && ++asked >= script.removedAtLook) throw new ComputerRemoved();
        return { state: next(states), answer };
      },
      // As ACE does: a report drops the answer before it, and the owner answers the new one.
      wait: async (id, shown) => {
        await answers(`wait ${id}`);
        events.push(`wait ${id}: ${shown === null ? "over" : JSON.stringify(shown)}`);
        held = shown !== null;
        answer = shown === null ? null : (script.answer ?? null);
        delete script.answer;
      },
      fail: async (id, message) => {
        await answers(`fail ${id}`);
        events.push(`fail ${id}: ${message}`);
      },
    },
    {
      engines: script.terminalEngines ?? ["claude"],
      installed: async () => script.installed ?? true,
      start: async (input) => {
        events.push(`start ${JSON.stringify(input)}`);
        if (script.startFails) throw new Error("spawn_failed");
        return script.startAddress ?? `t${input.label.split("=")[1]}`;
      },
      look: async (address) => {
        events.push(`look ${address}`);
        script.onLook?.(++lookCount, () => d.stop(), owner);
        return next(looks);
      },
      screen: async (address) => (events.push(`screen ${address}`), next(screens)),
      press: async (address, keys) => void events.push(`press ${address}: ${keys.join(" ")}`),
      stop: async (address) => void events.push(`stop ${address}`),
      entry: async (address) => {
        events.push(`entry ${address}`);
        const runId = address.slice(1);
        return script.entry ? script.entry(address) : { name: `ace-run-${runId}`, labels: { "ace.run": runId }, ended: true };
      },
      remove: async (address) => {
        events.push(`remove ${address}`);
        if (script.removeFails) throw new Error("hc rm failed");
      },
    },
    {
      removeLeftovers: async () => void events.push("removeLeftovers"),
      make: async (runId, engine, repos, branch) => {
        events.push(`make ${runId} ${engine} ${repos.join(",")} ${branch}`);
        if (script.makeFails) throw new Error(NOT_GOT);
        return `/runs/${runId}`;
      },
      remove: async (runId, repos) => {
        events.push(`remove folder ${runId} ${repos.join(",")}`);
        if (script.cleanupFailure === "checkout") throw new Error("checkout removal failed");
      },
    },
    {
      write: async (engine, token, servers) => {
        events.push(["write config", engine, ...servers.map((server) => server.name)].join(" "));
        return `/tmp/x/${token === TOKEN ? "mcp.json" : "wrong"}`;
      },
      remove: async (path) => {
        events.push(`remove ${path}`);
        if (script.cleanupFailure === "config") throw new Error("config removal failed");
      },
      removeLeftovers: async () => {
        events.push("removeLeftovers profiles");
        if (script.sweepFails) {
          throw Object.assign(new Error("EACCES: permission denied, unlink '/home/dev/.ace/codex/ace-run-1-aa.config.toml'"), { code: "EACCES" });
        }
      },
    },
    {
      check: async (engine) => {
        checks.push(`${engine} at ${now / 1000} s`);
        return (statuses.length > 1 ? statuses.shift()! : statuses[0]!)[engine];
      },
    },
    { now: () => now, sleep: async (ms) => void (now += ms) },
    {
      pollMs: 3000,
      firstMessage: (cardId, repos) => `card ${cardId}: ${repos.join(",")}`,
      secrets: script.secrets ?? [],
      log: (line) => logs.push(line),
    },
  );
  /** The events without the looks. */
  const steps = () => events.filter((event) => !/^(state|look) /.test(event));
  return { d, events, logs, steps, reports, checks };
}

const REFUSED = "no answer: connect ECONNREFUSED 127.0.0.1:3000";

test("a pre-card claim starts no card resources and an arriving card runs while the reply is pending", async () => {
  const events: string[] = [];
  const claim = planningClaim.parse({ id: 1, claimToken: "one-claim", kind: "chat", agent: { id: 3, name: "Mine" },
    turns: [{ role: "user", text: "Discuss a scope" }], brief: null, draft: null, revision: null, taskKey: null });
  const plan = planningWorker({
    takePlanning: async (available) => { events.push(`planning take ${available}`); return available ? claim : null; },
    renewPlanning: async () => "accepted",
    finishPlanning: async (_claim, result) => { events.push("reason" in result ? result.reason : "reply"); return "accepted"; },
  }, {
    available: async () => true,
    answer: async (_claim, signal) => {
      events.push("model");
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      throw new PlanningError("interrupted");
    },
  }, { now: Date.now, sleep: (_ms, signal) => new Promise((resolve) => signal!.addEventListener("abort", () => resolve(), { once: true })) },
  () => {});
  let polls = 0;
  const app = daemon({
    failRunning: async () => 0,
    take: async () => {
      events.push("card take");
      if (++polls === 2) return run7;
      if (polls === 3) app.stop();
      return null;
    },
    read: async () => ({ state: "completed", answer: null }), fail: async () => {}, wait: async () => {},
  }, {
    engines: ["claude"], installed: async () => true, start: async () => { events.push("card terminal"); return "t1"; },
    look: async () => working, screen: async () => "", press: async () => {}, stop: async () => {},
    entry: async () => null, remove: async () => {},
  }, {
    removeLeftovers: async () => {}, make: async () => { events.push("card checkout"); return "/card"; }, remove: async () => {},
  }, { write: async () => { events.push("card token"); return "/card/mcp"; }, remove: async () => {}, removeLeftovers: async () => {} },
  { check: async () => "ready" },
  { now: Date.now, sleep: async () => { await flush(); } },
  { pollMs: 3, firstMessage: () => "card", secrets: [], log: () => {} }, plan);
  assert.equal(await app.run(), "stopped");
  assert.deepEqual(events, ["card take", "planning take true", "model", "card take", "card checkout", "card token",
    "card terminal", "card take", "interrupted"]);
});

const MADE = "make 7 claude acme/api,acme/web ace/card-42";
const STARTED =
  'start {"engine":"claude","name":"ace-run-7","label":"ace.run=7","folder":"/runs/7","mcpConfig":"/tmp/x/mcp.json","message":"card 42: acme/api,acme/web"}';
/** What the daemon does up to the start of run 7's agent. */
const BEGIN = ["failRunning", "removeLeftovers", "removeLeftovers profiles", "take 7", MADE, "write config claude", STARTED];
const CLEANED = ["remove /tmp/x/mcp.json", "remove folder 7 acme/api,acme/web"];
/** The finished terminal of run 7 is found by its address, then removed. */
const REMOVED = ["entry t7", "remove t7"];

test("without the terminals program the daemon stops at once and asks ACE nothing", async () => {
  const { d, events } = setup({ installed: false });
  assert.equal(await d.run(), "no_terminals");
  assert.deepEqual(events, []);
});

test("start: fail the runs left running, remove the folders of daemons that are gone, take a run, make its folder on the card's branch, start the agent in it, remove the folder after the run", async () => {
  const { d, events, logs, steps } = setup({ states: ["running", "running", "completed"] });
  assert.equal(await d.run(), "stopped");
  assert.deepEqual(steps(), [...BEGIN, "stop t7", ...CLEANED, ...REMOVED, "take none"]);
  // Each look asks ACE first and the terminal second.
  assert.deepEqual(events.filter((event) => /^(state|look) /.test(event)).slice(0, 4), [
    "state 7",
    "look t7",
    "state 7",
    "look t7",
  ]);
  assert.ok(logs.includes("Run 7 started for card 42 in /runs/7. Watch it with: hc attach ace-run-7"));
  assert.ok(logs.includes("Run 7 is over in ACE: completed."));
  assert.equal(events.filter((event) => event.startsWith("fail ")).length, 0);
});

test("a failed sweep of Codex profiles at start logs one fixed line, and the daemon still takes and serves a Claude Code run", async () => {
  const { d, logs, steps } = setup({ sweepFails: true, states: ["running", "completed"] });
  assert.equal(await d.run(), "stopped");
  assert.deepEqual(steps(), [...BEGIN, "stop t7", ...CLEANED, ...REMOVED, "take none"]);
  assert.deepEqual(logs.slice(0, 3), [
    "Failed 2 run(s) left running by an earlier daemon.",
    "Could not remove the Codex profiles left by an earlier daemon. Going on.",
    "Asking ACE for runs.",
  ]);
  assert.ok(logs.includes("Run 7 is over in ACE: completed."));
  // The error of the file system is not logged: it names a file of the base.
  assert.equal(logs.some((line) => /EACCES|\.ace\/codex|ace-run-1-aa/.test(line)), false);
});

test("git can not get a repository: the run fails before any terminal starts, and its folder is removed", async () => {
  const { d, steps } = setup({ makeFails: true });
  await d.run();
  assert.deepEqual(steps(), [
    "failRunning",
    "removeLeftovers",
    "removeLeftovers profiles",
    "take 7",
    MADE,
    FAIL_REPORT,
    "remove folder 7 acme/api,acme/web",
    "take none",
  ]);
});

test("ACE says stopped: the terminal is stopped and nothing is reported as failed", async () => {
  const { d, events, logs, steps } = setup({ states: ["running", "stopped"] });
  await d.run();
  assert.deepEqual(steps().slice(BEGIN.length), ["stop t7", ...CLEANED, "take none"]);
  assert.ok(logs.includes("Run 7 is over in ACE: stopped."));
  assert.equal(events.filter((event) => event.startsWith("fail ")).length, 0);
});

// Engines: the daemon checks them while idle and sends the result with each take.

test("before a take the daemon checks the engines it can start and sends the result; it checks again only when the check is 15 s old", async () => {
  const { d, reports, checks } = setup({ runs: [], idleTakes: 6 });
  assert.equal(await d.run(), "stopped");
  // Codex can not be started by these terminals: it is never checked and is reported unknown.
  assert.deepEqual(checks, ["claude at 0 s", "claude at 15 s"]);
  assert.deepEqual(reports.map((report) => report.checkedSecondsAgo), [0, 3, 6, 9, 12, 0, 3]);
  for (const report of reports) assert.deepEqual(report.statuses, { claude: "ready", codex: "unknown" });
});

test("the checkout and both launch ports receive the captured engine when fixture terminals support a second engine", async () => {
  const { d, events } = setup({ runs: [{ ...run7, engine: "codex" }], terminalEngines: ["codex"], states: ["completed"] });
  assert.equal(await d.run(), "stopped");
  assert.ok(events.includes("make 7 codex acme/api,acme/web ace/card-42"));
  assert.ok(events.includes("write config codex"));
  const started = events.find(event => event.startsWith("start "));
  assert.ok(started);
  assert.equal(JSON.parse(started.slice("start ".length)).engine, "codex");
  assert.ok(events.includes("remove folder 7 acme/api,acme/web"));
});

test("an older server gives a Claude Code run while Claude Code is signed out: ACE is told, no terminal starts, and the daemon goes on", async () => {
  const { d, events, logs } = setup({ statuses: [{ claude: "signed_out", codex: "ready" }] });
  assert.equal(await d.run(), "stopped");
  assert.deepEqual(events, ["failRunning", "removeLeftovers", "removeLeftovers profiles", "take 7", "fail 7: Claude Code is not ready on this computer.", "take none"]);
  assert.ok(logs.includes("Run 7: Claude Code is not ready on this computer. It was failed without starting a terminal."));
});

test("a run of an engine this daemon can not start, or does not know, is never started with Claude Code", async () => {
  const { d, events } = setup({ runs: [{ ...run7, engine: "codex" }, { ...run7, id: 8, engine: null }] });
  assert.equal(await d.run(), "stopped");
  assert.deepEqual(events, [
    "failRunning",
    "removeLeftovers",
    "removeLeftovers profiles",
    "take 7",
    "fail 7: Codex is not ready on this computer.",
    "take 8",
    "fail 8: This daemon does not know the engine of this run. Update the daemon.",
    "take none",
  ]);
});

test("the run token is in no log line and in nothing given to the terminal", async () => {
  const { d, events, logs } = setup({ states: ["running", "completed"] });
  await d.run();
  assert.equal([...events, ...logs].some((line) => line.includes(TOKEN)), false);
});

test("one run at a time, in the order ACE gives them", async () => {
  const { d, steps } = setup({ runs: [run7, { id: 8, cardId: 43, engine: "claude", token: TOKEN, repos: [], mcpServers: [] }], states: ["completed"] });
  await d.run();
  assert.deepEqual(
    steps().filter((event) => /^(take|stop)/.test(event)),
    ["take 7", "stop t7", "take 8", "stop t8", "take none"],
  );
});

for (const cleanupFailure of ["config", "checkout"] as const) {
  test(`both resources are released or attempted when ${cleanupFailure} removal fails`, async () => {
    const { d, steps } = setup({ states: ["completed"], cleanupFailure });
    await assert.rejects(d.run(), new Error(`${cleanupFailure} removal failed`));
    assert.deepEqual(steps().slice(-2), CLEANED);
  });
}

test("cancelled: ACE says the run is gone, the terminal is stopped, nothing is reported", async () => {
  const { d, steps, logs } = setup({ states: ["running", "gone"] });
  await d.run();
  assert.deepEqual(steps().slice(BEGIN.length), ["stop t7", ...CLEANED, ...REMOVED, "take none"]);
  assert.ok(logs.includes("Run 7 is over in ACE: cancelled."));
});

// The finished terminal of a run: removed when the run completed or was cancelled, kept otherwise.

const LEFT = (why: string) => `Run 7: ${why}, so it was left in place.`;
const leftLines = (logs: string[]) => logs.filter((line) => line.endsWith("so it was left in place."));
const touched = (events: string[]) => events.filter((event) => /^(entry|remove) t/.test(event));

test("the terminal is not there any more: that is done, nothing is removed and nothing is logged", async () => {
  const { d, events, logs } = setup({ states: ["running", "completed"], entry: () => null });
  await d.run();
  assert.deepEqual(touched(events), ["entry t7"]);
  assert.deepEqual(leftLines(logs), []);
});

test("the terminal still runs after the stop: it stays, with one plain line in the log", async () => {
  const { d, events, logs } = setup({
    states: ["running", "completed"],
    entry: () => ({ name: "ace-run-7", labels: { "ace.run": "7" }, ended: false }),
  });
  await d.run();
  assert.deepEqual(touched(events), ["entry t7"]);
  assert.deepEqual(leftLines(logs), [LEFT("its terminal t7 still runs")]);
});

test("a mismatched run label is logged and the terminal stays", async () => {
  const { d, events, logs } = setup({
    states: ["completed"],
    entry: () => ({ name: "ace-run-7", labels: { "ace.run": "8" }, ended: true }),
  });
  await d.run();
  assert.deepEqual(touched(events), ["entry t7"]);
  assert.deepEqual(leftLines(logs), [LEFT("the terminal t7 is not this run's")]);
});

test("a terminal of the same name and label from another daemon receives no commands", async () => {
  const same = { name: "ace-run-7", labels: { "ace.run": "7" }, ended: true };
  const { d, events } = setup({
    startAddress: "t23",
    states: ["running", "running", "completed"],
    looks: [blocked],
    screens: [MENU],
    answer: { choice: 1 },
    entry: (address) => address === "t23" || address === "t99" ? same : null,
  });
  await d.run();
  // Both entries match the name and label. Only start tells us which address belongs to this run.
  assert.deepEqual(events, [
    ...BEGIN,
    "state 7", "look t23", "screen t23",
    'wait 7: {"text":"permission: Write hello.txt","choices":["1. Yes","2. No"]}',
    "state 7", "look t23", "screen t23", "press t23: down enter",
    "state 7", "look t23", "stop t23", ...CLEANED, "entry t23", "remove t23", "take none",
  ]);
});

test("hc can not read or remove the terminal: it stays with one plain line, the rest of the cleanup is done, nothing is failed, and the next card is served", async () => {
  const run8: TakenRun = { ...run7, id: 8, cardId: 43 };
  const removing = setup({ runs: [run7, run8], states: ["running", "completed"], removeFails: true });
  assert.equal(await removing.d.run(), "stopped");
  assert.deepEqual(removing.steps().slice(BEGIN.length, BEGIN.length + 5), ["stop t7", ...CLEANED, ...REMOVED]);
  assert.deepEqual(leftLines(removing.logs), [
    LEFT("its finished terminal t7 could not be removed"),
    "Run 8: its finished terminal t8 could not be removed, so it was left in place.",
  ]);
  assert.ok(removing.steps().includes("take 8"));
  assert.ok(removing.logs.includes("Run 8 is over in ACE: completed."));
  assert.equal(removing.events.filter((event) => event.startsWith("fail ")).length, 0);

  const reading = setup({
    states: ["running", "completed"],
    entry: () => {
      throw new Error("hc get failed");
    },
  });
  assert.equal(await reading.d.run(), "stopped");
  assert.deepEqual(reading.steps().slice(BEGIN.length), ["stop t7", ...CLEANED, "entry t7", "take none"]);
  assert.deepEqual(leftLines(reading.logs), [LEFT("its finished terminal t7 could not be removed")]);
});

test("the terminal ended: the run is failed after two looks without reading its screen", async () => {
  const ended: Terminal = { ended: true, ending: "exited, exit code 1", status: null, turn: 0, question: null };
  const { d, events, steps, logs } = setup({ looks: [working, ended] });
  await d.run();
  assert.deepEqual(steps().slice(BEGIN.length), [
    "stop t7",
    FAIL_REPORT,
    ...CLEANED,
    "take none",
  ]);
  assert.equal(events.filter((event) => event.startsWith("look ")).length, 3);
  assert.ok(logs.includes("Run 7 failed."));
  assert.ok(!events.some((event) => event.startsWith("screen ")));
});

test("the agent stopped without moving the card: failed, terminal stopped", async () => {
  const { d, steps } = setup({ looks: [working, idle] });
  await d.run();
  assert.deepEqual(steps().slice(BEGIN.length), [
    "stop t7",
    FAIL_REPORT,
    ...CLEANED,
    "take none",
  ]);
});

test("a run that completed a moment before the turn ended is not failed", async () => {
  const { d, events } = setup({ states: ["running", "completed"], looks: [idle] });
  await d.run();
  assert.equal(events.filter((event) => event.startsWith("fail ")).length, 0);
});

const blocked: Terminal = { ...working, status: "blocked", question: "permission: Write hello.txt" };
const MENU = " Do you want to proceed?\n \u276f 1. Yes\n   2. No";
const waits = (events: string[]) => events.filter((event) => /^(wait|press) /.test(event));

test("blocked: ACE is told once what the terminal asks, the run is not failed, and ACE is told when it goes on", async () => {
  const { d, events, logs } = setup({
    states: ["running", "running", "running", "running", "running", "completed"],
    looks: [working, blocked, blocked, blocked, working],
    screens: [MENU],
  });
  await d.run();
  assert.deepEqual(waits(events), [
    'wait 7: {"text":"permission: Write hello.txt","choices":["1. Yes","2. No"]}',
    "wait 7: over",
  ]);
  const line = "Run 7: the agent waits for you. Answer on the card in ACE, or with: hc attach ace-run-7";
  assert.equal(logs.filter((log) => log === line).length, 1);
  assert.equal(events.filter((event) => event.startsWith("fail ")).length, 0);
});

test("the owner's answer is pressed into the terminal once, and the wait is over when the terminal goes on", async () => {
  const { d, events } = setup({
    states: ["running", "running", "running", "running", "completed"],
    looks: [blocked, blocked, working],
    screens: [MENU],
    answer: { choice: 1 },
  });
  await d.run();
  assert.deepEqual(waits(events), [
    'wait 7: {"text":"permission: Write hello.txt","choices":["1. Yes","2. No"]}',
    "press t7: down enter",
    "wait 7: over",
  ]);
});

test("an answer that changes nothing: the wait is reported again, which drops the used answer, and nothing is pressed twice", async () => {
  const { d, events } = setup({
    states: ["running", "running", "running", "running", "running", "completed"],
    looks: [blocked],
    screens: [MENU],
    answer: { text: "x" },
  });
  await d.run();
  const report = 'wait 7: {"text":"permission: Write hello.txt","choices":["1. Yes","2. No"]}';
  assert.deepEqual(waits(events), [report, "press t7: x", report]);
});

test("the terminal asks something else: ACE gets the new text, and an answer is never pressed on it unseen", async () => {
  const other = { ...blocked, question: "permission: Bash rm -rf x" };
  const { d, events } = setup({
    states: ["running", "running", "running", "completed"],
    looks: [blocked, other],
    screens: [MENU],
    answer: { choice: 0 },
  });
  await d.run();
  assert.deepEqual(waits(events), [
    'wait 7: {"text":"permission: Write hello.txt","choices":["1. Yes","2. No"]}',
    'wait 7: {"text":"permission: Bash rm -rf x","choices":["1. Yes","2. No"]}',
  ]);
});

test("no status after the start: the run is not failed, ACE gets the question block of the menu, the answer is pressed", async () => {
  const silent = { ...working, status: null };
  const trust = " Is this a project you trust?\n\n \u276f No, exit\n   Yes, I trust this folder";
  const { d, events } = setup({
    // 3 seconds between looks: the look at 12 s reports, the one at 15 s presses. Then the
    // terminal is silent again for a moment and that is no new wait.
    states: [...Array<AceState>(7).fill("running"), "completed"],
    looks: [silent, silent, silent, silent, silent, silent, working],
    screens: [trust],
    answer: { choice: 1 },
  });
  await d.run();
  assert.deepEqual(waits(events), [
    // No "Accessing workspace:" header: the card is the block below the nearest empty line.
    'wait 7: {"text":" \\u276f No, exit\\n   Yes, I trust this folder","choices":["No, exit","Yes, I trust this folder"]}'.replace("\\u276f", "\u276f"),
    "press t7: down enter",
    "wait 7: over",
  ]);
  assert.equal(events.filter((event) => event.startsWith("fail ")).length, 0);
});

// Claude run 23 of M0: alive after its own retries, with status error. No screen of that error was
// recorded, so no screen is known to be safe to type into: an error gets fixed guidance, and no
// answer from the card is typed. The screens here are made up. This one holds private text, a
// token, a proxy password, a .env line and an old menu: none of it may reach the card or a log.
const errored: Terminal = { ended: false, ending: null, status: "error", turn: 2, question: null };
const PROVIDER_TOKEN = "sk-made-up-provider-token-0123456789";
const PROXY = "http://user:pass@proxy.example:8080";
const DOTENV = "DB_PASSWORD=made-up-db-password";
const ERROR_MSG = `API Error: Connection refused by ${PROXY} for ${PROVIDER_TOKEN}`;
const ERROR_SCREEN = `made-up private line of the owner's repository\n$ cat .env\n${DOTENV}\nexport ANTHROPIC_API_KEY=${PROVIDER_TOKEN}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n⎿ ${ERROR_MSG}`;
const ERROR_SHOWN =
  'wait 7: {"text":"The agent reported an error and its screen can not be answered from the card. Attach to the terminal to continue, or unassign the agent to stop.","choices":[]}';
const NOT_TYPED = "Run 7: the answer from ACE can not be typed into the terminal.";
const ERROR_LOG = "Run 7: the agent reported an error. Continue in its terminal with: hc attach ace-run-7, or unassign the agent on the card.";
const screenReads = (events: string[]) => events.filter((event) => event.startsWith("screen "));

test("a live agent reports an error (run 23): fixed guidance, the owner's continue is dropped and no key is typed, the wait clears when the agent goes on, nothing of the error leaks, and the next card is served", async () => {
  const run8: TakenRun = { ...run7, id: 8, cardId: 43 };
  const { d, events, logs, steps } = setup({
    runs: [run7, run8],
    states: [...Array<AceState>(8).fill("running"), "completed"],
    // As if hc's message reached the terminal's question: the error wait must not use it.
    looks: [working, { ...errored, question: ERROR_MSG }, errored, errored, errored, errored, working],
    screens: [ERROR_SCREEN],
    // The owner answers on the card while the error is shown: ACE holds it from the next look.
    onLook: (count, _stop, owner) => count === 4 && owner({ text: "continue" }),
  });
  assert.equal(await d.run(), "stopped");
  // Look 5 gets the answer and types nothing. Look 6 still sees the error and reports the wait
  // again, which drops the answer. Look 7: the owner went on in the terminal, the wait clears.
  assert.deepEqual(waits(events), [ERROR_SHOWN, ERROR_SHOWN, "wait 7: over"]);
  assert.deepEqual(screenReads(events), []);
  assert.equal(logs.filter((line) => line === NOT_TYPED).length, 1);
  // The log guides to the terminal, as the card does: never "Answer on the card".
  assert.equal(logs.filter((line) => line === ERROR_LOG).length, 2);
  assert.equal(logs.filter((line) => line.startsWith("Run 7: the agent waits for you.")).length, 0);
  assert.ok(logs.includes("Run 7 is over in ACE: completed."));
  assert.equal(events.filter((event) => event.startsWith("fail ")).length, 0);
  // S1: nothing of hc's message or of the screen reaches a wait, an event or a log line.
  for (const line of [...events, ...logs]) {
    for (const leak of [PROVIDER_TOKEN, PROXY, "user:pass", DOTENV, "made-up-db-password", "Connection refused", "private line", "1. Yes"]) {
      assert.ok(!line.includes(leak), line);
    }
  }
  // The computer is free again: the queued card runs.
  assert.deepEqual(steps().filter((event) => /^(take|stop)/.test(event)), ["take 7", "stop t7", "take 8", "stop t8", "take none"]);
  assert.ok(logs.includes("Run 8 is over in ACE: completed."));
});

// Made-up screens: a usage-limit menu with a marked choice, and an input line after an error.
const SWITCH_MENU = "⎿ You have hit your usage limit.\n ❯ 1. Switch model\n   2. Stay here";
const INPUT_LINE = "⎿ API Error: Connection refused\n\n────\n❯ \n────";
const ZERO_KEYS: [string, Parameters<typeof setup>[0]][] = [
  ["the owner answers continue and the error stays", {}],
  ["a menu is marked on the screen", { screens: [SWITCH_MENU] }],
  ["an input line is on the screen when the wait is reported, and a menu when the owner answers", { screens: [INPUT_LINE, SWITCH_MENU] }],
  ["the screen shows nothing", { screens: [""] }],
  ["the owner answers something other than continue", { answer: { text: "1" } }],
  ["the agent is Codex", { runs: [{ ...run7, engine: "codex" }], terminalEngines: ["codex"] }],
];
for (const [when, script] of ZERO_KEYS) {
  test(`an error types no key when ${when}: the answer is dropped and the guidance is shown again`, async () => {
    const { d, events, logs } = setup({
      states: [...Array<AceState>(4).fill("running"), "completed"],
      looks: [errored],
      screens: [ERROR_SCREEN],
      answer: { text: "continue" },
      ...script,
    });
    await d.run();
    assert.deepEqual(waits(events), [ERROR_SHOWN, ERROR_SHOWN]);
    assert.deepEqual(screenReads(events), []);
    assert.ok(logs.includes(NOT_TYPED));
    assert.ok(logs.includes(ERROR_LOG));
  });
}

test("cancelled before the answer is typed: the answer is dropped, nothing is pressed, and the next card is served", async () => {
  const run8: TakenRun = { ...run7, id: 8, cardId: 43 };
  const { d, events, logs, steps } = setup({
    runs: [run7, run8],
    states: ["running", "running", "gone", "completed"],
    looks: [errored],
    screens: [ERROR_SCREEN],
    onLook: (count, _stop, owner) => count === 2 && owner({ text: "continue" }),
  });
  await d.run();
  assert.deepEqual(waits(events), [ERROR_SHOWN]);
  assert.ok(logs.includes("Run 7 is over in ACE: cancelled."));
  assert.equal(events.filter((event) => event.startsWith("fail ")).length, 0);
  assert.deepEqual(steps().filter((event) => /^(take|stop)/.test(event)), ["take 7", "stop t7", "take 8", "stop t8", "take none"]);
});

test("a short outage, error then working, before any answer: the wait clears, nothing is pressed, the run goes on", async () => {
  const { d, events, logs } = setup({
    states: [...Array<AceState>(4).fill("running"), "completed"],
    looks: [working, errored, working],
    screens: [ERROR_SCREEN],
  });
  await d.run();
  assert.deepEqual(waits(events), [ERROR_SHOWN, "wait 7: over"]);
  assert.ok(logs.includes("Run 7 is over in ACE: completed."));
  assert.equal(events.filter((event) => event.startsWith("fail ")).length, 0);
});

test("the agent recovers by itself after the owner answered, before the answer is typed: the wait clears and the answer is dropped, also for a later error", async () => {
  const { d, events } = setup({
    states: [...Array<AceState>(6).fill("running"), "completed"],
    looks: [errored, errored, working, errored, errored, errored],
    screens: [ERROR_SCREEN],
    onLook: (count, _stop, owner) => count === 2 && owner({ text: "continue" }),
  });
  await d.run();
  assert.deepEqual(waits(events), [ERROR_SHOWN, "wait 7: over", ERROR_SHOWN]);
});

test("the agent's process ends after an error: the run fails by the existing path, on the second look", async () => {
  const ended: Terminal = { ...errored, ended: true, ending: "exited, exit code 1" };
  const { d, events, steps, logs } = setup({ looks: [errored, ended], screens: [ERROR_SCREEN] });
  await d.run();
  assert.deepEqual(steps().slice(BEGIN.length), [ERROR_SHOWN, "wait 7: over", "stop t7", FAIL_REPORT, ...CLEANED, "take none"]);
  assert.ok(logs.includes("Run 7 failed."));
});

const FAIL_REPORT = "fail 7: The agent run ended without completing the work.";
const GH = "ghs_token-of-the-sandbox";
const MODEL = "sk-model-token";

test("a failure sends no terminal text or known tokens", async () => {
  const screen = `$ echo $GH_TOKEN\n${GH}\nrun ${TOKEN}, model ${MODEL}`;
  const { d, events, logs } = setup({ looks: [working, idle], screens: [screen], secrets: [GH, MODEL] });
  await d.run();
  assert.deepEqual(events.filter((event) => event.startsWith("fail ")), [
    FAIL_REPORT,
  ]);
  assert.equal([...events, ...logs].some((line) => [GH, MODEL, TOKEN, "$ echo $GH_TOKEN"].some((secret) => line.includes(secret))), false);
});

// The token of an MCP server of the agent, as long as the longest a server may have.
const SERVER = "made-up-mcp-server-token-0123456789-".repeat(56).slice(0, 2000);

test("the MCP servers of the agent go into the config of the run; a failure omits output and a wait hides tokens", async () => {
  const withServers: TakenRun = {
    ...run7,
    mcpServers: [
      { name: "docs", url: "https://mcp.example.com/mcp", authorization: null },
      { name: "tracker", url: "https://tracker.example.com/mcp", authorization: `Bearer ${SERVER}` },
    ],
  };
  const wrapped = SERVER.match(/.{1,70}/g)!.join("\n     ");
  const screen = `$ cat mcp.json\n  "Authorization": "Bearer ${wrapped}"\nalone ${SERVER}`;
  const failing = setup({ runs: [withServers], looks: [working, idle], screens: [screen] });
  await failing.d.run();
  assert.ok(failing.events.includes("write config claude docs tracker"));
  assert.deepEqual(failing.events.filter((event) => event.startsWith("fail ")), [
    FAIL_REPORT,
  ]);
  // The token sits in the question of a menu.
  const waiting = setup({ runs: [withServers], states: ["running", "running", "completed"], looks: [{ ...blocked, question: null }], screens: [`${screen}\n${MENU}`] });
  await waiting.d.run();
  assert.deepEqual(waits(waiting.events), [
    'wait 7: {"text":"$ cat mcp.json\\n  \\"Authorization\\": \\"Bearer [secret]\\"\\nalone [secret]\\n Do you want to proceed?\\n \\u276f 1. Yes\\n   2. No","choices":["1. Yes","2. No"]}'.replace("\\u276f", "\u276f"),
  ]);
  for (const line of [...failing.events, ...failing.logs, ...waiting.events, ...waiting.logs]) assert.ok(!line.includes(SERVER.slice(0, 70)), line);
});

// A token as long as an AWS session token, drawn over indented lines on the screen.
const LONG = "made-up-token-of-forty-signs-0123456789-".repeat(50);
const LONG_SCREEN = `$ env\n  AWS_SESSION_TOKEN=${LONG.match(/.{1,70}/g)!.join("\n     ")}\nasking something`;

test("with a secret of 2000 signs the daemon still reports what a waiting terminal asks, with the secret hidden", async () => {
  const { d, events } = setup({
    states: ["running", "running", "completed"],
    looks: [{ ...blocked, question: null }],
    screens: [`${LONG_SCREEN}\n${MENU}`],
    secrets: [LONG],
  });
  await d.run();
  assert.deepEqual(waits(events), [
    'wait 7: {"text":"$ env\\n  AWS_SESSION_TOKEN=[secret]\\nasking something\\n Do you want to proceed?\\n \\u276f 1. Yes\\n   2. No","choices":["1. Yes","2. No"]}'.replace("\\u276f", "\u276f"),
  ]);
});

test("what a waiting terminal asks is sent to ACE with every token hidden, in the text and in the choices", async () => {
  const asking = { ...blocked, question: `permission: Bash curl -H "token ${GH}"` };
  const { d, events } = setup({
    states: ["running", "running", "completed"],
    looks: [asking],
    screens: [` Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and always allow ${MODEL}`],
    secrets: [GH, MODEL],
  });
  await d.run();
  assert.deepEqual(waits(events), [
    'wait 7: {"text":"permission: Bash curl -H \\"token [secret]\\"","choices":["1. Yes","2. Yes, and always allow [secret]"]}',
  ]);
});

test("when start fails, the daemon skips the terminal stop, fails the run and cleans up", async () => {
  const { d, steps } = setup({ startFails: true });
  await d.run();
  assert.deepEqual(steps().slice(BEGIN.length), [
    FAIL_REPORT,
    ...CLEANED,
    "take none",
  ]);
});

test("Ctrl+C during a run: stop the terminal, fail the run, remove the config and the folder, end", async () => {
  const { d, steps } = setup({ onLook: (count, stop) => count === 2 && stop() });
  assert.equal(await d.run(), "stopped");
  assert.deepEqual(steps(), [...BEGIN, "stop t7", FAIL_REPORT, ...CLEANED]);
});

test("Ctrl+C while no run is active: the daemon ends and touches nothing", async () => {
  const { d, steps } = setup({ runs: [] });
  assert.equal(await d.run(), "stopped");
  assert.deepEqual(steps(), ["failRunning", "removeLeftovers", "removeLeftovers profiles", "take none"]);
});

test("the computer was removed during a run: stop the terminal, remove the config and the folder, report nothing, end", async () => {
  const { d, steps } = setup({ removedAtLook: 2 });
  assert.equal(await d.run(), "removed");
  assert.deepEqual(steps(), [...BEGIN, "stop t7", ...CLEANED]);
});

test("the computer was removed while no run is active: the daemon ends and touches nothing", async () => {
  const { d, steps } = setup({ removedAtLook: 0 });
  assert.equal(await d.run(), "removed");
  assert.deepEqual(steps(), ["failRunning", "removeLeftovers", "removeLeftovers profiles"]);
});

const DOWN = `ACE can not be reached (${REFUSED}). Asking again every 3 s.`;
const BACK = "ACE answers again.";
const ended: Terminal = { ended: true, ending: "exited, exit code 1", status: null, turn: 0, question: null };

test("ACE can not be reached when the daemon starts: it asks again at the poll pace, then fails the runs left running", async () => {
  let calls = 0;
  const { d, events, logs } = setup({ runs: [], down: (call) => call === "failRunning" && ++calls <= 2 });
  assert.equal(await d.run(), "stopped");
  assert.deepEqual(events, [
    "failRunning: no answer at 0 s",
    "failRunning: no answer at 3 s",
    "failRunning",
    "removeLeftovers",
    "removeLeftovers profiles",
    "take none",
  ]);
  assert.deepEqual(logs, [
    DOWN,
    BACK,
    "Failed 2 run(s) left running by an earlier daemon.",
    "Asking ACE for runs.",
    "Engines on this computer: claude ready, codex unknown.",
  ]);
});

test("ACE can not be reached while no run is active: the daemon does not end, asks again at the poll pace, says so once, and once when ACE is back", async () => {
  let takes = 0;
  const { d, events, logs } = setup({ down: (call) => call === "take" && ++takes <= 3, states: ["completed"] });
  assert.equal(await d.run(), "stopped");
  assert.deepEqual(events.slice(0, 7), [
    "failRunning",
    "removeLeftovers",
    "removeLeftovers profiles",
    "take: no answer at 0 s",
    "take: no answer at 3 s",
    "take: no answer at 6 s",
    "take 7",
  ]);
  assert.equal(logs.filter((line) => line === DOWN).length, 1);
  assert.equal(logs.filter((line) => line === BACK).length, 1);
  // The run ACE gave when it was back is served as always.
  assert.ok(logs.includes("Run 7 is over in ACE: completed."));
});

test("ACE can not be reached during a run: the terminal is not stopped, the folder stays, and the watch goes on when ACE is back", async () => {
  let reads = 0;
  const { d, events, logs } = setup({
    states: ["running", "running", "completed"],
    down: (call) => call === "state 7" && ++reads >= 2 && reads <= 4,
  });
  assert.equal(await d.run(), "stopped");
  assert.deepEqual(events.slice(BEGIN.length), [
    "state 7",
    "look t7",
    "state 7: no answer at 3 s",
    "state 7: no answer at 6 s",
    "state 7: no answer at 9 s",
    "state 7",
    "look t7",
    "state 7",
    "look t7",
    "stop t7",
    ...CLEANED,
    ...REMOVED,
    "take none",
  ]);
  assert.deepEqual(
    logs.filter((line) => line.startsWith("ACE ") || line.startsWith("Run 7 ")),
    [`Run 7 started for card 42 in /runs/7. Watch it with: hc attach ace-run-7`, DOWN, BACK, "Run 7 is over in ACE: completed."],
  );
  assert.equal(events.filter((event) => event.startsWith("fail ")).length, 0);
});

test("the run fails while ACE can not be reached: the failure is reported when ACE is back, and the folder is removed after that", async () => {
  let reads = 0;
  let fails = 0;
  const { d, events, logs } = setup({
    looks: [working, ended],
    down: (call) => (call === "state 7" && ++reads === 2) || (call === "fail 7" && ++fails <= 2),
  });
  assert.equal(await d.run(), "stopped");
  assert.deepEqual(events.slice(BEGIN.length), [
    "state 7",
    "look t7",
    "state 7: no answer at 3 s",
    "state 7",
    "look t7",
    "state 7",
    "look t7",
    "stop t7",
    "fail 7: no answer at 9 s",
    "fail 7: no answer at 12 s",
    FAIL_REPORT,
    ...CLEANED,
    "take none",
  ]);
  assert.equal(logs.filter((line) => line === DOWN).length, 2);
  assert.equal(logs.filter((line) => line === BACK).length, 2);
  assert.ok(logs.includes("Run 7 failed."));
});

test("Ctrl+C while ACE can not be reached and no run is active: the daemon ends at once and asks ACE nothing more", async () => {
  let takes = 0;
  const { d, events, logs } = setup({
    runs: [],
    down: (call, stop) => {
      if (call === "take" && ++takes === 2) stop();
      return call === "take";
    },
  });
  assert.equal(await d.run(), "stopped");
  assert.deepEqual(events, ["failRunning", "removeLeftovers", "removeLeftovers profiles", "take: no answer at 0 s", "take: no answer at 3 s"]);
  assert.equal(logs.includes(BACK), false);
});

// The timeout: a daemon that waits for the call that never ends fails this test instead of hanging the suite.
test("Ctrl+C during a run while a call to ACE never ends: at once, the terminal is stopped, the folder removed, and the log says the run stays running in ACE", { timeout: 2000 }, async () => {
  let reads = 0;
  const { d, events, logs } = setup({
    down: (call, stop) => {
      if (call !== "state 7" || ++reads < 2) return false;
      if (reads < 3) return true;
      // The third look: ACE is known down, and this call never ends. Ctrl+C now.
      stop();
      return "hang";
    },
  });
  assert.equal(await d.run(), "stopped");
  assert.deepEqual(events.slice(BEGIN.length), [
    "state 7",
    "look t7",
    "state 7: no answer at 3 s",
    "state 7: no answer at 6 s",
    "stop t7",
    ...CLEANED,
  ]);
  assert.ok(logs.includes("Run 7 failed."));
  assert.ok(logs.includes("ACE was not told. Run 7 stays running in ACE until the daemon starts again."));
});

// Codex menus, from the screens recorded in M0 (see domain/run.test.ts). hc gives Codex's
// approvals as "blocked" with the kind "permission" and no words, so the adapter gives no question.
const recorded = (file: string) =>
  readFileSync(new URL(`../../../test/fixtures/screens/${file}`, import.meta.url), "utf8").replace(/\n$/, "");
const CODEX = recorded("codex-approval.txt");
const CODEX_NEXT = recorded("codex-approval-next.txt");
const CODEX_AT_2 = CODEX.replace("  › 1. Allow", "    1. Allow").replace("    2. Allow for", "  › 2. Allow for");
const CODEX_HISTORY = CODEX.slice(0, CODEX.indexOf("\n  Field 1/1"));
/** Claude Code's recorded question screen, cut before the question: its own first message only. */
const CLAUDE_HISTORY = recorded("claude-question.txt").slice(0, recorded("claude-question.txt").indexOf("\n\u2500"));
const CODEX_CHOICES = [
  "1. Allow                   Run the tool and continue",
  "2. Allow for this session  Run the tool and remember this choice for this session",
  "3. Always allow            Run the tool and remember this choice for future tool calls",
  "4. Cancel                  Cancel this tool call",
];
/** What the card shows for CODEX: the question block of its menu, from its header to its last choice. */
const CODEX_SHOWN = {
  text: [
    "  Field 1/1",
    '  Allow the ace MCP server to run tool "kanban_list_projects"?',
    `  › ${CODEX_CHOICES[0]}`,
    ...CODEX_CHOICES.slice(1).map((choice) => `    ${choice}`),
  ].join("\n"),
  choices: CODEX_CHOICES,
};
const codexBlocked: Terminal = { ...working, status: "blocked", turn: 1, question: null };
/** A daemon whose run is a Codex run, on terminals that can start Codex. */
const codex = (script: Parameters<typeof setup>[0]) => setup({ runs: [{ ...run7, engine: "codex" }], terminalEngines: ["codex"], ...script });
/** What a wait event sent to ACE, read back. */
const shownIn = (event: string) => JSON.parse(event.slice("wait 7: ".length)) as { text: string; choices: string[] };
const running = (n: number, last: AceState = "completed") => [...Array<AceState>(n).fill("running"), last];
const looksBefore = (events: string[], event: string) => events.slice(0, events.indexOf(event)).filter((one) => one === "look t7").length;
const WAITS_LOG = "Run 7: the agent waits for you. Answer on the card in ACE, or with: hc attach ace-run-7";

test("a Codex menu with a kind only: ACE shows its question block and choices once, no key is typed look after look while the owner does not answer, and a late choice is arrows and enter, typed once", async () => {
  const { d, events, logs } = codex({
    states: running(14),
    looks: [...Array<Terminal>(13).fill(codexBlocked), working],
    screens: [CODEX],
    // The owner answers on the card during look 12: the answer reaches the daemon at look 13.
    onLook: (count, _stop, owner) => count === 12 && owner({ choice: 1 }),
  });
  await d.run();
  const [wait, ...rest] = waits(events);
  assert.deepEqual(shownIn(wait!), CODEX_SHOWN);
  assert.deepEqual(rest, ["press t7: down enter", "wait 7: over"]);
  assert.equal(looksBefore(events, "press t7: down enter"), 13);
  assert.equal(logs.filter((line) => line === WAITS_LOG).length, 1);
  assert.equal(events.filter((event) => event.startsWith("fail ")).length, 0);
});

test("a typed digit on a Codex menu is the digit alone; the screen it leaves is a new wait, and nothing more is typed until the owner answers it", async () => {
  const { d, events } = codex({
    states: running(6),
    looks: [codexBlocked],
    // Whether Codex 0.174.0 takes the digit alone is a live check. Here it only moves the mark.
    screens: [CODEX, CODEX, CODEX_AT_2],
    answer: { text: "2" },
  });
  await d.run();
  const all = waits(events);
  assert.equal(all.length, 3);
  assert.equal(all[1], "press t7: 2");
  assert.deepEqual(shownIn(all[0]!).choices, CODEX_CHOICES);
  assert.ok(shownIn(all[2]!).text.includes(`  › ${CODEX_CHOICES[1]}`));
});

test("the Codex screen changes before the answer is typed: ACE gets the new screen, the answer is dropped, and only the answer to the new one is typed", async () => {
  const { d, events } = codex({
    states: running(4),
    looks: [codexBlocked],
    screens: [CODEX, CODEX_NEXT],
    answer: { choice: 0 },
    onLook: (count, _stop, owner) => count === 3 && owner({ choice: 3 }),
  });
  await d.run();
  const all = waits(events);
  assert.equal(all.length, 3);
  assert.ok(shownIn(all[0]!).text.includes('"kanban_list_projects"?'));
  assert.ok(shownIn(all[1]!).text.includes('"kanban_read_card"?\n  id: 7'));
  assert.deepEqual(shownIn(all[1]!).choices, CODEX_CHOICES);
  assert.equal(all[2], "press t7: down down down enter");
});

test("cancelled after the owner answered a Codex menu, before it is typed: nothing is pressed", async () => {
  const { d, events, logs } = codex({ states: ["running", "gone"], looks: [codexBlocked], screens: [CODEX], answer: { choice: 1 } });
  await d.run();
  assert.equal(waits(events).length, 1);
  assert.equal(events.filter((event) => event.startsWith("press ")).length, 0);
  assert.ok(logs.includes("Run 7 is over in ACE: cancelled."));
});

// On a Codex run, keys go only to a menu read for sure. Any other screen gets the attach route:
// fixed guidance on the card and in the log, and the answer is dropped by the "can not be typed" path.
const ATTACH_SHOWN =
  'wait 7: {"text":"The agent waits on a screen that can not be answered from the card. Attach to the terminal to continue, or unassign the agent to stop.","choices":[]}';
const ATTACH_LOG = "Run 7: the agent waits on a screen that can not be answered from the card. Continue in its terminal with: hc attach ace-run-7, or unassign the agent on the card.";
const UNREAD: [string, string][] = [
  ["its first message in the history, over two lines", CODEX_HISTORY],
  ["an unnumbered list at the end, marked on yes", "› Yes, continue\n  No, quit\n\n  Press enter to continue"],
  ["a Claude Code menu (❯)", MENU],
];
for (const [what, screen] of UNREAD) {
  test(`a Codex screen with no menu read for sure (${what}): the card and the log say to attach, and a typed "no" types no key`, async () => {
    const { d, events, logs } = codex({ states: running(3), looks: [codexBlocked], screens: [screen], answer: { text: "no" } });
    await d.run();
    assert.deepEqual(waits(events), [ATTACH_SHOWN, ATTACH_SHOWN]);
    assert.ok(logs.includes(NOT_TYPED));
    assert.equal(logs.filter((line) => line === ATTACH_LOG).length, 2);
    assert.equal(logs.filter((line) => line === WAITS_LOG).length, 0);
    assert.equal(events.filter((event) => event.startsWith("fail ")).length, 0);
  });
}

test("a Claude Code run reads only ❯: a › line below its menu leaves the menu, and the owner's choice is typed", async () => {
  const { d, events } = setup({ states: running(3), looks: [blocked, blocked, working], screens: [`${MENU}\n› Fix the bug in the parser.`], answer: { choice: 1 } });
  await d.run();
  assert.deepEqual(waits(events), [
    'wait 7: {"text":"permission: Write hello.txt","choices":["1. Yes","2. No"]}',
    "press t7: down enter",
    "wait 7: over",
  ]);
});

test("a Codex menu shows only its question block: output one empty line above it or below it (a .env line, a proxy password) and known secrets reach no wait and no log line", async () => {
  const output = `• Ran cat .env\n  └ ${DOTENV}\n    HTTPS_PROXY=${PROXY}\n`;
  const cases: [string, string][] = [
    // Above Codex's "Field 1/1" header: the block starts at the header.
    [
      CODEX_NEXT.replace("  Field 1/1", `${output}\n  Field 1/1`).replace("  id: 7", `  body: ${GH} and ${TOKEN}`),
      '  Field 1/1\n  Allow the ace MCP server to run tool "kanban_read_card"?\n  body: [secret] and [secret]\n  › 1. Allow',
    ],
    // Output after the menu: the block ends at the last choice.
    [`${CODEX}\n${output}`, '  Field 1/1\n  Allow the ace MCP server to run tool "kanban_list_projects"?\n  › 1. Allow'],
  ];
  for (const [screen, start] of cases) {
    const { d, events, logs } = codex({ states: running(2), looks: [codexBlocked], screens: [screen], secrets: [GH] });
    await d.run();
    const [wait] = waits(events);
    assert.ok(shownIn(wait!).text.startsWith(start), shownIn(wait!).text);
    for (const line of [...events, ...logs]) {
      for (const leak of [GH, TOKEN, DOTENV, "made-up-db-password", PROXY, "user:pass", "cat .env"]) assert.ok(!line.includes(leak), line);
    }
  }
});

/** The steps without the reads of the screen and without the wait that shows a screen. */
const afterWait = (steps: string[]) => steps.filter((event) => !event.startsWith("screen ") && !event.startsWith("wait 7: {"));

// Codex's "Approaching rate limits, switch model?" menu came after a turn, and hc said "done"
// (M0). Its screen was not recorded: the daemon never reads the screen of a done terminal.
const doneAfterTurn: Terminal = { ...working, status: "done", turn: 4, question: null };
const SWITCH_AFTER_TURN: [string, Parameters<typeof setup>[0], number, string[]][] = [
  [
    "hc says done while the card runs: the run fails by the usual path, and the answer held for the menu before is dropped",
    { looks: [codexBlocked, doneAfterTurn], screens: [CODEX], answer: { choice: 1 } },
    1,
    ["wait 7: over", "stop t7", FAIL_REPORT, ...CLEANED, "take none"],
  ],
  [
    "the agent moved the card (ACE says completed): the run is over",
    { states: ["completed"], looks: [doneAfterTurn], screens: [CODEX] },
    0,
    ["stop t7", ...CLEANED, ...REMOVED, "take none"],
  ],
];
for (const [when, script, reads, after] of SWITCH_AFTER_TURN) {
  test(`a switch-model menu after a turn is never answered when ${when}: no key, and its screen is never read`, async () => {
    const { d, events, steps } = codex(script);
    await d.run();
    assert.equal(events.filter((event) => event.startsWith("press ")).length, 0);
    // Only the blocked look before it reads a screen.
    assert.equal(events.filter((event) => event.startsWith("screen ")).length, reads);
    assert.deepEqual(afterWait(steps()).slice(BEGIN.length), after);
  });
}

// Codex's trust screen in a Git folder gives no status (M0 dry sessions). Its text was not
// recorded, so the recorded Codex › menu stands in for it here: the rule is the same for any
// silent screen. The real trust screen is a live check.
const silent: Terminal = { ...working, status: null };

test("a silent Codex › menu: no wait before 10 s, then ACE shows it with its choices, and the owner's choice is typed once", async () => {
  const { d, events } = codex({
    // Looks at 0, 3, 6 and 9 s wait quietly; the look at 12 s reports; the one at 15 s types.
    states: running(7),
    looks: [silent, silent, silent, silent, silent, silent, working],
    screens: [CODEX],
    answer: { choice: 0 },
  });
  await d.run();
  const [wait, ...rest] = waits(events);
  assert.deepEqual(rest, ["press t7: enter", "wait 7: over"]);
  assert.deepEqual(shownIn(wait!).choices, CODEX_CHOICES);
  assert.equal(looksBefore(events, wait!), 5);
  assert.equal(looksBefore(events, events.find((event) => event.startsWith("screen "))!), 5);
  assert.equal(events.filter((event) => event.startsWith("fail ")).length, 0);
});

test("a silent Codex › menu refused by its owner: the refusal is typed once, and the agent's exit fails the run by the usual path", async () => {
  const exited: Terminal = { ended: true, ending: "exited, exit code 1", status: null, turn: 0, question: null };
  const { d, events, steps } = codex({
    looks: [silent, silent, silent, silent, silent, silent, exited],
    screens: [CODEX],
    answer: { choice: 3 },
  });
  await d.run();
  assert.equal(events.filter((event) => event.startsWith("press ")).length, 1);
  assert.deepEqual(afterWait(steps()).slice(BEGIN.length), [
    "press t7: down down down enter",
    "wait 7: over",
    "stop t7",
    FAIL_REPORT,
    ...CLEANED,
    "take none",
  ]);
});

test("on Claude Code's own first message (no menu): with no words from the terminal the card says to attach and nothing is pressed; asked in words, a stale choice presses nothing and a typed text is pressed once with enter", async () => {
  const silent: Terminal = { ...working, status: "blocked", question: null };
  const asks: Terminal = { ...working, status: "blocked", question: "answer: what next?" };
  const cases: [Terminal, Answer, string, string[]][] = [
    [silent, { text: "ok" }, JSON.stringify(ATTACH_WAIT), []],
    [silent, { choice: 1 }, JSON.stringify(ATTACH_WAIT), []],
    [asks, { choice: 1 }, '{"text":"answer: what next?","choices":[]}', []],
    [asks, { text: "ok" }, '{"text":"answer: what next?","choices":[]}', ["press t7: o k enter"]],
  ];
  for (const [look, answer, shown, pressed] of cases) {
    const { d, events } = setup({
      states: ["running", "running", "running", "running", "completed"],
      looks: [look, look, working],
      screens: [CLAUDE_HISTORY],
      answer,
    });
    await d.run();
    const name = `${look.question} ${JSON.stringify(answer)}`;
    assert.deepEqual(waits(events).filter((event) => event.startsWith("press ")), pressed, name);
    assert.equal(waits(events)[0], `wait 7: ${shown}`, name);
  }
});
