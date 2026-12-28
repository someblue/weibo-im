#!/bin/bash
# Only the trusted Linux CLI and its native binding, pinned to pnpm-lock.yaml.
set -euo pipefail
cd "${RUNNER_TEMP:?}"
mkdir -m 700 signer
cd signer
install_cli_part() {
  local package=$1 checksum=$2
  local out="node_modules/@tauri-apps/$package"
  mkdir -p "$out"
  curl -fsS --proto '=https' "https://registry.npmjs.org/@tauri-apps/$package/-/$package-2.11.4.tgz" -o part.tgz
  test "$(openssl dgst -sha512 -binary part.tgz | openssl base64 -A)" = "$checksum"
  tar --strip-components=1 -xzf part.tgz -C "$out"
}
install_cli_part cli 'R8xGtMpwyetawSqm9kYOuMmEqkhUbvcUy8n0aNXIxollKBLESUu5f4Fx+64hgASYm1H+jSWq6jCW6zqTnH6hqQ=='
install_cli_part cli-linux-x64-gnu '2VRNWl84FOH0m2giiDkO2h0QXlcMJeX+zJDpI5kDIQAx6s+geF3v48F4DXfJez4GS/FdoDGnPnw1C2iYGbQ7bQ=='
node node_modules/@tauri-apps/cli/tauri.js signer sign --help > /dev/null
