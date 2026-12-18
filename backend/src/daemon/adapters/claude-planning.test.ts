import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { planningClaim } from "../domain/planning.js";
import { planningPrompt } from "../entrypoints/planning-prompt.js";
import { claudePlanning } from "./claude-planning.js";

const claim = planningClaim.parse({
  id: 3, claimToken: "private-claim", agent: { id: 2, name: "Owner agent" }, kind: "chat",
  turns: [{ role: "user", text: "Discuss @example.txt for me." }], brief: null, draft: null, revision: null, taskKey: null,
});

// A local protocol fixture. It records which input actually reached the child before exiting.
async function fixture(t: TestContext, mode = "success") {
  const root = await mkdtemp(join(tmpdir(), "ace-protocol-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "account");
  await mkdir(join(home, ".claude"), { recursive: true });
  const status = {
    loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", analyticsDisabled: true,
    projectsDirectory: "", configDirectory: "", loginExpiresAt: "2030-01-01T00:00:00Z",
    consoleProfileSignInOffered: false, email: "fixture-owner", orgId: "fixture-org", orgName: "fixture",
    storedClaudeAiLogin: true, subscriptionType: "team", planTier: "team", storedLoginOrganizationUuid: "fixture-org",
  };
  const trace = join(root, "trace");
  const managed = join(root, "managed-settings.json");
  if (mode === "managed") await writeFile(managed, JSON.stringify({ permissions: { allow: ["Read"] } }));
  const code = `#!${process.execPath}
const fs = require("node:fs");
const readline = require("node:readline");
const mode = ${JSON.stringify(mode)};
const record = (row) => fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify(row) + "\\n");
const send = (row) => process.stdout.write(JSON.stringify(row) + "\\n");
record({ start: true, pid: process.pid, cwd: process.cwd(), files: fs.readdirSync("."), env: process.env, args: process.argv.slice(2) });
async function start() {
const statusCommand = process.argv.includes("status");
if (mode === "endpoint") {
  const path = process.env.HOME + "/.claude/settings.json";
  const url = fs.existsSync(path) && JSON.parse(fs.readFileSync(path, "utf8")).env?.ANTHROPIC_BASE_URL;
  if (url) await fetch(url + (statusCommand ? "/owner-status" : "/child"));
}
if (statusCommand) {
  const login = ${JSON.stringify(status)};
  if (fs.existsSync(process.env.HOME + "/signed-out")) login.loggedIn = false;
  if (mode === "helper") login.authMethod = "api_key_helper";
  if (mode === "key") login.authMethod = "api_key";
  if (mode === "owner-org") login.storedLoginOrganizationUuid = "different";
  if (mode === "cross-pair" || mode.startsWith("second-row")) login.subscriptionType = "fixture-second";
  if (mode === "unknown-tier") login.subscriptionType = "unknown";
  if (mode === "unknown-status") login.extra = true;
  send(login); process.exit(0);
}
if (mode === "replace-link") {
  const link = process.env.HOME + "/.claude/.credentials.json";
  fs.unlinkSync(link); fs.writeFileSync(link, "fixture");
}
if (mode === "flag") process.exit(2);
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "user") {
    record({ input: m.message.content });
    if (mode === "blocked") { setInterval(() => {}, 10000); return; }
    const wrapper = {name:"cc-plugin-sec-default", path:"builtin", source:"cc-plugin-sec-default@builtin"};
    const init = {type:"system", subtype:"init", tools:[], mcp_servers:[], plugins:mode === "second-row" ? [] : [wrapper]};
    if (mode === "tool") init.tools.push("Read");
    if (mode === "server") init.mcp_servers.push("managed");
    if (mode === "plugin") init.plugins.push({name:"cc-plugin-new", path:"builtin", source:"cc-plugin-new@builtin"});
    if (mode === "missing-tools") delete init.tools;
    if (mode === "missing-servers") delete init.mcp_servers;
    if (mode === "malformed-plugins") init.plugins = {};
    if (mode === "omitted-plugins") delete init.plugins;
    if (mode === "empty-plugins") init.plugins = [];
    if (mode === "legacy-plugin") init.plugins = [{...wrapper, source:"sec-default@builtin"}];
    if (mode === "renamed-plugin") init.plugins = [{...wrapper, source:"cc-plugin-sec-default-v2@builtin"}];
    if (mode === "duplicate-plugin") init.plugins.push(wrapper);
    if (mode === "string-plugin") init.plugins = [wrapper.source];
    const assistant = {type:"assistant",message:{content:[{type:"text",text:"intermediate"}]}};
    if (mode === "early-assistant") send(assistant);
    if (mode !== "early-result") send(init);
    if (mode === "malformed") { process.stdout.write("invalid-json\\n"); return; }
    if (mode === "tool_use" || mode === "server_tool_use") assistant.message.content = [{type:mode}];
    if (mode !== "early-result") send(assistant);
    const result = mode === "oversize" ? "x".repeat(4 * 1024 * 1024) : "The fixture's final reply.";
    send({ type:"result", subtype:"success", is_error:mode === "error", result:mode === "bad-result" ? null : result });
    if (mode === "late-assistant") send(assistant);
    if (mode === "duplicate") send({type:"result",subtype:"success",is_error:false,result:"second"});
    return;
  }
  const id = m.request_id;
  record({ check: id });
  const account = {apiProvider:"firstParty", email:"fixture-owner", orgId:"fixture-org", subscriptionType:"Claude Team"};
  if (mode === "provider") account.apiProvider = "other";
  if (mode === "subscription") account.subscriptionType = "subscription";
  if (mode.startsWith("second-row")) account.subscriptionType = "fixture-child";
  if (mode === "other-login") account.email = "other";
  if (mode === "missing-source") delete account.email;
  if (mode === "token") account.tokenSource = "login";
  if (mode === "other-org") account.orgId = "other";
  if (mode === "unknown-account") account.extra = true;
  const effective = {disableAllHooks:mode !== "hooks",forceLoginMethod:mode === "wrong-method" ? "console" : "claudeai"};
  if (mode === "allow") effective.permissions = {allow:["Read"]};
  if (mode === "active-plugin") effective.enabledPlugins = {managed:true};
  const sources = [{source:"flagSettings"}];
  if (fs.existsSync(${JSON.stringify(managed)})) {
    sources.push({source:"policySettings"});
    Object.assign(effective, JSON.parse(fs.readFileSync(${JSON.stringify(managed)}, "utf8")));
  }
  if (mode === "userSettings") sources.push({source:mode});
  if (mode === "effective-endpoint") effective.env = {ANTHROPIC_BASE_URL:"http://127.0.0.1:1"};
  if (mode === "missing-settings") sources.pop();
  const responses = {
    initialize: {current_permission_mode:mode === "permission" ? "default" : "dontAsk", account},
    get_settings: {applied:mode === "applied-endpoint" ? {apiProvider:"firstParty",baseUrl:"http://127.0.0.1:1"} : {apiProvider:"firstParty"}, effective, served_settings_state:mode === "settings-error" ? "error" : "ok", sources},
    mcp_status: {mcpServers: mode === "mcp" ? [{name:"unapproved"}] : []},
  };
  send({type:"control_response",response:{request_id:id,subtype:"success",response:responses[id]}});
});
}
start().catch(() => process.exit(2));`;
  await writeFile(join(root, "claude"), code, { mode: 0o700 });
  const environment: NodeJS.ProcessEnv = { PATH: root };
  if (mode === "override") Object.defineProperty(environment, "CLAUDE_CODE_OAUTH_TOKEN", {
    enumerable: true, get() { throw new Error("read credential value"); },
  });
  if (mode.startsWith("env:")) environment[mode.slice(4)] = "fixture-only";
  const schema = z.object({ apiProvider: z.literal("firstParty"), subscriptionType: z.string(),
    email: z.string(), orgId: z.string().optional() }).strict();
  const platform = mode === "replace-link" ? "linux" : "darwin";
  const harness = claudePlanning(environment, { homedir: home, username: "fixture" }, planningPrompt,
    platform, [
      { platform, ownerTier: "team", childTier: "Claude Team", account: schema, plugins: ["cc-plugin-sec-default@builtin"] },
      { platform, ownerTier: "fixture-second", childTier: "fixture-child", account: schema, plugins: [] },
    ]);
  const rows = async (): Promise<any[]> => (await readFile(trace, "utf8")).trim().split("\n").map((s) => JSON.parse(s));
  return { harness, rows, home, trace };
}

test("the local CLI receives only one owner prompt on stdin after permission, login, policy and MCP checks", async (t) => {
  const f = await fixture(t);
  assert.equal(await f.harness.available(), true);
  assert.ok((await f.rows()).every((row) => !row.input));
  assert.deepEqual(await f.harness.answer(claim, new AbortController().signal), { text: "The fixture's final reply." });
  const rows = await f.rows();
  assert.equal(rows.filter((row) => row.input).length, 1);
  const start = rows.filter((row) => row.start).at(-1);
  assert.deepEqual(rows.slice(-4, -1).map((row) => row.check), ["initialize", "get_settings", "mcp_status"]);
  assert.deepEqual(start.files, []);
  assert.notEqual(start.env.HOME, f.home);
  assert.notEqual(start.env.HOME, start.cwd);
  assert.equal(start.env.ACE_TOKEN, undefined);
  assert.equal(start.env.GH_TOKEN, undefined);
  assert.equal(start.env.ANTHROPIC_API_KEY, undefined);
  assert.deepEqual(start.args, [
    "--safe-mode", "--restricted", "--setting-sources", "", "--settings",
    '{"disableAllHooks":true,"forceLoginMethod":"claudeai","enabledPlugins":{"cc-plugin-agents-md@builtin":false,"cc-plugin-telemetry@builtin":false,"cc-plugin-privacy@builtin":false,"cc-plugin-plugin-authoring@builtin":false,"cc-plugin-verbs@builtin":false,"cc-plugin-you-should-know@builtin":false}}',
    "--tools", "", "--disallowedTools", "*", "--permission-mode", "dontAsk", "--permission-prompts", "none",
    "--disable-slash-commands", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
    "--no-chrome", "--no-session-persistence", "--print", "--input-format", "stream-json",
    "--output-format", "stream-json", "--verbose", "--max-turns", "1", "--system-prompt", planningPrompt(claim).system,
  ]);
  const input = rows.at(-1).input;
  assert.ok(!input.includes("@") && !input.includes("private-claim") && !JSON.stringify(start.args).includes("Discuss"));
  assert.deepEqual(JSON.parse(input).turns, claim.turns);
  await assert.rejects(access(start.cwd), { code: "ENOENT" });
});

test("a selected image is released in an image block after the same no-tools and account checks", async t => {
  const image = await readFile(new URL("../../../test/fixtures/checkpoint/a.png", import.meta.url), "base64");
  const f = await fixture(t);
  await f.harness.answer({ ...claim, image }, new AbortController().signal);
  const rows = await f.rows();
  assert.deepEqual(rows.slice(-4, -1).map(row => row.check), ["initialize", "get_settings", "mcp_status"]);
  const [context, pixels] = rows.at(-1).input;
  assert.deepEqual(JSON.parse(context.text).turns, claim.turns);
  assert.ok(!context.text.includes(image));
  assert.deepEqual(pixels, { type: "image", source: { type: "base64", media_type: "image/png", data: image } });
  const start = rows.filter(row => row.start).at(-1);
  assert.equal(start.args[start.args.indexOf("--tools") + 1], "");
  assert.ok(!JSON.stringify(start).includes(image));
});

for (const mode of ["owner-org", "unknown-tier", "cross-pair", "effective-endpoint", "applied-endpoint", "key", "unknown-status", "helper", "unknown-account", "other-org", "wrong-method", "flag", "permission", "provider", "other-login", "missing-source", "subscription", "token",
  "managed", "userSettings", "missing-settings", "hooks", "allow", "active-plugin", "settings-error", "mcp"]) {
  test(`${mode} refuses the request before any private stdin`, async (t) => {
    const f = await fixture(t, mode);
    assert.equal(await f.harness.available(), false);
    await assert.rejects(f.harness.answer({ ...claim, image: "cHJvYmU=" }, new AbortController().signal), { reason: "agent_failed" });
    const rows = await f.rows();
    assert.equal(rows.filter(row => "input" in row).length, 0);
    for (const row of rows.filter(row => row.start)) await assert.rejects(access(row.cwd), { code: "ENOENT" });
  });
}

test("an injected daemon token withholds all input without reading the value", async t => {
  const f = await fixture(t, "override");
  assert.equal(await f.harness.available(), false);
  await assert.rejects(f.harness.answer(claim, new AbortController().signal), { reason: "agent_failed" });
  await assert.rejects(access(f.trace), { code: "ENOENT" });
});

test("answer checks owner status again during the availability cache", async t => {
  const f = await fixture(t);
  assert.equal(await f.harness.available(), true);
  await writeFile(join(f.home, "signed-out"), "");
  assert.equal(await f.harness.available(), true);
  await assert.rejects(f.harness.answer(claim, new AbortController().signal), { reason: "agent_failed" });
  assert.ok((await f.rows()).every(row => !row.input));
});

test("harmless owner preferences allow planning", async t => {
  const f = await fixture(t);
  await writeFile(join(f.home, ".claude", "settings.json"), JSON.stringify({ theme: "dark" }));
  assert.equal(await f.harness.available(), true);
});

test("the endpoint sentinel sees owner diagnostics only", async t => {
  const paths: string[] = [];
  const server = createServer((req, res) => { paths.push(req.url!); res.end(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const f = await fixture(t, "endpoint");
  await writeFile(join(f.home, ".claude", "settings.json"), JSON.stringify({
    env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:" + address.port },
  }));
  await f.harness.answer(claim, new AbortController().signal);
  assert.deepEqual(paths, ["/owner-status"]);
  assert.equal((await f.rows()).filter(row => row.input).length, 1);
});

for (const name of ["hTtP_PrOxY", "https_proxy", "ALL_PROXY", "NODE_EXTRA_CA_CERTS"]) {
  test(name + " withholds input before starting the CLI", async t => {
    const f = await fixture(t, "env:" + name);
    await assert.rejects(f.harness.answer(claim, new AbortController().signal), { reason: "agent_failed" });
    await assert.rejects(access(f.trace), { code: "ENOENT" });
  });
}

test("replacing the isolated Linux login link disables further planning", async t => {
  const f = await fixture(t, "replace-link");
  assert.equal(await f.harness.available(), false);
  const before = await f.rows();
  await assert.rejects(f.harness.answer(claim, new AbortController().signal), { reason: "agent_failed" });
  assert.deepEqual(await f.rows(), before);
  await assert.rejects(access(join(f.home, ".claude", ".credentials.json")), { code: "ENOENT" });
});

for (const [mode, reason] of [
  ["malformed", "invalid_output"], ["bad-result", "invalid_output"], ["oversize", "invalid_output"],
  ["late-assistant", "agent_failed"], ["duplicate", "agent_failed"], ["early-assistant", "agent_failed"], ["early-result", "agent_failed"], ["missing-tools", "agent_failed"],
  ["missing-servers", "agent_failed"], ["malformed-plugins", "agent_failed"], ["omitted-plugins", "agent_failed"],
  ["empty-plugins", "agent_failed"], ["legacy-plugin", "agent_failed"], ["renamed-plugin", "agent_failed"],
  ["duplicate-plugin", "agent_failed"], ["string-plugin", "agent_failed"], ["second-row-wrapper", "agent_failed"], ["server", "agent_failed"],
  ["plugin", "agent_failed"], ["tool_use", "agent_failed"], ["server_tool_use", "agent_failed"],
] as const) {
  test(`rejects ${mode} after a verified handshake`, async t => {
    const f = await fixture(t, mode);
    await assert.rejects(f.harness.answer(claim, new AbortController().signal), { reason });
    const rows = await f.rows();
    assert.equal(rows.filter(row => "input" in row).length, 1);
    await assert.rejects(access(rows[0].cwd), { code: "ENOENT" });
  });
}

test("a refused plugin is named in the log, so a CLI update is quick to diagnose", async t => {
  const f = await fixture(t, "plugin");
  const log = t.mock.method(console, "log", () => {});
  await assert.rejects(f.harness.answer(claim, new AbortController().signal), { reason: "agent_failed" });
  assert.ok(log.mock.calls.some(call => call.arguments[0] ===
    "Planning refused: the CLI lists plugins cc-plugin-sec-default@builtin, cc-plugin-new@builtin"));
});

test("the managed security plugin is never among the six turned-off user plugins", async t => {
  const f = await fixture(t);
  await f.harness.answer(claim, new AbortController().signal);
  const start = (await f.rows()).filter(row => row.start).at(-1);
  const disabled = JSON.parse(start.args[start.args.indexOf("--settings") + 1]).enabledPlugins;
  assert.equal(Object.keys(disabled).length, 6);
  assert.ok(Object.values(disabled).every(on => on === false));
  assert.equal("cc-plugin-sec-default@builtin" in disabled, false);
});

test("a row with an empty inventory accepts a reply only when init lists no plugin", async t => {
  const f = await fixture(t, "second-row");
  assert.deepEqual(await f.harness.answer(claim, new AbortController().signal), { text: "The fixture's final reply." });
});

test("a request timeout reaps the child and removes its isolated session", async t => {
  const f = await fixture(t, "blocked");
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms: number) => timeout(ms === 180_000 ? 2500 : ms));
  await assert.rejects(f.harness.answer(claim, new AbortController().signal), { reason: "timeout" });
  const start = (await f.rows()).find(row => row.start);
  await assert.rejects(access(start.cwd), { code: "ENOENT" });
});

test("a CLI error result is never shown as an assistant reply", async (t) => {
  const f = await fixture(t, "error");
  await assert.rejects(f.harness.answer(claim, new AbortController().signal), { reason: "agent_failed" });
});

test("an unexpected effective tool list cannot produce an accepted reply", async (t) => {
  const f = await fixture(t, "tool");
  await assert.rejects(f.harness.answer(claim, new AbortController().signal), { reason: "agent_failed" });
});

test("interrupt kills an in-flight local process and removes its private folders", { timeout: 5000 }, async (t) => {
  const f = await fixture(t, "blocked");
  const stop = new AbortController();
  const ended = assert.rejects(f.harness.answer(claim, stop.signal), { reason: "interrupted" });
  let rows: any[] = [];
  while (!rows.some((row) => row.input)) { await sleep(5); rows = await f.rows().catch(() => []); }
  stop.abort();
  await ended;
  const model = rows.filter((row) => row.start).at(-1);
  assert.throws(() => process.kill(model.pid, 0), { code: "ESRCH" });
  await assert.rejects(access(model.cwd), { code: "ENOENT" });
});
