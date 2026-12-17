import assert from "node:assert/strict";
import { test } from "node:test";
import { KEY_NOT_PEM, settingsProblem } from "./settings.js";

const all = { slug: "s", clientId: "c", clientSecret: "x", privateKey: "k" };

test("all four settings, or none, are fine; an empty value counts as missing", () => {
  assert.equal(settingsProblem(all), null);
  assert.equal(settingsProblem({}), null);
  assert.equal(settingsProblem({ slug: "", clientId: "", clientSecret: "", privateKey: "" }), null);
});

test("with only some settings, the sentence names the missing ones", () => {
  assert.equal(
    settingsProblem({ slug: "s", clientId: "c" }),
    "Set all four GitHub App settings, or none: GITHUB_APP_CLIENT_SECRET and GITHUB_APP_PRIVATE_KEY are missing.",
  );
  assert.equal(
    settingsProblem({ ...all, privateKey: "" }),
    "Set all four GitHub App settings, or none: GITHUB_APP_PRIVATE_KEY is missing.",
  );
  assert.equal(
    settingsProblem({ clientSecret: "x" }),
    "Set all four GitHub App settings, or none: GITHUB_APP_SLUG, GITHUB_APP_CLIENT_ID and GITHUB_APP_PRIVATE_KEY are missing.",
  );
});

test("the key sentence names the setting and both .env forms, never a value", () => {
  assert.equal(
    KEY_NOT_PEM,
    "GITHUB_APP_PRIVATE_KEY is not a private key in PEM form. Its line breaks are often lost: in .env, write the key in single quotes over several lines, or in double quotes with \\n for each line break.",
  );
});
