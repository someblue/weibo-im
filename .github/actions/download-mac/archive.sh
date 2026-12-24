set -euo pipefail
dest="${RUNNER_TEMP:?}/from-mac"
fail() { echo "$1" >&2; exit 1; }
case "$1" in
  prepare)
    # Never pass an empty name, glob or another producer's output to pattern.
    [[ "$ARCHIVE" == "backup-$GITHUB_RUN_ID-$GITHUB_SHA-macOS-$GITHUB_RUN_ATTEMPT" ]] || fail "Unexpected Mac archive name"
    [[ "$ARTIFACT_ID" =~ ^[1-9][0-9]*$ ]] || fail "Missing Mac upload receipt"
    [[ ! -e "$dest" && ! -L "$dest" ]] || fail "Mac download destination already exists"
    echo "Checking $ARCHIVE (upload ID $ARTIFACT_ID)"
    ;;
  wait)
    if [[ ! -e "$dest" && ! -L "$dest" ]]; then
      echo "Mac upload not listed yet, checking again in $2 seconds"
      sleep "$2"
      echo "retry=true" >> "$GITHUB_OUTPUT"
    fi
    ;;
  verify)
    [[ -d "$dest" && ! -L "$dest" ]] || fail "Mac download missing"
    for file in plain.zip encrypted.zip; do
      [[ -f "$dest/$file" && -s "$dest/$file" && ! -L "$dest/$file" ]] || fail "Invalid Mac download: $file"
      cmp "$RUNNER_TEMP/outgoing/$file" "$dest/$file"
    done
    ;;
  *) exit 1 ;;
esac
