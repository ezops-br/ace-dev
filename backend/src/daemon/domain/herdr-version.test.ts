import assert from "node:assert/strict";
import { test } from "node:test";
import { supportsHerdrVersion } from "./herdr-version.js";

test("the packaged daemon accepts the minimum Herdr release and newer releases", () => {
  for (const version of ["0.1.23", "0.1.24", "0.1.100", "0.2.0", "1.0.0"]) {
    assert.ok(supportsHerdrVersion(`hc ${version}\n`), version);
  }
  for (const version of ["0.0.99", "0.1.9", "0.1.22"]) {
    assert.equal(supportsHerdrVersion(`hc ${version}`), false, version);
  }
});

test("the packaged daemon rejects output without a complete Herdr release", () => {
  for (const output of ["", "unknown", "other 1.0.0", "hc 1.2", "hc 1.2.x", "hc 0.1.23-rc.1"]) {
    assert.equal(supportsHerdrVersion(output), false, output);
  }
});
