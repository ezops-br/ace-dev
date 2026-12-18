// Local protocol fixture for result acceptance. Loaded only by tests via Node --import.
import { createServer } from "node:http";
import { once } from "node:events";

const json = (res, status, data) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
};
const service = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const url = new URL(req.url, "http://localhost");
  const route = url.pathname;
  if (route.match(/^\/repos\/acme\/(app|empty|denied|pending)\/installation$/))
    return json(res, 200, { id: 72, permissions: { deployments: "read" } });
  if (route === "/app/installations/72/access_tokens") {
    const data = JSON.parse(raw),
      perm = Object.keys(data.permissions);
    if (
      data.repositories.length !== 1 ||
      perm.length !== 1 ||
      data.permissions[perm[0]] !== "read" ||
      !["pull_requests", "deployments"].includes(perm[0])
    )
      return json(res, 403, {});
    return json(res, 201, { token: data.repositories[0] + ":" + perm[0] });
  }
  if (route === "/repos/acme/app/deployments" && req.headers.authorization === "Bearer app:deployments")
    return json(res, 200, [
      { id: 88, ref: "v1.2", sha: "b".repeat(40), environment: "staging", created_at: "2026-10-01T09:00:00Z" },
    ]);
  if (route === "/repos/acme/app/deployments/88/statuses" && req.headers.authorization === "Bearer app:deployments")
    return json(res, 200, [
      { state: "success", created_at: "2026-10-01T09:01:00Z", log_url: "https://github.com/acme/app/deployments" },
    ]);
  if (route === "/repos/acme/pending/deployments" && req.headers.authorization === "Bearer pending:deployments")
    return json(res, 200, [
      { id: 33, environment: "preview", ref: "next", sha: "c".repeat(40), created_at: "2026-10-01T09:00:00Z" },
    ]);
  if (
    route === "/repos/acme/pending/deployments/33/statuses" &&
    req.headers.authorization === "Bearer pending:deployments"
  )
    return json(res, 200, []);
  if (route === "/repos/acme/empty/deployments" && req.headers.authorization === "Bearer empty:deployments")
    return json(res, 200, []);
  if (route === "/repos/acme/denied/deployments") return json(res, 403, {});
  if (req.headers.authorization === "Bearer app:pull_requests" && route === "/repos/acme/app/pulls/7")
    return json(res, 200, {
      state: "open",
      draft: false,
      merged_at: null,
      mergeable: false,
      base: { ref: "main" },
      head: { sha: "7".repeat(40) },
      title: "Repair the invoice filter",
    });
  if (req.headers.authorization === "Bearer app:pull_requests" && route === "/repos/acme/app/pulls/7/reviews")
    return json(res, 200, [{ id: 51, user: { login: "reviewer" }, state: "CHANGES_REQUESTED" }]);
  return json(res, 404, {});
});
service.listen(0, "127.0.0.1");
await once(service, "listening");
service.unref();
const local = "http://127.0.0.1:" + service.address().port;
const ordinary = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname === "api.github.com")
    return ordinary(local + url.pathname + url.search, init);
  if (["localhost", "127.0.0.1"].includes(url.hostname)) return ordinary(input, init);
  throw new Error("Unexpected external provider in result fixture");
};
