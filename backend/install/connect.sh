#!/bin/sh
# ACE is licensed under https://polyformproject.org/licenses/perimeter/1.0.1/
# Run the whole bootstrap only after the download reaches the final line.
connect_ace() {
  set -eu
  umask 077
  unset computer_token
  computer_token=${ACE_TOKEN:?Run the command shown by Connect a computer.}
  unset ACE_TOKEN
  : "${ACE_URL:?Run the command shown by Connect a computer.}"
  os=$(uname -s)
  arch=$(uname -m)
  # Official SHA-256 values from nodejs.org/dist/v24.23.0/SHASUMS256.txt.
  case "$os-$arch" in
    Darwin-arm64) target=darwin-arm64; sha=fceeebf57c1f4f18aa6aa92114e60e3a55fa8a31210fffac52a2886b24a957c6 ;;
    Darwin-x86_64) target=darwin-x64; sha=fea7684ed898b204119a840a8283e7062eb61c5a185c1965996d2ebfc36ef666 ;;
    Linux-aarch64|Linux-arm64) target=linux-arm64; sha=bf65da170e4379961830989f2ae8e56cc537797ff836568da955ea66a267a7fd ;;
    Linux-x86_64) target=linux-x64; sha=87245483164e626bcc267117435d5642609c53df37a26cc51d9545cc9956b49a ;;
    *) echo "ACE supports macOS and Linux on x64 or ARM64." >&2; return 1 ;;
  esac
  root="$HOME/.ace/runtime"
  mkdir -p "$root"
  stage=$(mktemp -d "$root/.connect-XXXXXXXX")
  trap 'rm -rf "$stage"' EXIT
  version=v24.23.0
  node_bin=$(command -v node || :)
  node_works() { [ -n "$1" ] && "$1" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' 2>/dev/null; }
  checksum() {
    if command -v sha256sum >/dev/null 2>&1; then hash=$(sha256sum < "$1")
    else hash=$(shasum -a 256 < "$1"); fi
    printf '%s' "${hash%% *}"
  }
  if ! node_works "$node_bin"; then
    node_bin="$root/node-$version-$target"
    license="$root/node-$version.LICENSE"
    if ! node_works "$node_bin" || [ ! -s "$license" ]; then
      echo "Installing Node.js $version for $target."
      archive="node-$version-$target"
      curl -fsSL "https://nodejs.org/dist/$version/$archive.tar.gz" -o "$stage/node.tar.gz"
      if [ "$(checksum "$stage/node.tar.gz")" != "$sha" ]; then echo "Node.js checksum mismatch." >&2; return 1; fi
      tar -xzf "$stage/node.tar.gz" -C "$stage" "$archive/bin/node" "$archive/LICENSE"
      if ! node_works "$stage/$archive/bin/node"; then echo "This Node.js release cannot run on this computer." >&2; return 1; fi
      mv -f "$stage/$archive/LICENSE" "$license"
      mv -f "$stage/$archive/bin/node" "$node_bin"
    fi
  fi
  curl -fsSL "${ACE_URL%/}/api/install/daemon.mjs" -o "$stage/daemon.mjs"
  # Two ACE servers may serve different bundles to the same user at the same time.
  daemon="$root/daemon-$(checksum "$stage/daemon.mjs").mjs"
  mv -f "$stage/daemon.mjs" "$daemon"
  rm -rf "$stage"
  trap - EXIT
  ACE_TOKEN=$computer_token exec "$node_bin" "$daemon"
}
connect_ace
