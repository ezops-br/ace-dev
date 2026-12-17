import assert from "node:assert/strict";
import { test } from "node:test";
import { CONNECTED_SECONDS, InvalidComputer, MAX_COMPUTER_NAME, computerName, isConnected, opens } from "./computer.js";

test("a computer token opens the daemon routes only", () => {
  assert.equal(opens({ computer: true }, "daemon"), true);
  assert.equal(opens({ computer: true }, "mcp"), false);
});

test("an agent token and a run token open the MCP tools, never the daemon routes", () => {
  assert.equal(opens({ computer: false }, "mcp"), true);
  assert.equal(opens({ computer: false }, "daemon"), false);
});

test(`a computer is connected when it was seen in the last ${CONNECTED_SECONDS} seconds`, () => {
  const now = new Date("2026-01-01T00:01:00Z");
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);
  assert.equal(isConnected(ago(0), now), true);
  assert.equal(isConnected(ago(CONNECTED_SECONDS), now), true);
  assert.equal(isConnected(ago(CONNECTED_SECONDS + 1), now), false);
  assert.equal(isConnected(null, now), false);
});

test("a computer name is trimmed, not empty and not too long", () => {
  assert.equal(computerName("  My MacBook "), "My MacBook");
  assert.throws(() => computerName("  "), InvalidComputer);
  assert.equal(computerName("x".repeat(MAX_COMPUTER_NAME)).length, MAX_COMPUTER_NAME);
  assert.throws(() => computerName("x".repeat(MAX_COMPUTER_NAME + 1)), /at most 60 characters/);
});
