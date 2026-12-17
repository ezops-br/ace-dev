import type { IncomingMessage, ServerResponse } from "node:http";
import { mcpHttpHandler } from "./adapters/sdk-server.js";
import type { Authenticate, Tool } from "./domain/tool.js";
import { mcpRoute } from "./entrypoints/http.js";

export function mcpOverHttp<Caller>(
  tools: Tool<Caller>[],
  instructions: string,
  authenticate: Authenticate<Caller>,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return mcpRoute(authenticate, mcpHttpHandler(tools, instructions));
}
