import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Tool } from "../domain/tool.js";

export type McpHandler<Caller> = (
  req: IncomingMessage,
  res: ServerResponse,
  caller: Caller,
) => Promise<void>;

/** Stateless: each request gets its own SDK server and transport, as the SDK docs show. */
export function mcpHttpHandler<Caller>(tools: Tool<Caller>[], instructions: string): McpHandler<Caller> {
  return async (req, res, caller) => {
    const server = new McpServer({ name: "ace", version: "0.1.0" }, { instructions });
    for (const tool of tools) {
      server.registerTool(
        tool.name,
        { description: tool.description, inputSchema: tool.inputSchema },
        async (input) => ({ content: [{ type: "text", text: await tool.handler(input, caller) }] }),
      );
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  };
}
