import { createHmac, timingSafeEqual } from "node:crypto";
import type { States } from "../application/ports.js";

/**
 * A state is "<workspace id>.<claims>.<signature>": the claims in base64url JSON, and an
 * HMAC-SHA256 of the first two parts in base64url. The web reads the workspace from the digits
 * before the first dot. The key is made from the App's client secret, so only this server signs.
 */
export function hmacStates(clientSecret: string): States {
  const key = createHmac("sha256", clientSecret).update("ace-github-state").digest();
  const signature = (text: string) => createHmac("sha256", key).update(text).digest("base64url");

  return {
    sign({ workspaceId, ...claims }) {
      const signed = `${workspaceId}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;
      return `${signed}.${signature(signed)}`;
    },

    read(text) {
      const [workspaceId, claims, given, ...more] = text.split(".");
      if (!/^\d{1,9}$/.test(workspaceId ?? "") || claims === undefined || given === undefined || more.length > 0) return null;
      // The texts are compared, not the bytes: two base64url texts can give the same bytes.
      const expected = Buffer.from(signature(`${workspaceId}.${claims}`));
      const sent = Buffer.from(given);
      if (sent.length !== expected.length || !timingSafeEqual(sent, expected)) return null;
      return { workspaceId: Number(workspaceId), ...JSON.parse(Buffer.from(claims, "base64url").toString("utf8")) };
    },
  };
}
