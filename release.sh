#!/bin/bash
set -e

# Ask for version
read -p "Version (e.g. 0.1.3): " VERSION

# Ask for changelog
echo "Changelog (press Enter twice when done):"
NOTES=""
while IFS= read -r line; do
  [[ -z "$line" ]] && break
  NOTES="$NOTES$line\n"
done
NOTES="${NOTES%\\n}"

# Bump version in tauri.conf.json
node -e "
  const fs = require('fs');
  const conf = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  conf.version = '$VERSION';
  fs.writeFileSync('src-tauri/tauri.conf.json', JSON.stringify(conf, null, 2) + '\n');
"

echo "✓ Bumped tauri.conf.json to $VERSION"

# Commit and push
git add src-tauri/tauri.conf.json
git commit -m "Bump version to $VERSION"
git push origin main

# Create annotated tag with changelog as message
git tag -a "v$VERSION" -m "$NOTES"
git push origin "v$VERSION"

echo ""
echo "✓ Released v$VERSION — check GitHub Actions for build progress"

# Bump the Homebrew tap (GnosApp/homebrew-gnos) to match. This blocks until
# the macOS release asset actually exists (see the script's own polling
# loop — up to 5 min), so it can take a while if the CI build is slow.
# It cannot push to homebrew-gnos itself (no write access from this
# machine as of 2026-08) — it clones fresh, bumps version/sha256, commits
# locally, and prints the push command for you to run.
echo ""
echo "Updating Homebrew cask..."
# Not fatal to the release itself (the app is already tagged/pushed at
# this point) if this fails or times out — just report and move on rather
# than let `set -e` make a slow/broken cask update look like the release
# failed.
./scripts/update-homebrew-cask.sh "$VERSION" || echo "⚠ Cask update failed/timed out — run it manually later: ./scripts/update-homebrew-cask.sh $VERSION"
