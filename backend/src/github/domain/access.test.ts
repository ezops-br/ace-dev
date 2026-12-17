import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Elsewhere,
  NotAllowed,
  checkMayConnect,
} from "./access.js";

test("only an owner connects a workspace to GitHub", () => {
  assert.doesNotThrow(() => checkMayConnect("owner"));
  assert.throws(() => checkMayConnect("member"), { constructor: NotAllowed, message: "Only an owner of the workspace can connect it to GitHub." });
});

test("an installation of another workspace is refused without naming that workspace", () => {
  assert.equal(
    new Elsewhere().message,
    "This GitHub account is already connected to another ACE workspace. An installation serves one workspace only. To move it, that workspace must disconnect it first.",
  );
});
