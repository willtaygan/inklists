#!/usr/bin/env bash
# Goes back to the release before the last upgrade:  sudo bash /srv/inklists/current/deploy/rollback.sh
# Refuses if that release cannot open today's database, so no edits are ever thrown away. Goes back one release only:
# to go forward again, run go-live.sh from the newer package.
set -euo pipefail
fail() { echo "rollback: $*" >&2; exit 1; }
(( EUID == 0 )) || fail 'run with sudo.'
if [[ -z ${INKLISTS_LOCKED:-} ]]; then # back-to-0.10.sh holds it already
    exec 9>/run/lock/inklists-install.lock
    flock -n 9 || fail 'an upgrade is running.'
fi
now=$(readlink /srv/inklists/current); to=$(cat /srv/inklists/previous 2>/dev/null) || fail 'there is no earlier release.'
[[ -d $to && $to == /srv/inklists/releases/* && $to != "$now" ]] || fail 'there is no earlier release.'
[[ $(INKLISTS_CODE=$to bash "$now/deploy/inklists-admin" version) == current ]] \
    || fail 'the earlier release cannot open the current database; nothing was changed.'
python3 -I "$to/deploy/fpm-check.py" "$to/public" || fail 'the earlier release does not answer; nothing was changed.'
trap '' HUP INT TERM
ln -sfnT "$to" /srv/inklists/current
rm -f /srv/inklists/previous
echo "Now running $(basename "$to")."
