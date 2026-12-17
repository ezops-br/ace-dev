import assert from "node:assert/strict";
import { glob } from "node:fs/promises";
import { test } from "node:test";

/**
 * This repository is the public core. Its migrations use two ranges of numbers:
 * - 0001 to 0048: the migrations it started with. They never change.
 * - 1000 to 4999: every new migration of the core.
 * The numbers 0049 to 0999 belong to the internal edition, which goes on with its own sequence
 * until it takes in the core. From then on its new migrations use 5000 to 9999. So a number is
 * never used twice when the internal edition takes in the core.
 */
const coreNumber = (number: number) => (number >= 1 && number <= 48) || (number >= 1000 && number <= 4999);

test("the core range takes 0001-0048 and 1000-4999, and leaves the rest to the internal edition", () => {
  for (const number of [1, 48, 1000, 4999]) assert.equal(coreNumber(number), true, String(number));
  for (const number of [0, 49, 999, 5000, 9999]) assert.equal(coreNumber(number), false, String(number));
});

test("every migration of the core has a number in the core range", async () => {
  const src = new URL("../../", import.meta.url);
  const names: string[] = [];
  for await (const path of glob("**/migrations/*.sql", { cwd: src })) names.push(path);

  assert.ok(names.length > 0, "no migration was found: the search folder is wrong");
  const outside = names.filter((path) => !coreNumber(Number(/(\d{4})_[^/]*\.sql$/.exec(path)?.[1])));
  assert.deepEqual(outside, [], "these migrations are outside the core ranges 0001-0048 and 1000-4999");
});
