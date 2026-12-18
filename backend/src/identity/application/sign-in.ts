import type { Log } from "../../log/domain/line.js";
import { GitHubRefused, GitHubUnreachable, checkSignInState, githubAccount, signInState } from "../domain/github.js";
import { GoogleRefused, checkOrigin, googleAccount } from "../domain/google.js";
import { sessionExpiry } from "../domain/session.js";
import { type Provider, type ProviderAccount, SignInRefused, checkNoOtherLogin, signUpName, whoSignsIn } from "../domain/sign-in.js";
import { SignUpClosed } from "../domain/sign-up.js";
import { newHuman } from "../domain/user.js";
import type { GitHubSignIn, GoogleIdTokens, IdentityStore, Secrets } from "./ports.js";
import { firstEntry } from "./sign-up.js";

export type ProviderSignIn = ReturnType<typeof providerSignIn>;

/**
 * Signing in with a Google or GitHub account (step 24). `signUpOpen` says whether a sign-in may
 * make a new human. `google` is null when the server has no Google client id, `github` when it has
 * no GitHub App. `log` gets a line for each sign in, sign up and refused sign-in.
 */
export function providerSignIn(
  store: IdentityStore,
  secrets: Secrets,
  now: () => Date,
  signUpOpen: boolean,
  google: { clientId: string; webUrl: string; tokens: GoogleIdTokens } | null,
  github: GitHubSignIn | null,
  log: Log,
) {
  /** Writes the line of a refusal, and throws it on. */
  function refused(provider: Provider, problem: unknown): never {
    const refusal = [SignInRefused, SignUpClosed, GoogleRefused, GitHubRefused].some((kind) => problem instanceof kind);
    if (refusal && problem instanceof Error) {
      const userId = problem instanceof SignInRefused ? (problem.userId ?? undefined) : undefined;
      log.info("Sign-in refused", { provider, userId, reason: problem.message });
    }
    throw problem;
  }

  /**
   * Who signs in with this account (domain/sign-in.ts), and a session for them. `linked`: the
   * humans who linked this GitHub account for cloud runs. The new rows and the session are saved
   * together. Returns the session's secret, the only time it exists in clear text.
   */
  async function signInWith(account: ProviderAccount, linked: number[]): Promise<string> {
    const sessionSecret = secrets.newSecret();
    const { userId, change } = await store
      .atomic(async (writes) => {
        const loginOwner = await writes.lockLoginOwner(account.provider, account.id);
        // A known or linked provider account takes precedence over its current email.
        const email = loginOwner === null && (account.provider !== "github" || linked.length === 0) ? account.email : null;
        if (email !== null) await writes.lockEmail(email);
        const found = email === null ? null : await writes.findUserByEmail(email);
        const user = found && (await writes.lockUser(found.id));
        const emailOwner = user && { user, hasLogin: (await writes.loginProviders(user.id)).length > 0 };
        const choice = whoSignsIn({ account, loginOwner, linked, emailOwner, signUpOpen });
        if (choice.kind !== "create" && (await writes.lockUser(choice.userId))?.suspended) {
          throw new SignInRefused("Sign-in refused.");
        }
        const addLogin = (userId: number) => writes.insertLogin(account.provider, account.id, userId, now());

        let userId: number;
        let name: string;
        let change: "create" | "replace" | null = null;
        if (choice.kind === "known" || choice.kind === "add_login") {
          userId = choice.userId;
          const signingIn = user?.id === userId ? user : await writes.lockUser(userId);
          if (!signingIn || signingIn.kind !== "human") throw new SignInRefused("This account cannot sign in.", userId);
          name = signingIn.name;
          if (choice.kind === "add_login") {
            checkNoOtherLogin(await writes.loginProviders(userId), account.provider, userId);
            await addLogin(userId);
          }
        } else {
          name = signUpName(account);
          if (choice.kind === "create") userId = (await writes.insertUser(newHuman(name, account.email!, null))).id;
          else {
            userId = choice.userId;
            await writes.renameUser(userId, name);
            // Its link would set a password for whoever has the mailbox: the new human holds the account now.
            await writes.deleteLink(userId);
          }
          await addLogin(userId);
          change = choice.kind;
        }
        await firstEntry(writes, { id: userId, name }, change !== null);
        await writes.insertSession(secrets.hash(sessionSecret), userId, sessionExpiry(now()));
        return { userId, change };
      })
      .catch((problem: unknown) => refused(account.provider, problem));
    if (change) log.info("Sign-up", { userId, change, provider: account.provider });
    log.info("Signed in", { userId, provider: account.provider });
    return sessionSecret;
  }

  return {
    signInWith,

    /** Google sign-in, with Google's own button. Null when the server has no Google client id. */
    google: google && {
      clientId: google.clientId,

      /**
       * The secret the browser keeps for its nonce, and the nonce Google's button needs. A browser
       * that has a secret (`cookieSecret`) keeps it, so a read does not change the nonce under a
       * button already drawn. `fresh`: the secret is new, and the cookie must be set.
       */
      nonce(cookieSecret: string): { secret: string; nonce: string; fresh: boolean } {
        const secret = cookieSecret || secrets.newSecret();
        return { secret, nonce: secrets.hash(secret), fresh: cookieSecret === "" };
      },

      /**
       * Signs in with the ID token Google's button gave the page (domain/google.ts): from the ACE
       * web only, in the browser whose nonce the token holds. Returns the session's secret.
       */
      async signIn(input: { credential: string; cookieSecret: string; origin: string | undefined }): Promise<string> {
        const account = await (async () => {
          checkOrigin(input.origin, google.webUrl);
          if (input.cookieSecret === "") throw new GoogleRefused("expired");
          const claims = await google.tokens.claims(input.credential);
          if (claims === null) throw new GoogleRefused("unchecked");
          return googleAccount(claims, { clientId: google.clientId, nonce: secrets.hash(input.cookieSecret), now: now() });
        })().catch((problem: unknown) => refused("google", problem));
        return signInWith(account, []);
      },
    },

    /** GitHub sign-in, through the App of step 22. Null when the server has no GitHub App. */
    github: github && {
      /** Starts a trip to GitHub: a new secret for the browser's cookie, and GitHub's address with the secret in the state. */
      start(): { secret: string; url: string } {
        const secret = secrets.newSecret();
        return { secret, url: github.authorizeUrl(signInState(secret)) };
      },

      /**
       * Signs in with what GitHub gave back (domain/github.ts): the state of this browser's trip,
       * and a code GitHub takes once. GitHub joins a human by the account they linked, never by
       * email. Returns the session's secret.
       */
      async signIn(input: { code: string; state: string; cookieSecret: string }): Promise<string> {
        const { account, linked } = await (async () => {
          checkSignInState(input.state, input.cookieSecret);
          const person = await github.person(input.code);
          if (person === "refused") throw new GitHubRefused("code");
          if (person === "unreachable") throw new GitHubUnreachable();
          return { account: githubAccount(person), linked: await github.linkedHumans(person.id) };
        })().catch((problem: unknown) => refused("github", problem));
        return signInWith(account, linked);
      },
    },
  };
}
