#!/bin/sh
# Check that a release version is the one written in the code and that the
# changelog describes it. Usage: scripts/check-version.sh 1.2.3
set -eu

version="${1:?usage: check-version.sh VERSION (without the leading v)}"
root="$(cd "$(dirname "$0")/.." && pwd)"
failed=0

in_cargo="$(sed -n 's/^version = "\(.*\)"$/\1/p' "$root/server/Cargo.toml" | head -n 1)"
if [ "$in_cargo" != "$version" ]; then
    echo "server/Cargo.toml says version $in_cargo, not $version" >&2
    failed=1
fi

in_lock="$(awk '$0 == "name = \"books-server\"" { getline; gsub(/version = |"/, ""); print; exit }' "$root/server/Cargo.lock")"
if [ "$in_lock" != "$version" ]; then
    echo "server/Cargo.lock says version $in_lock, not $version (run cargo check in server/)" >&2
    failed=1
fi

if grep -q "^## $version\( \|\$\)" "$root/CHANGELOG.md"; then
    :
elif [ -n "${ALLOW_UNRELEASED:-}" ] && grep -q "^## Unreleased" "$root/CHANGELOG.md"; then
    # A rehearsal, before the section has been renamed.
    echo "CHANGELOG.md has no \"## $version\" section yet; using \"Unreleased\" for this rehearsal."
else
    echo "CHANGELOG.md has no \"## $version\" section" >&2
    failed=1
fi

if [ "$failed" -ne 0 ]; then
    echo "See docs/releasing.md." >&2
    exit 1
fi
echo "Version $version is consistent."
