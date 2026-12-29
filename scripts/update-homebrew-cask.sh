#!/bin/bash
# Bumps the GnosApp/homebrew-gnos cask (Casks/gnos.rb) to a new release —
# run this AFTER release.sh's GitHub Actions build has finished and
# published the release (the script polls the GitHub Releases API, not
# Actions, so it waits for the actual .tar.gz asset to exist).
#
# Homebrew does not auto-detect new GitHub releases — brew upgrade --cask
# only picks up a new version once Casks/gnos.rb's version/sha256 fields
# are bumped to match. This script does that bump; it does NOT push (no
# write access to homebrew-gnos from this machine as of 2026-08 — see
# HANDOFF_A38.md session 12/13 if that's changed and this script should be
# updated to push automatically).
set -e

VERSION="$1"
if [[ -z "$VERSION" ]]; then
  read -p "Version to update the cask to (e.g. 0.2.4): " VERSION
fi
VERSION="${VERSION#v}" # strip a leading v if pasted in

ASSET_URL="https://github.com/GnosApp/Gnos/releases/download/v${VERSION}/Gnos.app.tar.gz"

echo "Waiting for v${VERSION}'s macOS release asset to exist..."
for i in $(seq 1 30); do
  if curl -sfL -o /dev/null "$ASSET_URL"; then
    echo "✓ Found $ASSET_URL"
    break
  fi
  if [[ $i -eq 30 ]]; then
    echo "✗ Gave up waiting after 5 minutes — check the release build actually finished:" >&2
    echo "  https://github.com/GnosApp/Gnos/actions" >&2
    exit 1
  fi
  sleep 10
done

echo "Downloading and hashing..."
TMP_TAR=$(mktemp -t gnos-cask-XXXXXX.tar.gz)
curl -sL -o "$TMP_TAR" "$ASSET_URL"
SHA256=$(shasum -a 256 "$TMP_TAR" | awk '{print $1}')
rm -f "$TMP_TAR"
echo "✓ sha256: $SHA256"

TMP_TAP=$(mktemp -d -t homebrew-gnos-XXXXXX)
echo "Cloning homebrew-gnos into $TMP_TAP..."
git clone -q https://github.com/GnosApp/homebrew-gnos.git "$TMP_TAP"

CASK_FILE="$TMP_TAP/Casks/gnos.rb"
if [[ ! -f "$CASK_FILE" ]]; then
  echo "✗ $CASK_FILE not found — did the tap's layout change?" >&2
  exit 1
fi

# Only the version and sha256 lines ever change between releases — sed
# them in place rather than regenerating the whole file, so any manual
# edits made directly on GitHub (postflight block, depends_on syntax
# fixes, etc.) survive.
sed -i '' -E "s/version \"[^\"]+\"/version \"${VERSION}\"/" "$CASK_FILE"
sed -i '' -E "s/sha256 \"[^\"]+\"/sha256 \"${SHA256}\"/" "$CASK_FILE"

cd "$TMP_TAP"
git diff Casks/gnos.rb
git add Casks/gnos.rb
git commit -q -m "Update gnos to v${VERSION}"

echo ""
echo "✓ Cask bumped to v${VERSION} in $TMP_TAP"
echo ""
echo "This machine has no push access to homebrew-gnos — push it yourself:"
echo "  cd $TMP_TAP && git push origin main"
echo ""
echo "Or copy Casks/gnos.rb's new version/sha256 lines into the file on"
echo "GitHub directly (same edit-in-browser flow used to set it up)."
