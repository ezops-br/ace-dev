// The settings of sign up, of the emails ACE sends and of Google sign-in. Plain values in, a choice
// or a problem out.

export const SETTING_NAMES = {
  aceUrl: "ACE_URL",
  signUp: "ACE_SIGN_UP",
  webUrl: "ACE_WEB_URL",
  emailFrom: "EMAIL_FROM",
  awsRegion: "AWS_REGION",
  googleClientId: "GOOGLE_CLIENT_ID",
} as const;

/** The web of a local stack. */
export const DEFAULT_WEB_URL = "http://localhost:5173";

/** The addresses of the local edition: the server and the web, on this computer. */
export const LOCAL_URLS = { aceUrl: "http://127.0.0.1:3000", webUrl: "http://127.0.0.1:5173" } as const;

/**
 * `webUrl`: the web's own address, for the links in emails and the one origin of a Google sign-in;
 * never taken from a request.
 * `email`: send through SES from this sender, in this region. Null: write each email to the log.
 * `google`: the client id of the web OAuth client, which is public. Null: Google sign-in is off.
 * `localEdition`: the server and the web are on this computer, and each email goes to the log.
 */
export type AccountSettings = {
  signUpOpen: boolean;
  webUrl: string;
  email: { from: string; region: string } | null;
  google: { clientId: string } | null;
  localEdition?: true;
};

type Values = {
  aceUrl: string;
  localEdition?: boolean;
  signUp?: string;
  webUrl?: string;
  emailFrom?: string;
  awsRegion?: string;
  googleClientId?: string;
};

/** "A", "A and B", "A, B and C". */
function listed(names: string[]): string {
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * The settings, or why the server can not start with them. An empty value is a missing one. On
 * HTTPS the server must send its emails and must never write a link to its log, so it needs the
 * web address, the sender and the region. The local edition takes only addresses of this computer,
 * has no sign up, no sender and no Google, and its web is LOCAL_URLS.webUrl when none is set.
 */
export function accountSettings(values: Values): AccountSettings | { problem: string } {
  if (values.localEdition) {
    if (localOrigin(values.aceUrl) === null) return { problem: notLocal("aceUrl") };
    const webUrl = values.webUrl ? localOrigin(values.webUrl) : LOCAL_URLS.webUrl;
    if (webUrl === null) return { problem: notLocal("webUrl") };
    return { signUpOpen: false, webUrl, email: null, google: null, localEdition: true };
  }

  const signUp = values.signUp || "";
  if (signUp !== "" && signUp !== "open") return { problem: `${SETTING_NAMES.signUp} must be "open", or not set.` };

  const webUrl = values.webUrl ? webOrigin(values.webUrl) : DEFAULT_WEB_URL;
  if (webUrl === null) {
    return { problem: `${SETTING_NAMES.webUrl} must be the address of the web, like https://app.example.com.` };
  }

  if (values.aceUrl.startsWith("https://")) {
    const missing = (["webUrl", "emailFrom", "awsRegion"] as const).filter((key) => !values[key]).map((key) => SETTING_NAMES[key]);
    if (missing.length > 0) {
      return {
        problem: `On HTTPS the server sends its emails: set ${listed(missing)} (${missing.length === 1 ? "it is" : "they are"} missing).`,
      };
    }
  }
  if (values.emailFrom && !values.awsRegion) {
    return { problem: `${SETTING_NAMES.emailFrom} needs ${SETTING_NAMES.awsRegion}, the region of its SES identity.` };
  }

  return {
    signUpOpen: signUp === "open",
    webUrl,
    email: values.emailFrom ? { from: values.emailFrom, region: values.awsRegion! } : null,
    google: values.googleClientId?.trim() ? { clientId: values.googleClientId.trim() } : null,
  };
}

/** Why the local edition does not start with this address, and the address to set. */
function notLocal(key: keyof typeof LOCAL_URLS): string {
  return `Invalid ${SETTING_NAMES[key]}. Set it to ${LOCAL_URLS[key]}, then run ./start.sh again.`;
}

/** The address as an origin when it is http, on 127.0.0.1 or localhost, with a port. Null when it is anything else. */
function localOrigin(text: string): string | null {
  const origin = webOrigin(text);
  if (origin === null) return null;
  const url = new URL(origin);
  return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && url.port !== ""
    ? origin
    : null;
}

/**
 * The web's address as an origin, like "https://app.example.com" or "http://localhost:5173": read
 * by the platform's URL parser, then only http or https, a host and a valid port, with nothing more
 * than slashes after it. Null when it is anything else.
 */
function webOrigin(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text.replace(/\/+$/, ""));
  } catch {
    return null;
  }
  const originOnly = url.username === "" && url.password === "" && url.pathname === "/" && url.search === "" && url.hash === "";
  return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "" && originOnly ? url.origin : null;
}
