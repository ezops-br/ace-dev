import type { Kind, Role } from "./user.js";

/**
 * Who makes a call and where. Resolved from the token, or from the session and the workspace in
 * the path once membership is checked.
 */
export type Caller = {
  userId: number;
  name: string;
  kind: Kind;
  workspaceId: number;
  role: Role;
  /** The one run a token was made for. Null for a session and for a token made for no run. */
  runId: number | null;
  /** The name of the computer a token was made for. Null for a session and for a token made for no computer. */
  computerName: string | null;
  /** The id of that computer: the id of its token, a cloud sandbox's too. Null as the name is. For the log only. */
  computerId: number | null;
};
