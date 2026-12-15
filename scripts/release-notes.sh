#!/bin/sh
# Print the release notes for a version: its section of CHANGELOG.md, then
# how to get the images. Usage: scripts/release-notes.sh 1.2.3
set -eu

version="${1:?usage: release-notes.sh VERSION (without the leading v)}"
root="$(cd "$(dirname "$0")/.." && pwd)"
owner="${IMAGE_OWNER:-ptrsuk}"

# A rehearsal (ALLOW_UNRELEASED) reads the "Unreleased" section when the
# version has no section of its own yet.
section="$version"
if [ -n "${ALLOW_UNRELEASED:-}" ] && ! grep -q "^## $version\( \|\$\)" "$root/CHANGELOG.md"; then
    section="Unreleased"
fi

awk -v version="$section" '
    /^## / {
        if (printing) exit
        if ($2 == version) { printing = 1; next }
    }
    printing { print }
' "$root/CHANGELOG.md" | sed -e :a -e '/./,$!d' -e '/^\n*$/{$d;N;ba' -e '}'

cat <<NOTES

## Installing or updating

\`\`\`
ghcr.io/$owner/books-server:$version
ghcr.io/$owner/books-aligner:$version   (optional, for reading and listening in step)
\`\`\`

Both are built for amd64 and arm64. The attached \`docker-compose.yml\` and Unraid template are pinned to this version. New installs: see the [install guide](https://github.com/$owner/Books/blob/v$version/docs/install.md). Updating: pull the new image and restart; the database upgrades itself, and a copy from each of the last seven days is kept in the data folder under \`backups\`.
NOTES
