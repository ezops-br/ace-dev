// The room a person came for, kept in this tab over the trip to GitHub. One sessionStorage key
// holds { room, attempt }: `attempt` is the SHA-256 (hex) of the `state` of that trip, so only the
// callback of the same trip can use it. The state, the code and any credential are never stored,
// and no destination goes in a request or in the state. If the browser has no sessionStorage or
// no crypto.subtle, nothing is kept and the person lands on /: the sign-in never fails for this.

const KEY = "ace-sign-in-room";

async function attemptOf(state: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(state));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** After GitHub's address came: replaces the previous trip's room with this trip's room, if any. */
export async function keepRoom(url: string, room: string | null): Promise<void> {
  try {
    sessionStorage.removeItem(KEY);
    if (!room) return;
    const state = new URL(url).searchParams.get("state");
    if (!state) return;
    sessionStorage.setItem(KEY, JSON.stringify({ room, attempt: await attemptOf(state) }));
  } catch {
    // Nothing is kept: the person lands on /.
  }
}

/**
 * On the callback: the room kept for this trip, or null. The entry is removed only when it is of
 * this trip, on any outcome; an entry of another trip stays. The caller checks the room again.
 */
export async function takeRoom(state: string): Promise<string | null> {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const entry: unknown = JSON.parse(raw);
    if (typeof entry !== "object" || entry === null || !("attempt" in entry) || !("room" in entry)) return null;
    if (entry.attempt !== (await attemptOf(state))) return null;
    sessionStorage.removeItem(KEY);
    return typeof entry.room === "string" ? entry.room : null;
  } catch {
    return null;
  }
}
