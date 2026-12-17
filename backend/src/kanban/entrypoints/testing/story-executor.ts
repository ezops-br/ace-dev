import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { httpAce } from "../../../daemon/adapters/http-ace.js";
import { daemon } from "../../../daemon/application/daemon.js";

/** A real daemon loop and HTTP client. The test drives each agent's MCP turn at its terminal boundary. */
export function storyExecutor(url: string, computerToken: string) {
  const tokens = new Map<number, string>();
  const loop = daemon(
    httpAce(url, computerToken),
    {
      engines: ["claude", "codex"],
      installed: async () => true,
      start: async ({ message, mcpConfig }) => { tokens.set(Number(message), mcpConfig); return `t${message}`; },
      look: async () => ({ ended: false, ending: null, question: null, status: "working", turn: 0 }),
      screen: async () => "", press: async () => {}, stop: async () => {},
      entry: async () => null, remove: async () => {},
    },
    {
      removeLeftovers: async () => {},
      make: async () => "/fixture",
      remove: async () => {},
    },
    { write: async (_engine, token) => token, remove: async () => {}, removeLeftovers: async () => {} },
    { check: async () => "ready" },
    { now: Date.now, sleep: (ms, signal) => delay(ms, undefined, { signal }) },
    { firstMessage: String, secrets: [], log: () => {}, pollMs: 20 },
  );
  const running = loop.run();
  return {
    async turn(cardId: number) {
      for (let n = 0; n < 250 && !tokens.has(cardId); n++) await delay(20);
      const token = tokens.get(cardId);
      assert.ok(token, `This executor did not start card #${cardId}.`);
      tokens.delete(cardId);
      return token;
    },
    async stop() { loop.stop(); await running; },
  };
}
