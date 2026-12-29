#!/usr/bin/env bash
# Makes build/inklists-package.tar.gz from the last commit (not from unsaved files).
set -euo pipefail
cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.."
[[ -z $(git status --porcelain) ]] || { echo 'pack: commit your changes first.' >&2; exit 1; }
work=$(mktemp -d); mkdir -p build "$work/inklists"
git archive HEAD bin deploy migrations public src | tar -x -C "$work/inklists"
git rev-parse HEAD > "$work/inklists/COMMIT"
(cd "$work/inklists" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS)
tar -C "$work" --owner=0 --group=0 --numeric-owner -czf build/inklists-package.tar.gz inklists
find "$work" -delete
sha256sum build/inklists-package.tar.gz
