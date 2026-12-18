import { type KeyObject, createPublicKey, verify, type webcrypto } from "node:crypto";
import type { Log } from "../../log/domain/line.js";
import type { GoogleIdTokens } from "../application/ports.js";
import { GoogleUnreachable, keysKeptUntil, mayReadKeysAgain } from "../domain/google.js";

/** Google's public keys, the `jwks_uri` of its discovery document. */
export const GOOGLE_KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";

const TIMEOUT_MS = 15_000;

/** One public key, as a JWK with its id. */
type Jwk = webcrypto.JsonWebKey & { kid?: unknown };

/** One answer of Google's keys: the keys and the answer's Cache-Control. */
export type GoogleKeys = { keys: Jwk[]; cacheControl: string | null };

/** Reads Google's keys, with a time limit. Each read writes an `Outside call` line. No answer, or a bad one, is `GoogleUnreachable`. */
export function readGoogleKeys(log: Log): () => Promise<GoogleKeys> {
  return async () => {
    const answer = await log
      .call(
        "google",
        `GET ${new URL(GOOGLE_KEYS_URL).pathname}`,
        () => fetch(GOOGLE_KEYS_URL, { headers: { "user-agent": "ACE" }, signal: AbortSignal.timeout(TIMEOUT_MS) }),
        (response) => response.status,
      )
      .catch((cause: unknown) => {
        throw new GoogleUnreachable({ cause });
      });
    const body = answer.ok ? ((await answer.json().catch(() => null)) as { keys?: unknown } | null) : null;
    if (!Array.isArray(body?.keys)) throw new GoogleUnreachable();
    return { keys: body.keys as Jwk[], cacheControl: answer.headers.get("cache-control") };
  };
}

/** The JSON object of one part of a token, or null. */
function part(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Checks that an ID token is signed by Google: RS256 with the key its `kid` names, with Node's own
 * crypto. The keys are kept for the `max-age` of their answer. A `kid` that is not in them reads
 * them again, at most once a minute (domain/google.ts).
 */
export function googleIdTokens(read: () => Promise<GoogleKeys>, now: () => Date): GoogleIdTokens {
  let keys = new Map<string, KeyObject>();
  let keptUntil = new Date(0);
  let readAt: Date | null = null;

  async function readAgain(): Promise<void> {
    readAt = now();
    const answer = await read();
    const usable = answer.keys.filter((key) => key.kty === "RSA" && typeof key.kid === "string");
    keys = new Map(usable.map((key) => [key.kid as string, createPublicKey({ key, format: "jwk" })]));
    keptUntil = keysKeptUntil(answer.cacheControl, readAt);
  }

  async function keyOf(kid: string): Promise<KeyObject | null> {
    if (now() >= keptUntil || (!keys.has(kid) && mayReadKeysAgain(readAt, now()))) await readAgain();
    return keys.get(kid) ?? null;
  }

  return {
    async claims(idToken) {
      const [header, payload, signature, ...more] = idToken.split(".");
      if (signature === undefined || more.length > 0) return null;
      const head = part(header!);
      const claims = part(payload!);
      if (head?.alg !== "RS256" || typeof head.kid !== "string" || claims === null) return null;
      const key = await keyOf(head.kid);
      if (key === null) return null;
      const signed = verify("sha256", Buffer.from(`${header}.${payload}`), key, Buffer.from(signature, "base64url"));
      return signed ? claims : null;
    },
  };
}
