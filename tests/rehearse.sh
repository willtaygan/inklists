#!/usr/bin/env bash
# The whole rehearsal, from Git Bash on Windows: makes a fresh throwaway machine, runs both parts, then removes it.
# Needs build/rehearsal/{ubuntu.tar.gz,caddy.tar.gz} (README.md says where they come from). KEEP=1 leaves the machine.
set -euo pipefail
cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.."
export MSYS_NO_PATHCONV=1
vm=inklists-rehearsal; here=$(wslpath -u "$(pwd -W)" 2>/dev/null || pwd | sed 's|^/\(.\)/|/mnt/\1/|'); win=$(pwd -W)
has() { wsl.exe -l -q | tr -d '\0\r' | grep -qx $vm; }
bash deploy/pack.sh
# The release before, as it was, to upgrade from and go back to.
old=v0.10; work=$(mktemp -d); mkdir "$work/inklists"; git archive $old bin deploy migrations public src | tar -x -C "$work/inklists"; git rev-parse $old^{commit} > "$work/inklists/COMMIT"
tar -C "$work" --owner=0 --group=0 --numeric-owner -czf build/inklists-before.tar.gz inklists; find "$work" -delete
if has; then wsl.exe --unregister $vm >/dev/null; fi
wsl.exe --import $vm "$win/build/rehearsal/disk" "$win/build/rehearsal/ubuntu.tar.gz" --version 2 >/dev/null
run() { wsl.exe -d $vm -u root -- bash "$here/tests/$@" 2>&1 | tr -d '\0' | grep --line-buffered -v 'systemd user session'; }
run rehearsal-setup.sh "$here/build/rehearsal" "$here/tests/rehearsal.Caddyfile"
wsl.exe --terminate $vm >/dev/null
run rehearsal.sh "$here/build/inklists-package.tar.gz" "$here/build/inklists-before.tar.gz"
wsl.exe --terminate $vm >/dev/null
run rehearsal-2.sh "$here/tests/rehearsal.Caddyfile"
[[ -n ${KEEP:-} ]] || wsl.exe --unregister $vm >/dev/null
echo 'REHEARSAL PASSED'
