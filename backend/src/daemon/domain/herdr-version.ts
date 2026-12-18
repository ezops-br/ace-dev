export const MIN_HERDR_VERSION = "0.1.23";
const minimum = MIN_HERDR_VERSION.split(".").map(Number);

/** Whether the release reported by hc --version can run the packaged daemon. */
export function supportsHerdrVersion(output: string): boolean {
  const match = /^hc (\d+)\.(\d+)\.(\d+)$/.exec(output.trim());
  if (!match) return false;
  for (let i = 0; i < minimum.length; i++) {
    const part = Number(match[i + 1]);
    if (part !== minimum[i]) return part > minimum[i];
  }
  return true;
}
