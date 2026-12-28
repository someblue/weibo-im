#!/bin/bash
# macOS. Build only the server and CLI, once for both processes.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
[[ "$(uname)" == Darwin ]] || { echo 'BLOCKED: requires macOS with lsof' >&2; exit 2; }
[[ $# == 0 || ( $# == 1 && $1 == --offline ) ]] || { echo 'usage: bash scripts/qa/parallel.sh [--offline]' >&2; exit 2; }
revision=$(git rev-parse HEAD)
qa="$PWD/scripts/qa"
root=$(mktemp -d "${TMPDIR:-/tmp}/im-qa.XXXXXXXX")
root=$(cd "$root" && pwd -P)
trap 'rm -r -- "$root"' EXIT
free=$(df -Pk "$root" | awk 'END {print $4}')
echo "available KiB: $free" >&2
(( free >= 4194304 )) || { echo 'BLOCKED: need 4 GiB headroom for temporary build' >&2; exit 2; }
git archive "$revision" -- src resources public scripts/build-cli.mjs scripts/desktop-launcher.cjs \
  package.json pnpm-lock.yaml pnpm-workspace.yaml next.config.ts tsconfig.json postcss.config.mjs | tar -xf - -C "$root"
cd "$root"
pm=(corepack pnpm)
if ! command -v corepack >/dev/null; then pm=(pnpm); fi
echo 'Installing from locked dependencies' >&2
env -i PATH="$PATH" HOME="$HOME" CI=1 "${pm[@]}" install --frozen-lockfile --package-import-method=clone-or-copy "$@" >&2 ||
  { echo 'BLOCKED: locked dependencies unavailable' >&2; exit 2; }
mkdir home
clean=(env -i HOME="$PWD/home" TMPDIR="$PWD/home" PATH="$(dirname "$(command -v node)"):/usr/bin:/bin" NEXT_TELEMETRY_DISABLED=1)
"${clean[@]}" node --input-type=module - "$qa" "$revision" <<'NODE'
const { installServiceGuard } = await import(process.argv[2] + "/identity.mjs");
installServiceGuard(process.argv[3]);
NODE
"${clean[@]}" node node_modules/next/dist/bin/next build >&2
"${clean[@]}" node "$qa/parallel.mjs" "$revision" "${IM_QA_RUN:-}"
