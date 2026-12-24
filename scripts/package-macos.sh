#!/bin/bash
set -euo pipefail
mode=${1:?use candidate, preview or release}
out=${2:?give an empty output directory}
app="${CARGO_TARGET_DIR:-src-tauri/target}/release/bundle/macos/Weibo IM.app"
version=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$app/Contents/Info.plist")
arch=$(lipo -archs "$app/Contents/MacOS/weibo-im")
case "$arch" in
  arm64) node_arch=arm64; updater_arch=aarch64 ;;
  x86_64) node_arch=x64; updater_arch=x86_64 ;;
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
  release|release-adhoc)
    : "${GITHUB_REPOSITORY:?}" "${RELEASE_TAG:?}"
    [[ "$RELEASE_TAG" == "v$version" ]]
    if [[ "$mode" == release ]]; then
      : "${APPLE_SIGNING_IDENTITY:?}" "${NOTARY_PROFILE:?}"
      codesign -dv --verbose=4 "$app" 2>&1 | grep -F "Authority=$APPLE_SIGNING_IDENTITY"
    fi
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
notarize() {
  xcrun notarytool submit "$1" --keychain-profile "$NOTARY_PROFILE" --wait --output-format json >"$stage/notary.json"
  node -e 'if (require(process.argv[1]).status !== "Accepted") process.exit(1)' "$stage/notary.json"
  xcrun stapler staple "$2"
  xcrun stapler validate "$2"
}
mkdir -p "$stage/image" "$mount"
bare_id=$(stat -f '%d:%i' "$mount") || exit 1
[[ "${bare_id%:*}" == "${stage_id%:*}" ]] || exit 1
mount_dir_id=$bare_id
ditto "$app" "$stage/image/Weibo IM.app"
candidate="$stage/image/Weibo IM.app"
dmg="$out/Weibo-IM-macOS-$arch.dmg"
if [[ "$mode" == release ]]; then
  ditto -c -k --keepParent "$candidate" "$stage/notary.zip"
  notarize "$stage/notary.zip" "$candidate"
fi
ln -s /Applications "$stage/image/Applications"
hdiutil create -quiet -volname "Weibo IM" -srcfolder "$stage/image" -ov -format UDZO "$dmg"
if [[ "$mode" == candidate ]]; then
  (cd "$out" && shasum -a 256 "./${dmg##*/}" > SHA256SUMS)
  exit 0
fi
if [[ "$mode" == release ]]; then
  codesign --timestamp --sign "$APPLE_SIGNING_IDENTITY" "$dmg"
  notarize "$dmg" "$dmg"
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
if [[ "$mode" == release ]]; then
  spctl --assess --type execute "$mount/Weibo IM.app"
  xcrun stapler validate "$mount/Weibo IM.app"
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
if [[ "$mode" == release || "$mode" == release-adhoc ]]; then
  archive="Weibo-IM-macOS-$arch.app.tar.gz"
  COPYFILE_DISABLE=1 tar -czf "$out/$archive" -C "$stage/image" "Weibo IM.app"
  pnpm exec tauri signer sign "$out/$archive" >/dev/null
  node -e 'process.stdout.write(Buffer.from(require("./src-tauri/tauri.conf.json").plugins.updater.pubkey, "base64"))' >"$stage/updater.pub"
  base64 -D <"$out/$archive.sig" >"$stage/update.minisig"
  minisign -Vm "$out/$archive" -p "$stage/updater.pub" -x "$stage/update.minisig"
  node scripts/release-notes.mjs "$RELEASE_TAG" > "$stage/notes.md"
  node --input-type=module - "$out" "$version" "$archive" "$updater_arch" "$stage/notes.md" <<'JS'
import fs from "node:fs";
const [out, version, archive, updaterArch, notesFile] = process.argv.slice(2);
const feed = { version, notes: fs.readFileSync(notesFile, "utf8"),
  pub_date: new Date().toISOString(), platforms: { [`darwin-${updaterArch}`]: {
    signature: fs.readFileSync(`${out}/${archive}.sig`, "utf8").trim(),
    url: `https://github.com/${process.env.GITHUB_REPOSITORY}/releases/download/v${version}/${archive}` } } };
fs.writeFileSync(`${out}/latest.json`, JSON.stringify(feed, null, 2) + "\n");
JS
fi
(cd "$out" && shasum -a 256 ./* > SHA256SUMS)
