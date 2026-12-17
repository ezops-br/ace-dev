import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";

const assets = new Map([
  ["/api/install/connect.sh", new URL("../../../install/connect.sh", import.meta.url)],
  ["/api/install/connect.ps1", new URL("../../../install/connect.ps1", import.meta.url)],
  ["/api/install/daemon.mjs", new URL("../../../dist/daemon.mjs", import.meta.url)],
]);

/** These three public files contain only the installer and the daemon shipped with this server. */
export async function installerAsset(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const asset = assets.get(req.url ?? "");
  if (!asset) return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return true;
  }
  const body = await readFile(asset);
  res.writeHead(200, {
    "Content-Type": asset.pathname.endsWith(".mjs") ? "text/javascript; charset=utf-8" : "text/plain; charset=utf-8",
    "Content-Length": body.length,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-cache",
  }).end(req.method === "GET" ? body : undefined);
  return true;
}
