import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACE_SERVER_NAME,
  BAD_SERVER_NAME,
  BAD_SERVER_TOKEN,
  BAD_SERVER_URL,
  BY_HAND_NO_SERVER,
  MAX_SERVER_NAME,
  MAX_SERVER_TOKEN,
  NO_SERVER_NAME,
  NO_SERVER_URL,
  PLAIN_HTTP_ONLY_HERE,
  SECRET_IN_URL,
  authorizationOf,
  checkMayAddServer,
  checkServerName,
  checkServerUrl,
  nameTaken,
} from "./mcp-server.js";
import { InvalidUser } from "./user.js";

test("only an agent ACE starts gets a new server", () => {
  checkMayAddServer("computer");
  checkMayAddServer("cloud");
  assert.throws(() => checkMayAddServer("hand"), new InvalidUser(BY_HAND_NO_SERVER));
});

test("a server name is 1 to 32 of a-z, 0-9, - and _, trimmed", () => {
  assert.equal(checkServerName("  deep_wiki-2\n", []), "deep_wiki-2");
  assert.equal(checkServerName("a".repeat(MAX_SERVER_NAME), []).length, MAX_SERVER_NAME);
  for (const empty of ["", "   "]) assert.throws(() => checkServerName(empty, []), new InvalidUser(NO_SERVER_NAME));
  for (const bad of ["a".repeat(MAX_SERVER_NAME + 1), "Linear", "two words", "a.b", "a/b", "ação"]) {
    assert.throws(() => checkServerName(bad, []), new InvalidUser(BAD_SERVER_NAME), bad);
  }
});

test("a server is never named ace, and a name is used once in an agent", () => {
  assert.throws(() => checkServerName("ace", []), new InvalidUser(ACE_SERVER_NAME));
  assert.throws(() => checkServerName(" docs ", ["wiki", "docs"]), new InvalidUser(nameTaken("docs")));
  assert.equal(nameTaken("docs"), "This agent already has a server named docs.");
  assert.equal(checkServerName("docs", ["wiki", "docs-2"]), "docs");
  // Another agent's server of this name is not in `taken`: each agent has its own names.
  assert.equal(checkServerName("ace-docs", []), "ace-docs");
});

test("a server address is https, or http on this computer only, kept in its normal form", () => {
  assert.equal(checkServerUrl(" https://mcp.example.com/mcp "), "https://mcp.example.com/mcp");
  assert.equal(checkServerUrl("HTTPS://MCP.Example.com"), "https://mcp.example.com/");
  assert.equal(checkServerUrl("http://localhost:8080/mcp"), "http://localhost:8080/mcp");
  assert.equal(checkServerUrl("http://127.0.0.1:9000/mcp"), "http://127.0.0.1:9000/mcp");
  for (const empty of ["", "  "]) assert.throws(() => checkServerUrl(empty), new InvalidUser(NO_SERVER_URL));
  for (const bad of ["mcp.example.com", "ftp://example.com", "ws://localhost/mcp", "https://"]) {
    assert.throws(() => checkServerUrl(bad), new InvalidUser(BAD_SERVER_URL), bad);
  }
  for (const bad of ["http://mcp.example.com/mcp", "http://192.168.0.2/mcp", "http://[::1]/mcp"]) {
    assert.throws(() => checkServerUrl(bad), new InvalidUser(PLAIN_HTTP_ONLY_HERE), bad);
  }
});

test("a server address holds no user, password, query or fragment", () => {
  for (const bad of [
    "https://user@mcp.example.com/mcp",
    "https://user:made-up-pass@mcp.example.com/mcp",
    "https://:made-up-pass@mcp.example.com/mcp",
    "https://mcp.example.com/mcp?key=made-up-value",
    "https://mcp.example.com/mcp?",
    "https://mcp.example.com/mcp#part",
    "https://mcp.example.com/mcp#",
  ]) {
    assert.throws(() => checkServerUrl(bad), new InvalidUser(SECRET_IN_URL), bad);
  }
});

test("a token is kept as the Authorization value; no token, or only spaces, means none", () => {
  assert.equal(authorizationOf("  plain-made-up-token_1\n"), "Bearer plain-made-up-token_1");
  assert.equal(authorizationOf(undefined), null);
  assert.equal(authorizationOf(""), null);
  assert.equal(authorizationOf("   "), null);
  assert.equal(authorizationOf("a".repeat(MAX_SERVER_TOKEN)), `Bearer ${"a".repeat(MAX_SERVER_TOKEN)}`);
  for (const bad of ["Bearer made-up", "two words", "line\nbreak", "a".repeat(MAX_SERVER_TOKEN + 1)]) {
    assert.throws(() => authorizationOf(bad), new InvalidUser(BAD_SERVER_TOKEN), bad);
  }
});
