export type ComputerPlatform = "macos" | "linux" | "windows";

export function defaultComputerPlatform(userAgent: string): ComputerPlatform | "" {
  if (/Windows NT/i.test(userAgent)) return "windows";
  if (/iPhone|iPad|iPod|Android/i.test(userAgent)) return "";
  if (/Macintosh/i.test(userAgent)) return "macos";
  if (/Linux/i.test(userAgent)) return "linux";
  return "";
}

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const powerShellQuote = (value: string) => `'${value.replace(/['\u2018-\u201b]/g, "$&$&")}'`;

export function daemonCommand(platform: ComputerPlatform, aceUrl: string, token: string): string {
  const base = aceUrl.replace(/\/+$/, "");
  if (platform === "windows") {
    const installer = powerShellQuote(`${base}/api/install/connect.ps1`);
    return `& ([ScriptBlock]::Create((Invoke-RestMethod ${installer}))) -AceUrl ${powerShellQuote(base)} -Token ${powerShellQuote(token)}`;
  }
  const installer = shellQuote(`${base}/api/install/connect.sh`);
  return `curl -fsSL ${installer} | env ACE_URL=${shellQuote(base)} ACE_TOKEN=${shellQuote(token)} sh`;
}
