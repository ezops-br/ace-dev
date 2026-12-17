import type { Role } from "../../identity/domain/user.js";

/** The caller may not do this. */
export class NotAllowed extends Error {}

/** Connecting the workspace to an installation, or disconnecting one, is for an owner. */
export function checkMayConnect(role: Role): void {
  if (role !== "owner") throw new NotAllowed("Only an owner of the workspace can connect it to GitHub.");
}

/** The installation is linked to another workspace. The message never names that workspace. */
export class Elsewhere extends Error {
  constructor() {
    super(
      "This GitHub account is already connected to another ACE workspace. An installation serves one " +
        "workspace only. To move it, that workspace must disconnect it first.",
    );
  }
}

/** GitHub gave no answer, or one ACE can not use. `status` is null when it gave none. */
export class GitHubDown extends Error {
  constructor(readonly status: number | null, readonly retryAfterMs?: number) {
    super(status === null ? "GitHub did not answer." : `GitHub did not answer (status ${status}).`);
  }
}
