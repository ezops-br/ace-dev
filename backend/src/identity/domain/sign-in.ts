import { checkSignUpOpen } from "./sign-up.js";
import { type User, isConfirmed } from "./user.js";

// Signing in with a Google or GitHub account (step 24): who signs in, or why not. The use case
// reads what ACE knows about the account and its email; these rules decide.

export const PROVIDERS = ["google", "github"] as const;
export type Provider = (typeof PROVIDERS)[number];

/** The name of a provider, as a person reads it. */
export const PROVIDER_NAMES: Record<Provider, string> = { google: "Google", github: "GitHub" };

/** Who the provider says the person is. ACE keeps only `provider` and `id`, never a token. */
export type ProviderAccount = {
  provider: Provider;
  /** The provider's own id of the account: Google's `sub`, GitHub's user id. */
  id: string;
  name: string | null;
  /** GitHub's login. Null for Google. */
  login: string | null;
  /** In its kept form, and only an email the provider says is verified. */
  email: string | null;
  /** The provider is the authority for the email: whoever has the account has the mailbox now. */
  authority: boolean;
};

/** A sign-in that is refused. The message is for the human. `userId`: the account that has the email, if one does. */
export class SignInRefused extends Error {
  constructor(
    message: string,
    readonly userId: number | null = null,
  ) {
    super(message);
  }
}

export const LINKED_TWICE =
  "This GitHub account is linked to more than one ACE account. Sign in with your email and password instead.";

export function noEmail(provider: Provider): string {
  return `ACE needs a verified email on your ${PROVIDER_NAMES[provider]} account.`;
}

export function emailInUse(provider: Provider): string {
  const sentence = "An ACE account already uses this email. Sign in to it the way you did before.";
  return provider === "github" ? `${sentence} Then use "Link my GitHub" in the account menu, and GitHub signs you in next time.` : sentence;
}

export function otherLogin(provider: Provider): string {
  return `This ACE account signs in with another ${PROVIDER_NAMES[provider]} account.`;
}

/**
 * What a sign-in does. `known`: the account signs this human in already. `add_login`: the account
 * becomes a sign-in of this human. `create`: a new human. `replace`: a new human takes the place of
 * this account, which is not confirmed.
 */
export type SignInChoice =
  | { kind: "known"; userId: number }
  | { kind: "add_login"; userId: number }
  | { kind: "create" }
  | { kind: "replace"; userId: number };

/**
 * Who signs in with this account, in the order of the plan's "Who signs in":
 * 1. a human who signs in with this account already;
 * 2. GitHub only: the one human who linked this GitHub account for cloud runs (`linked`);
 * 3. with no account for the email, or only one that is not confirmed: a sign up, only when open;
 * 4. a confirmed account with the email, when the provider is the authority for it;
 * 5. else refused: an account already uses the email.
 * `emailOwner`: the user with the account's email, and whether they have a sign-in.
 */
export function whoSignsIn(input: {
  account: ProviderAccount;
  loginOwner: number | null;
  linked: number[];
  emailOwner: { user: User; hasLogin: boolean } | null;
  signUpOpen: boolean;
}): SignInChoice {
  const { account, emailOwner } = input;
  if (input.loginOwner !== null) return { kind: "known", userId: input.loginOwner };
  if (account.provider === "github" && input.linked.length > 1) throw new SignInRefused(LINKED_TWICE);
  if (account.provider === "github" && input.linked.length === 1) return { kind: "add_login", userId: input.linked[0]! };
  if (account.email === null) throw new SignInRefused(noEmail(account.provider));
  if (emailOwner === null || !isConfirmed(emailOwner.user, emailOwner.hasLogin)) {
    checkSignUpOpen(input.signUpOpen);
    return emailOwner === null ? { kind: "create" } : { kind: "replace", userId: emailOwner.user.id };
  }
  if (account.authority) return { kind: "add_login", userId: emailOwner.user.id };
  throw new SignInRefused(emailInUse(account.provider), emailOwner.user.id);
}

/** A human signs in with at most one account of each provider: a second one is refused. */
export function checkNoOtherLogin(providers: Provider[], provider: Provider, userId: number): void {
  if (providers.includes(provider)) throw new SignInRefused(otherLogin(provider), userId);
}

/** The name of a human made by a sign-in: the provider's name, else GitHub's login, else the part of the email before `@`. */
export function signUpName(account: ProviderAccount): string {
  return account.name?.trim() || account.login || account.email!.split("@")[0]!;
}
