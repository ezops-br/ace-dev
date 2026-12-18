import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { type Closing, planningServer, postgresTest } from "./planning-server.js";

test("test servers listen on their own ports, keep the first web origin and stop with the test", postgresTest, async (t) => {
  // Every server child the fixture starts, in order: the first server, its replica, its replacement.
  const servers: Closing[] = [];
  await t.test("a server, a replica and a restart", async (st) => {
    const fixture = await planningServer(st, {}, (closing) => servers.push(closing));
    const { request, expect } = fixture;
    const first = fixture.url;
    const replica = await fixture.replica();
    await fixture.restart();
    const ports = [first, replica, fixture.url].map((url) => new URL(url).port);
    assert.notEqual(ports[0], ports[1]);
    assert.notEqual(ports[1], ports[2]);
    assert.equal(servers.length, 3);
    const original = await servers[0]!(5000);
    assert.ok(original && (original.code !== null || original.signal !== null), "the restarted server closed");
    assert.deepEqual(await Promise.all(servers.slice(1).map((closing) => closing(0))), [null, null]);

    const project = (await expect<{ id: number }>(201, request("POST", "/projects", { name: "Ports" }))).id;
    const agent = await expect<{ id: number }>(201, request("POST", "/agents", { name: "Planner", start: "hand" }));
    const { token } = await expect<{ token: string }>(201, request("POST", "/agents/" + agent.id + "/tokens", {}));
    // Each running server links its planning room on the first server's web origin.
    for (const url of [replica, fixture.url]) {
      const sdk = new Client({ name: "ports-test", version: "1.0" });
      await sdk.connect(
        new StreamableHTTPClientTransport(new URL("/mcp", url), { requestInit: { headers: { authorization: "Bearer " + token } } }),
      );
      st.after(() => sdk.close());
      const reply = CallToolResultSchema.parse(
        await sdk.callTool({
          name: "planning_create_intake",
          arguments: { projectId: project, brief: "Ports", audience: "creator_private", clientRequestId: randomUUID() },
        }),
      );
      const item = reply.content[0];
      assert.ok(item?.type === "text" && !reply.isError, JSON.stringify(reply));
      assert.equal(new URL(JSON.parse(item.text).roomUrl).origin, first);
    }
  });
  for (const closing of servers) assert.ok(await closing(10000), "every server closed with its test");
});
