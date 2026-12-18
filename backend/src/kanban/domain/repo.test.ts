import assert from "node:assert/strict";
import { test } from "node:test";
import { Invalid } from "./errors.js";
import { checkRepo, checkRepos, nameOf } from "./repo.js";

test("a repository is owner/name or a github.com address, kept as owner/name in lower case", () => {
  assert.equal(checkRepo("acme/api"), "acme/api");
  assert.equal(checkRepo("  Acme/API  "), "acme/api");
  assert.equal(checkRepo("https://github.com/acme/api"), "acme/api");
  assert.equal(checkRepo("https://github.com/Acme/Web.git"), "acme/web");
  assert.equal(checkRepo("https://github.com/acme/web/"), "acme/web");
  assert.equal(checkRepo("acme-1/my.repo_2"), "acme-1/my.repo_2");
  assert.equal(checkRepo("acme/.github"), "acme/.github");
  assert.equal(checkRepo(`${"a".repeat(39)}/${"b".repeat(100)}`), `${"a".repeat(39)}/${"b".repeat(100)}`);
});

test("anything else is not a repository, and the sentence says how to write one", () => {
  assert.throws(() => checkRepo("acme"), new Invalid("acme is not a repository: write it as owner/name."));
  assert.throws(() => checkRepo(""), new Invalid("An empty text is not a repository: write it as owner/name."));
  const bad = [
    "acme/",
    "/api",
    "acme/api/more",
    "-acme/api",
    "acme/-api",
    "acme/.",
    "acme/..",
    "ac me/api",
    "acme/a pi",
    "acme_x/api",
    "acme/api;rm",
    "--upload-pack=x/api",
    "http://github.com/acme/api",
    "https://gitlab.com/acme/api",
    "git@github.com:acme/api.git",
    "https://github.com/acme",
    "https://github.com/acme/",
    "https://github.com/acme/web//",
    `${"a".repeat(40)}/api`,
    `acme/${"b".repeat(101)}`,
  ];
  for (const text of bad) assert.throws(() => checkRepo(text), new Invalid(`${text} is not a repository: write it as owner/name.`), text);
});

test("the name part is the folder of the repository", () => {
  assert.equal(nameOf("acme/api"), "api");
});

test("a list of repositories: each valid, none twice, no two with the same name", () => {
  assert.deepEqual(checkRepos([]), []);
  assert.deepEqual(checkRepos(["acme/api", "https://github.com/acme/web"]), ["acme/api", "acme/web"]);
  assert.throws(() => checkRepos(["acme/api", "nope"]), /nope is not a repository/);
  assert.throws(() => checkRepos(["acme/api", "Acme/API"]), new Invalid("acme/api is in the list twice."));
  assert.throws(
    () => checkRepos(["acme/api", "tools/api"]),
    new Invalid("Two repositories of one project need different names: acme/api and tools/api."),
  );
});
