import type { IncomingMessage, ServerResponse } from "node:http";
import type { Authenticate } from "../domain/tool.js";

type Handler<Caller> = (req: IncomingMessage, res: ServerResponse, caller: Caller) => Promise<void>;

/** The handler for the MCP path. The program that owns the HTTP server sends that path here. */
export function mcpRoute<Caller>(authenticate: Authenticate<Caller>, handleMcp: Handler<Caller>) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" }).end();
      return;
    }
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const caller = token ? await authenticate(token) : null;
    if (caller === null) {
      res.writeHead(401, { "www-authenticate": "Bearer" }).end();
    } else {
      await handleMcp(req, res, caller);
    }
  };
}
