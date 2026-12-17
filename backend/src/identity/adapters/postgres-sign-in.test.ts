import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { memoryLog } from "../../log/domain/memory-log.js";
import { providerSignIn } from "../application/sign-in.js";
import { type ProviderAccount, SignInRefused, noEmail, otherLogin } from "../domain/sign-in.js";
import { cryptoSecrets } from "./crypto-secrets.js";
import { postgresIdentityStore } from "./postgres-identity-store.js";

// Set ACE_TEST_DATABASE_URL to a migrated test database to exercise two real transactions.
const databaseUrl = process.env.ACE_TEST_DATABASE_URL;

test("concurrent first sign-ins for one linked GitHub identity use the same human", { skip: !databaseUrl }, async (t) => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  t.after(() => pool.end());
  const store = postgresIdentityStore(pool);
  const signIn = providerSignIn(store, cryptoSecrets, () => new Date(), false, null, null, memoryLog());
  const email = `login-test-${randomUUID()}@example.invalid`;
  const { rows: [user] } = await pool.query<{ id: number }>(
    "INSERT INTO users (name, email, kind) VALUES ('Test human', $1, 'human') RETURNING id", [email],
  );
  try {
    const account: ProviderAccount = { provider: "github", id: randomUUID(), name: null, login: "fixture", email: null, authority: false };
    // Have both connections ready before either first sign-in looks up the provider identity.
    const clients = await Promise.all([pool.connect(), pool.connect()]);
    clients.forEach((client) => client.release());
    const attempts = await Promise.allSettled([signIn.signInWith(account, [user.id]), signIn.signInWith(account, [user.id])]);
    for (const attempt of attempts) {
      if (attempt.status === "rejected") throw attempt.reason;
      assert.equal((await store.findSession(cryptoSecrets.hash(attempt.value)))?.user.id, user.id);
    }

    const different = { ...account, id: randomUUID() };
    await assert.rejects(signIn.signInWith(different, []), new SignInRefused(noEmail("github")));
    await assert.rejects(signIn.signInWith(different, [user.id]), new SignInRefused(otherLogin("github"), user.id));
    const logins = await pool.query("SELECT provider, provider_user_id FROM logins WHERE user_id = $1", [user.id]);
    assert.deepEqual(logins.rows, [{ provider: "github", provider_user_id: account.id }]);
    const sessions = await pool.query("SELECT user_id FROM sessions WHERE user_id = $1", [user.id]);
    assert.equal(sessions.rowCount, 2);
  } finally {
    await pool.query("DELETE FROM users WHERE id = $1 AND email = $2", [user.id, email]);
  }
});
