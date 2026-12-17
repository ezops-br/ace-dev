import assert from "node:assert/strict";
import { test } from "node:test";
import { boardPath, cardPath, requestedProductLink, withLinkSuffix, workspacePath } from "./product-links.ts";

test("canonical links keep board filters and the comment fragment when the key changes", () => {
  assert.equal(workspacePath(1, "acme-studio"), "/workspaces/acme-studio");
  assert.deepEqual(
    withLinkSuffix(boardPath(1, 2, "acme-studio", "NEXT"), new URL("https://ace.example/workspaces/acme-studio/projects/OLD?q=filter&assignee=none")),
    { pathname: "/workspaces/acme-studio/projects/NEXT", search: "?q=filter&assignee=none", hash: "" },
  );
  assert.deepEqual(
    withLinkSuffix(cardPath(1, 2, 7, "acme-studio", "NEXT"), new URL("https://ace.example/w/1/cards/7?comment=3#comment-3")),
    { pathname: "/workspaces/acme-studio/projects/NEXT/cards/NEXT-007", search: "?comment=3", hash: "#comment-3" },
  );
  assert.equal(cardPath(1, 2, 7), "/w/1/cards/7");
});

test("sign-in can resume a readable product link with its query and fragment", () => {
  const card = "/workspaces/acme--2/projects/OLD/cards/OLD-007?comment=3#comment-3";
  assert.equal(requestedProductLink(card), card);
  for (const other of ["//acme.example", "/workspaces/acme/../admin", "/workspaces/acme/projects/OLD/chat"]) {
    assert.equal(requestedProductLink(other), null);
  }
});
