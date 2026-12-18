import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { MIN_HERDR_VERSION, supportsHerdrVersion } from "../domain/herdr-version.js";

const run = promisify(execFile);
// SHA-256 values from the pinned release's manifest.json on releases.herdr.dev.
const checksums: Record<string, string> = {
  "linux-aarch64": "7ea2d4a3ed1d5b8b93331f72666aabf6e219dc73c1791a84ab4ff4a6ef93483d",
  "linux-x86_64": "c2779a183d8dae5183e08a3492b7fcb24e95d5da26386428365a884a9c02066d",
  "macos-aarch64": "42627cb9328d181b80aaa82f64e4f404fd7df12f9f8c723269d7208d5ea76d09",
  "macos-x86_64": "e0fb56a1ed6209bfff082ad78344e2b5847fbe3122db55df355d5bbb4c2a8e33",
  "windows-x86_64": "453e31fdb4827b087ae0e8e596e73882fe66be0d6c9e9d27afe4a90f8b31d723",
};

async function works(binary: string): Promise<boolean> {
  try {
    const { stdout } = await run(binary, ["--version"], { cwd: homedir(), timeout: 10_000 });
    return supportsHerdrVersion(stdout);
  } catch { return false; }
}

/** The packaged daemon reuses Herdr or installs the complete release, including Windows ConPTY. */
export async function installHerdr(): Promise<string> {
  if (await works("hc")) return "hc";
  const windows = process.platform === "win32";
  const os = windows ? "windows" : process.platform === "darwin" ? "macos" : process.platform;
  const arch = process.arch === "x64" ? "x86_64" : process.arch === "arm64" ? "aarch64" : process.arch;
  const target = os + "-" + arch;
  if (!checksums[target]) throw new Error("No Herdr Core release for " + target + ".");
  const root = join(homedir(), ".ace", "runtime");
  const folder = join(root, "herdr-" + MIN_HERDR_VERSION + "-" + target);
  const executable = windows ? "herdr-core.exe" :
    os === "macos" ? "Herdr Core.app/Contents/MacOS/herdr-core" : "herdr-core";
  const binary = join(folder, executable);
  if (await works(binary)) return binary;
  console.log("Installing Herdr Core " + MIN_HERDR_VERSION + " for " + target + ".");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(root, ".herdr-"));
  try {
    const extension = windows ? "zip" : "tar.gz";
    const url = "https://releases.herdr.dev/core/" + MIN_HERDR_VERSION + "/herdr-core-" + target + "." + extension;
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error("Herdr Core download returned HTTP " + response.status + ".");
    const bytes = Buffer.from(await response.arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== checksums[target]) {
      throw new Error("Herdr Core checksum mismatch. Run the connection command again.");
    }
    const archive = join(stage, "release." + extension);
    await writeFile(archive, bytes);
    const tar = windows ? join(process.env.SystemRoot!, "System32", "tar.exe") : "tar";
    await run(tar, ["-xf", archive, "-C", stage]);
    await rm(archive);
    if (!await works(join(stage, executable))) throw new Error("The Herdr Core release cannot run on this computer.");
    try {
      await rename(stage, folder);
    } catch (error) {
      // Another connection may have finished the same installation.
      if (!await works(binary)) throw error;
    }
    return binary;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
