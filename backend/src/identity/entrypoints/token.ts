import type { Identity } from "../application/identity.js";
import { InvalidComputer } from "../domain/computer.js";

const USAGE = "Usage: npm run token -- <email> <computer name> [workspace id]";

/**
 * Adds a computer for a human, from the command line arguments, and returns the text to print.
 * For a machine with no browser: in the web, "Connect a computer" does the same.
 */
export async function tokenCommand(identity: Identity, args: string[]): Promise<string> {
  const [email, name, workspace] = args;
  const workspaceId = workspace === undefined ? undefined : Number(workspace);
  if (!email || name === undefined || args.length > 3 || (workspaceId !== undefined && !Number.isInteger(workspaceId))) {
    return USAGE;
  }
  let made: Awaited<ReturnType<Identity["computerToken"]>>;
  try {
    made = await identity.computerToken(email, name, workspaceId);
  } catch (problem) {
    if (problem instanceof InvalidComputer) return `${problem.message} Nothing was created.\n${USAGE}`;
    throw problem;
  }
  if (made === null) return `No human has the email ${email}. Nothing was created.`;
  if ("workspaces" in made) {
    return [
      "A token works in one workspace. Give the id of one of this human's workspaces. Nothing was created.",
      ...made.workspaces.map((w) => `${w.id}: ${w.name}`),
      USAGE,
    ].join("\n");
  }
  return [
    "Added one computer for this human. Its token works only for the daemon.",
    "Shown only this once.",
    `Token: ${made.token}`,
  ].join("\n");
}
