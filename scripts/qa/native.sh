#!/bin/bash
# macOS only. Never install, open, or modify a user's existing app.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
[[ "$(uname)" == Darwin ]] || exit 2
args=--prefer-offline
offline=false
for flag in "$@"; do
  case "$flag" in
    --offline) args=--offline; offline=true ;;
    --pair|--build-only|--hold|--foreground) ;;
    *) echo 'usage: bash scripts/qa/native.sh [--pair] [--offline] [--build-only|--hold|--foreground]' >&2; exit 2 ;;
  esac
done
export PATH="$HOME/.cargo/bin:$PATH"
command -v cargo >/dev/null
node --test scripts/qa/native.test.mjs >&2
revision=$(git rev-parse HEAD)
stamp=$(git show -s --format=%cI "$revision")
qa="$PWD/scripts/qa"
work=$(mktemp -d "${TMPDIR:-/tmp}/im-native.XXXXXXXX")
work=$(cd "$work" && pwd -P)
trap 'rm -r -- "$work"' EXIT
rustc --edition=2021 --test "$qa/foreground.rs" -o "$work/foreground-test"
"$work/foreground-test" >&2
free=$(df -Pk "$work" | awk 'END {print $4}')
echo "available KiB: $free" >&2
(( free >= 16777216 )) || { echo 'Need 16 GiB available for a cold build' >&2; exit 2; }
git archive "$revision" -- src src-tauri public resources scripts/qa/loopback.cjs scripts/build-cli.mjs \
  scripts/prepare-desktop.mjs scripts/build-acp-bridges.mjs scripts/sign-desktop.mjs scripts/desktop-launcher.cjs \
  package.json pnpm-workspace.yaml pnpm-lock.yaml next.config.ts postcss.config.mjs tsconfig.json | tar -xf - -C "$work"
cd "$work"
pm=(corepack pnpm)
if ! command -v corepack >/dev/null; then pm=(pnpm); fi
env -i PATH="$PATH" HOME="$HOME" CI=1 "${pm[@]}" install --frozen-lockfile --package-import-method=clone-or-copy "$args" >&2
mkdir home
env -i HOME="$PWD/home" TMPDIR="$PWD/home" CARGO_HOME="$HOME/.cargo" RUSTUP_HOME="$HOME/.rustup" \
  CARGO_NET_OFFLINE="$offline" CARGO_BUILD_JOBS=2 NEXT_TELEMETRY_DISABLED=1 \
  PATH="$(dirname "$(command -v node)"):$HOME/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
  node "$qa/native.mjs" "$revision" "$stamp" "$@"
