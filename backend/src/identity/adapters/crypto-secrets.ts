import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Secrets, Vault } from "../application/ports.js";

const scryptKey = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;

export const cryptoSecrets: Secrets = {
  newSecret: () => randomBytes(32).toString("base64url"),

  // A secret is 32 random bytes, so a plain SHA-256 is enough: there is nothing to guess.
  hash: (secret) => createHash("sha256").update(secret).digest("hex"),

  // Stored as "salt:key", both in hex.
  async hashPassword(password) {
    const salt = randomBytes(16);
    return `${salt.toString("hex")}:${(await scryptKey(password, salt, 64)).toString("hex")}`;
  },

  async passwordMatches(password, passwordHash) {
    const [salt, key] = passwordHash.split(":").map((part) => Buffer.from(part, "hex"));
    return timingSafeEqual(await scryptKey(password, salt!, key!.length), key!);
  },
};

/**
 * AES-256-GCM with a key made from the server's secret key. Stored as "v1.iv.tag.data", each part
 * in base64url. A value that was changed, or sealed with another key, does not open.
 */
export function cryptoVault(secretKey: string): Vault {
  const key = createHash("sha256").update(secretKey).digest();
  return {
    seal(text) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      return ["v1", ...[iv, cipher.getAuthTag(), data].map((part) => part.toString("base64url"))].join(".");
    },
    open(sealed) {
      const [, iv, tag, data] = sealed.split(".").map((part) => Buffer.from(part, "base64url"));
      const decipher = createDecipheriv("aes-256-gcm", key, iv!);
      decipher.setAuthTag(tag!);
      return Buffer.concat([decipher.update(data!), decipher.final()]).toString("utf8");
    },
  };
}
