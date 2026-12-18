import type { Log } from "../../log/domain/line.js";
import { MailNotSent, checkLink, mayIssue, newLink } from "../domain/email-link.js";
import { sessionExpiry } from "../domain/session.js";
import { checkSignUpOpen, needsOwnWorkspace, ownWorkspaceName, signUpChange } from "../domain/sign-up.js";
import { type User, checkEmail, checkPassword, isConfirmed, newHuman } from "../domain/user.js";
import type { IdentityStore, IdentityWrites, Mailer, Secrets } from "./ports.js";

export type SignUp = ReturnType<typeof signUp>;

/** A link made in a transaction, to send once it is saved. */
type Made = { userId: number; email: string; secret: string } | null;

/** The account transaction holds the user lock through workspace creation and the demo copy. */
export async function firstEntry(writes: IdentityWrites, user: Pick<User, "id" | "name">, newlyConfirmed = false): Promise<boolean> {
  if (newlyConfirmed) await writes.registerSignupDemo(user.id);
  if (!await writes.signupDemoPending(user.id)) return false;
  const workspaceId = await writes.insertWorkspace(ownWorkspaceName(user.name));
  await writes.addMember(workspaceId, user.id, "owner");
  await writes.completeSignupDemo(user.id, workspaceId);
  return true;
}

/**
 * Public sign up and the link that lets a human choose their password: one link for a new account
 * and a forgotten password. `open` says whether this server takes new accounts. `log` gets a line
 * for each sign up and each sign in with a link.
 */
export function signUp(store: IdentityStore, secrets: Secrets, mailer: Mailer, now: () => Date, open: boolean, log: Log) {
  /** A new link for a locked user, in the place of their last one. Null when their last one is too new. */
  async function makeLink(writes: IdentityWrites, userId: number, email: string): Promise<Made> {
    if (!mayIssue(await writes.findLink(userId), now())) return null;
    const secret = secrets.newSecret();
    await writes.saveLink(userId, newLink(secrets.hash(secret), now()));
    return { userId, email, secret };
  }

  /**
   * Sends a link once it is saved: never during the transaction, which would hold the locks while
   * the email goes out. When the send fails, that link is removed, and with it the one minute
   * wait, so the person can ask again at once. A newer link is never removed.
   */
  async function send(made: Made): Promise<void> {
    if (made === null) return;
    try {
      await mailer.sendPasswordLink(made.email, made.secret);
    } catch (cause) {
      await store.atomic((writes) => writes.deleteLink(made.userId, secrets.hash(made.secret)));
      throw new MailNotSent({ cause });
    }
  }

  return {
    open,

    /**
     * Asks for an account (domain/sign-up.ts): a new human with no password, or a new name for an
     * account that is not confirmed. A confirmed account is not changed. All of them get a link,
     * and the answer is the same. Within a minute of the last link of that human, nothing changes.
     */
    async signUp(input: { name: string; email: string }): Promise<void> {
      checkSignUpOpen(open);
      const human = newHuman(input.name, input.email, null);
      const email = human.email!;
      const { made, userId, change } = await store.atomic(async (writes) => {
        await writes.lockEmail(email);
        const found = await writes.findUserByEmail(email);
        const existing = found && (await writes.lockUser(found.id));
        if (existing && (existing.suspended || !mayIssue(await writes.findLink(existing.id), now()))) {
          return { made: null, userId: existing.id, change: "too_soon" as const };
        }
        const change = signUpChange(existing, existing !== null && (await writes.loginProviders(existing.id)).length > 0);
        if (change === "create") {
          const userId = (await writes.insertUser(human)).id;
          return { made: await makeLink(writes, userId, email), userId, change };
        }
        if (change === "rename") await writes.renameUser(existing!.id, human.name);
        // To the email as the account has it: one saved before step 23 keeps its spelling.
        return { made: await makeLink(writes, existing!.id, existing!.email!), userId: existing!.id, change };
      });
      log.info("Sign-up", { userId, change });
      await send(made);
    },

    /** Sends a link to the account with this email, confirmed or not. With no account, nothing. The answer is the same. */
    async sendPasswordLink(email: string): Promise<void> {
      const key = checkEmail(email);
      await send(
        await store.atomic(async (writes) => {
          const found = await writes.findUserByEmail(key);
          const user = found && (await writes.lockUser(found.id));
          return user && !user.suspended ? makeLink(writes, user.id, user.email!) : null;
        }),
      );
    },

    /**
     * Uses a link: sets the password, which confirms the email, ends every session of the human
     * and starts a new one. A newly confirmed human gets their private demo. An existing human
     * in no workspace gets an empty workspace. Returns the new session's
     * secret, the only time it exists in clear text. A short password uses nothing.
     */
    async usePasswordLink(secret: string, password: string): Promise<string> {
      const passwordHash = await secrets.hashPassword(checkPassword(password));
      const secretHash = secrets.hash(secret);
      const sessionSecret = secrets.newSecret();
      const userId = await store.atomic(async (writes) => {
        const userId = await writes.findLinkOwner(secretHash);
        const user = userId === null ? null : await writes.lockUser(userId);
        // Read again under the lock: the link may have been used or replaced meanwhile.
        const link = user && !user.suspended ? await writes.findLink(user.id) : null;
        checkLink(link?.secretHash === secretHash ? link : null, now());
        const newlyConfirmed = !isConfirmed(user!, (await writes.loginProviders(user!.id)).length > 0);
        await writes.setPassword(user!.id, passwordHash);
        await writes.markLinkUsed(user!.id, now());
        await writes.deleteSessions(user!.id, null);
        await writes.insertSession(secrets.hash(sessionSecret), user!.id, sessionExpiry(now()));
        if (!await firstEntry(writes, user!, newlyConfirmed) && needsOwnWorkspace(await writes.countWorkspaces(user!.id))) {
          await writes.addMember(await writes.insertWorkspace(ownWorkspaceName(user!.name)), user!.id, "owner");
        }
        return user!.id;
      });
      log.info("Signed in with a password link", { userId });
      return sessionSecret;
    },
  };
}
