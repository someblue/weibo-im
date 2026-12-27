#!/bin/bash
set -euo pipefail
mode=${1:?use candidate, preview or release-adhoc}
out=${2:?give an empty output directory}
app="${CARGO_TARGET_DIR:-src-tauri/target}/release/bundle/macos/Weibo IM.app"
version=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$app/Contents/Info.plist")
arch=$(lipo -archs "$app/Contents/MacOS/weibo-im")
case "$arch" in
  arm64) node_arch=arm64 ;;
  x86_64) node_arch=x64 ;;
  *) echo "Unsupported desktop executable architecture: $arch" >&2; exit 1 ;;
esac
runtime="$app/Contents/Resources/runtime"
lipo "$runtime/node" -verify_arch "$arch"
node -e 'const fs = require("node:fs"); const [file, arch] = process.argv.slice(1);
  if (JSON.parse(fs.readFileSync(file)).platform !== "darwin-" + arch) throw Error("App and runtime architectures differ")' "$runtime/manifest.json" "$node_arch"
mkdir -p "$out"
out=$(cd "$out" && pwd)
[[ -z "$(ls -A "$out")" ]] || { echo "Output directory must be empty"; exit 1; }
case "$mode" in
  release-adhoc)
    : "${GITHUB_REPOSITORY:?}" "${RELEASE_TAG:?}"
    [[ "$RELEASE_TAG" == "v$version" && -z "${APPLE_SIGNING_IDENTITY:-}" &&
       -z "${TAURI_SIGNING_PRIVATE_KEY:-}" && -z "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}" ]]
    node scripts/release/identity.mjs --check-runtime "$runtime/manifest.json"
    codesign -dv --verbose=4 "$app" 2>&1 | grep -Fx 'Signature=adhoc'
    ;;
  candidate|preview) ;;
  *) exit 2 ;;
esac
# Tauri rejects macOS executable paths with symlink components (including /var).
# Resolve the parent first. Bash can accept cd "" when a nested mktemp fails.
temp_root=$(CDPATH='' cd -P -- "${TMPDIR:-/tmp}" && pwd -P) || exit 1
stage=$(mktemp -d "$temp_root/weibo-im.XXXXXXXXXX") || exit 1
[[ "${stage%/*}" == "$temp_root" && "${stage##*/}" == weibo-im.?????????? &&
   -d "$stage" && -O "$stage" && ! -L "$stage" && ! "$stage" -ef . ]] || exit 1
stage_id=$(stat -f '%d:%i' "$stage") || exit 1
[[ -n "$stage_id" ]] || exit 1
mount="$stage/mount"
mounted=false
mount_dir_id=
volume_id=
same_dir() {
  local current_id
  [[ -n "$2" && -d "$1" && ! -L "$1" ]] || return 1
  current_id=$(stat -f '%d:%i' "$1") || return 1
  [[ "$current_id" == "$2" ]]
}
owns_volume() {
  same_dir "$stage" "$stage_id" && same_dir "$mount" "$volume_id"
}
cleanup() {
  if $mounted; then
    owns_volume || return 1
    if ! hdiutil detach "$mount"; then
      owns_volume || return 1
      hdiutil detach -force "$mount" || return 1
    fi
  fi
  same_dir "$stage" "$stage_id" || return 1
  # A detached mountpoint may disappear. If present, require the original bare directory.
  if [[ -e "$mount" || -L "$mount" ]]; then
    same_dir "$mount" "$mount_dir_id" || return 1
  fi
  rm -rf -- "$stage"
}
trap cleanup EXIT
mkdir -p "$stage/image" "$mount"
bare_id=$(stat -f '%d:%i' "$mount") || exit 1
[[ "${bare_id%:*}" == "${stage_id%:*}" ]] || exit 1
mount_dir_id=$bare_id
ditto "$app" "$stage/image/Weibo IM.app"
dmg="$out/Weibo-IM-macOS-$arch.dmg"
ln -s /Applications "$stage/image/Applications"
hdiutil create -quiet -volname "Weibo IM" -srcfolder "$stage/image" -ov -format UDZO "$dmg"
if [[ "$mode" == candidate ]]; then
  (cd "$out" && shasum -a 256 "./${dmg##*/}" > SHA256SUMS)
  exit 0
fi
hdiutil verify "$dmg" >/dev/null
same_dir "$stage" "$stage_id" && same_dir "$mount" "$mount_dir_id" || exit 1
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$dmg" >/dev/null
mounted=true
attached_id=$(stat -f '%d:%i' "$mount") || exit 1
[[ -n "$attached_id" && "${attached_id%:*}" != "${stage_id%:*}" ]] || exit 1
volume_id=$attached_id
codesign --verify --deep --strict "$mount/Weibo IM.app"
[[ $(readlink "$mount/Applications") == /Applications ]]
if [[ "$mode" == release-adhoc ]]; then
  node scripts/release/identity.mjs --check-runtime "$mount/Weibo IM.app/Contents/Resources/runtime/manifest.json"
fi
if [[ "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]; then
  # An ephemeral macOS runner can start the exact mounted application on its production port.
  curl -fsS --max-time 1 http://127.0.0.1:43183/api/desktop/health >/dev/null 2>&1 && exit 1
  "$mount/Weibo IM.app/Contents/MacOS/weibo-im" &
  app_pid=$!
  ready=false
  for ((attempt=0; attempt<45; attempt++)); do
    kill -0 "$app_pid" || break
    if curl -fsS --max-time 1 http://127.0.0.1:43183/api/desktop/health >"$stage/health" 2>/dev/null; then
      ready=true
      break
    fi
    sleep 1
  done
  kill "$app_pid" 2>/dev/null || true
  wait "$app_pid" || true
  $ready
  node -e 'const fs=require("fs"),h=JSON.parse(fs.readFileSync(process.argv[1])),m=require(process.argv[2]); if(h.buildId!==m.buildId || h.revision!==m.revision) process.exit(1)' "$stage/health" "$mount/Weibo IM.app/Contents/Resources/runtime/manifest.json"
fi
DESKTOP_RUNTIME_DIR="$mount/Weibo IM.app/Contents/Resources/runtime" pnpm test:desktop
if [[ "$mode" == release-adhoc ]]; then
  for bundle in "$mount/Weibo IM.app" "$stage/image/Weibo IM.app"; do
    codesign --verify --deep --strict "$bundle"
    codesign -dv --verbose=4 "$bundle" 2>&1 | grep -Fx 'Signature=adhoc'
  done
  # Compare the actual mounted paths with the app about to enter the updater archive.
  for member in Info.plist MacOS/weibo-im Resources/runtime/{node,manifest.json,server/package.json,server/.next/BUILD_ID}; do
    cmp "$mount/Weibo IM.app/Contents/$member" "$stage/image/Weibo IM.app/Contents/$member"
  done
  cmp "$stage/image/Weibo IM.app/Contents/Resources/runtime/manifest.json" src-tauri/runtime/manifest.json
  archive="Weibo-IM-macOS-$arch.app.tar.gz"
  COPYFILE_DISABLE=1 tar -czf "$out/$archive" -C "$stage/image" "Weibo IM.app"
  printf '%s\n' "$mode" > "$out/signing-mode.txt"
  node scripts/release-notes.mjs "$RELEASE_TAG" > "$out/notes.md"
  node scripts/release-notes.mjs "$RELEASE_TAG" --downloads > "$out/body.md"
fi
(cd "$out" && shasum -a 256 ./* > SHA256SUMS)
