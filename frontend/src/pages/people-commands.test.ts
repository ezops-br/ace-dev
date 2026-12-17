import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { daemonCommand, defaultComputerPlatform } from "./people-commands.ts";

test("the platform defaults to the browser's desktop OS and leaves phones unselected", () => {
  assert.equal(defaultComputerPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"), "macos");
  assert.equal(defaultComputerPlatform("Mozilla/5.0 (X11; Linux x86_64)"), "linux");
  assert.equal(defaultComputerPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "windows");
  assert.equal(defaultComputerPlatform("Mozilla/5.0 (Linux; Android 15)"), "");
  assert.equal(defaultComputerPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)"), "");
});

test("macOS and Linux use the installer from the daemon's own ACE server", () => {
  const command = "curl -fsSL 'https://ace.example/api/install/connect.sh' | env ACE_URL='https://ace.example' ACE_TOKEN='test-token' sh";
  assert.equal(daemonCommand("macos", "https://ace.example///", "test-token"), command);
  assert.equal(daemonCommand("linux", "https://ace.example", "test-token"), command);
});

test("the Terminal command passes literal values to curl and the installer", () => {
  const url = "https://ace.example/path's?x=$HOME&y=`false`";
  const token = "sample'; exit 12; $(false) \"with spaces\"";
  const shell = spawnSync("sh", ["-c", `
curl() {
  [ "$#" -eq 2 ] && [ "$1" = '-fsSL' ] && [ "$2" = "$EXPECTED_INSTALLER" ] || return 1
  printf '%s\\n' 'printf "%s\\n%s" "$ACE_URL" "$ACE_TOKEN"'
}
${daemonCommand("linux", url, token)}`], {
    env: { ...process.env, EXPECTED_INSTALLER: `${url}/api/install/connect.sh` },
    encoding: "utf8",
  });
  assert.equal(shell.status, 0, shell.stderr);
  assert.equal(shell.stdout, `${url}\n${token}`);
});

test("PowerShell uses single-quoted literal arguments and doubles embedded quotes", () => {
  assert.equal(
    daemonCommand("windows", "https://ace.example/path's/", "fake 'quoted’ $HOME `text`"),
    "& ([ScriptBlock]::Create((Invoke-RestMethod 'https://ace.example/path''s/api/install/connect.ps1'))) -AceUrl 'https://ace.example/path''s' -Token 'fake ''quoted’’ $HOME `text`'",
  );
});
