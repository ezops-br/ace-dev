import assert from "node:assert/strict";
import { test } from "node:test";
import { lifeInWords, passwordEmail } from "./password-email.js";

const email = passwordEmail("https://app.example.com", "ana+ace@example.com", "s3cr-et_X");

test("the link is the web's page, with the secret and the email after #, encoded", () => {
  const link = "https://app.example.com/set-password#secret=s3cr-et_X&email=ana%2Bace%40example.com";
  assert.match(email.text, new RegExp(`\\n${link.replace(/[.?+]/g, "\\$&")}\\n`));
  const params = new URLSearchParams(new URL(link).hash.slice(1));
  assert.deepEqual([params.get("secret"), params.get("email")], ["s3cr-et_X", "ana+ace@example.com"]);
});

test("the email goes to its address, with the designer's subject and words", () => {
  assert.equal(email.to, "ana+ace@example.com");
  assert.equal(email.subject, "Choose your ACE password");
  assert.equal(
    email.text,
    [
      "Choose your password",
      "",
      "Use this link to choose the password of your ACE account:",
      "https://app.example.com/set-password#secret=s3cr-et_X&email=ana%2Bace%40example.com",
      "",
      "The link works once, for 1 hour. If you did not ask for it, ignore this email: nothing changes.",
      "",
    ].join("\n"),
  );
});

test("the HTML part holds the same link, escaped, and the same words", () => {
  assert.match(email.html, /href="https:\/\/app\.example\.com\/set-password#secret=s3cr-et_X&amp;email=ana%2Bace%40example\.com"/);
  assert.match(email.html, /<title>Choose your ACE password<\/title>/);
  assert.match(email.html, />Choose my password<\/a>/);
  assert.match(email.html, /The link works once, for 1 hour\. If you did not ask for it, ignore this email: nothing changes\./);
});

test("the life of the link comes from the domain's minutes, in words", () => {
  assert.equal(lifeInWords(60), "1 hour");
  assert.equal(lifeInWords(120), "2 hours");
  assert.equal(lifeInWords(30), "30 minutes");
  assert.equal(lifeInWords(90), "90 minutes");
});
