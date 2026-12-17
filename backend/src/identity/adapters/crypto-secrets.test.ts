import assert from "node:assert/strict";
import { test } from "node:test";
import { cryptoVault } from "./crypto-secrets.js";

const token = "sk-ant-oat01-a-model-token";

test("a sealed value opens back to the text, and never holds it", () => {
  const vault = cryptoVault("a server key");
  const sealed = vault.seal(token);
  assert.equal(vault.open(sealed), token);
  assert.match(sealed, /^v1\.[\w-]{16}\.[\w-]{22}\.[\w-]+$/);
  assert.equal(sealed.includes(token), false);
  assert.equal(Buffer.from(sealed.split(".")[3]!, "base64url").toString("utf8").includes("sk-ant"), false);
});

test("the same text seals to a new value each time", () => {
  const vault = cryptoVault("a server key");
  assert.notEqual(vault.seal(token), vault.seal(token));
});

test("another key, or a changed value, does not open", () => {
  const sealed = cryptoVault("a server key").seal(token);
  assert.throws(() => cryptoVault("another key").open(sealed));
  const [version, iv, tag, data] = sealed.split(".");
  const changed = [version, iv, tag, `${data![0] === "A" ? "B" : "A"}${data!.slice(1)}`].join(".");
  assert.throws(() => cryptoVault("a server key").open(changed));
});
