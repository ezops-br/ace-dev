import assert from "node:assert/strict";
import { test } from "node:test";
import type { Member } from "../../api.ts";
import { TOOLS, agentsSubtitle, defaultAgentPlaceholder, pickedDefaultAgent, startWords, waitsForDefault } from "./agents.ts";

test("a way to start reads in a sentence with a small first letter", () => {
  assert.equal(startWords("computer"), "by a computer");
  assert.equal(startWords("cloud"), "in the cloud");
  assert.equal(startWords("hand"), "by hand");
});

test("the manual setup dialog offers Claude Code, Codex and Grok Build", () => {
  assert.deepEqual(TOOLS.map(tool => tool.name), ["Claude Code", "Codex", "Grok Build"]);
  const url = "http://127.0.0.1:3000/mcp";
  for (const tool of TOOLS.filter(tool => tool.name !== "Grok Build")) {
    const lines = tool.lines(url, "<TOKEN>");
    assert.ok(lines.includes(url), tool.name);
    assert.ok(lines.includes("Bearer <TOKEN>"), tool.name);
  }
});

test("Grok Build shows a placeholder and explains where to configure and revoke access", () => {
  const grok = TOOLS.find(tool => tool.name === "Grok Build")!;
  const url = "http://127.0.0.1:3000/mcp";
  assert.deepEqual(JSON.parse(grok.lines(url, "<UNUSED>")), {
    mcpServers: { ace: { url, headers: { Authorization: "Bearer <ACE_AGENT_TOKEN>" } } },
  });
  assert.match(grok.where, /~\/\.cursor\/mcp\.json/);
  assert.match(grok.where, /remove the ace entry/);
  assert.match(grok.where, /Delete beside the token/);
});

test("with no default agent the selector asks to choose one, and says Loading… only until the preference is in", () => {
  assert.equal(defaultAgentPlaceholder({ managedAgentId: null, defaultAgentId: null }, false), "Choose a default agent");
  assert.equal(defaultAgentPlaceholder(undefined, false), "Loading…");
  assert.equal(defaultAgentPlaceholder(undefined, true), "Unavailable");
  assert.equal(defaultAgentPlaceholder({ managedAgentId: null, defaultAgentId: 7 }, false), null);
  assert.equal(defaultAgentPlaceholder({ managedAgentId: 3, defaultAgentId: 3 }, false), null);
});

test("picking the empty option of the selector saves nothing, never the agent 0", () => {
  assert.equal(pickedDefaultAgent(""), null);
  assert.equal(pickedDefaultAgent("7"), 7);
});

test("My agents names ACE only when the server has the workspace's ACE agent", () => {
  assert.equal(agentsSubtitle(null), "Add and manage agents for your cards.");
  assert.equal(agentsSubtitle(undefined), "Add and manage agents for your cards.");
  assert.equal(agentsSubtitle(3), "Assign cards to ACE or to an agent you manage.");
});

test("the new card dialog reads the members again only while a chosen default agent is missing from them", () => {
  const bot: Member = { id: 7, name: "Bot", kind: "agent", ownerId: 1, start: "computer" };
  assert.equal(waitsForDefault(null, []), false);
  assert.equal(waitsForDefault(null, undefined), false);
  assert.equal(waitsForDefault(undefined, []), false);
  assert.equal(waitsForDefault(7, [bot]), false);
  assert.equal(waitsForDefault(7, []), true);
  assert.equal(waitsForDefault(7, undefined), true);
});
