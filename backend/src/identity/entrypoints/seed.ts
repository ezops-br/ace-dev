import type { Identity } from "../application/identity.js";

const EMAIL = "owner@ace.local";

/** Runs the seed and returns the text to print. */
export async function seedCommand(identity: Identity): Promise<string> {
  const made = await identity.seed({
    workspace: "ACE",
    human: { name: "Owner", email: EMAIL },
    agent: "Agent",
  });
  if (made === null) {
    return 'Already seeded. Nothing was created. The password was shown on the first run. To choose a new one, use "Forgot password?" on the sign-in page.';
  }
  return [
    "Seeded one workspace, one human owner and one agent.",
    "Shown only this once.",
    `Owner email: ${EMAIL}`,
    `Owner password: ${made.password}`,
  ].join("\n");
}
