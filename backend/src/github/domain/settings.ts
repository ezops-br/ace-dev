// A server has one GitHub App, set by four settings: all four, or none for a server with no App.

/** The env var that holds each setting. */
export const SETTING_NAMES = {
  slug: "GITHUB_APP_SLUG",
  clientId: "GITHUB_APP_CLIENT_ID",
  clientSecret: "GITHUB_APP_CLIENT_SECRET",
  privateKey: "GITHUB_APP_PRIVATE_KEY",
} as const;

export type AppSettings = Record<keyof typeof SETTING_NAMES, string>;

/** "A", "A and B", "A, B and C". */
function listed(names: string[]): string {
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** Why the server can not start with these settings, or null. An empty value is a missing one. */
export function settingsProblem(settings: Partial<AppSettings>): string | null {
  const keys = Object.keys(SETTING_NAMES) as (keyof AppSettings)[];
  const missing = keys.filter((key) => !settings[key]).map((key) => SETTING_NAMES[key]);
  if (missing.length === 0 || missing.length === keys.length) return null;
  return `Set all four GitHub App settings, or none: ${listed(missing)} ${missing.length === 1 ? "is" : "are"} missing.`;
}

export const KEY_NOT_PEM =
  `${SETTING_NAMES.privateKey} is not a private key in PEM form. Its line breaks are often lost: in .env, ` +
  "write the key in single quotes over several lines, or in double quotes with \\n for each line break.";
