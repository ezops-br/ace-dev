import assert from "node:assert/strict";
import { test } from "node:test";
import { InvalidMigrations, current, ordered, plan } from "./migration.js";

const file = (name: string, checksum = "a") => ({ name, checksum, sql: "" });

test("migrations run by number, whatever the order they are given in", () => {
  const names = ordered([file("0010_c.sql"), file("0002_b.sql"), file("0001_a.sql")]).map(({ name }) => name);
  assert.deepEqual(names, ["0001_a.sql", "0002_b.sql", "0010_c.sql"]);
});

test("a name with no four digit number is refused", () => {
  assert.throws(() => ordered([file("schema.sql")]), InvalidMigrations);
  assert.throws(() => ordered([file("1_a.sql")]), InvalidMigrations);
  assert.throws(() => ordered([file("0001_a.txt")]), InvalidMigrations);
});

test("a number used twice is refused", () => {
  assert.throws(() => ordered([file("0001_identity.sql"), file("0001_kanban.sql")]), /same number/);
});

test("an empty database needs every migration", () => {
  const files = [file("0001_a.sql"), file("0002_b.sql")];
  assert.deepEqual(plan(files, []), { pending: files, changed: [] });
  assert.equal(current(files, []), false);
});

test("only the migrations that did not run are pending", () => {
  const files = [file("0001_a.sql"), file("0002_b.sql")];
  assert.deepEqual(plan(files, [{ name: "0001_a.sql", checksum: "a" }]), { pending: [files[1]], changed: [] });
  assert.equal(current(files, [{ name: "0001_a.sql", checksum: "a" }]), false);
});

test("when every migration ran, nothing is pending and the schema is current", () => {
  const files = [file("0001_a.sql"), file("0002_b.sql")];
  const applied = files.map(({ name, checksum }) => ({ name, checksum }));
  assert.deepEqual(plan(files, applied), { pending: [], changed: [] });
  assert.equal(current(files, applied), true);
});

test("an applied file that changed is named, and the schema is not current", () => {
  const files = [file("0001_a.sql", "new"), file("0002_b.sql")];
  const applied = [
    { name: "0001_a.sql", checksum: "old" },
    { name: "0002_b.sql", checksum: "a" },
  ];
  assert.deepEqual(plan(files, applied), { pending: [], changed: ["0001_a.sql"] });
  assert.equal(current(files, applied), false);
});

test("a migration from newer code is left alone", () => {
  const files = [file("0001_a.sql")];
  const applied = [
    { name: "0001_a.sql", checksum: "a" },
    { name: "0002_newer.sql", checksum: "z" },
  ];
  assert.deepEqual(plan(files, applied), { pending: [], changed: [] });
  assert.equal(current(files, applied), true);
});
