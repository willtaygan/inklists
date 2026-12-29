#!/usr/bin/env bash
# Goes back from 0.10 to 0.9, the release before the last upgrade:  sudo bash /srv/inklists/current/deploy/back-to-0.9.sh
# rollback.sh cannot, because 0.10 changed the database. This first takes a copy, then takes out only what 0.10 added: who may
# invite, and who made which invite. Lists, items, people, passwords and signed-in devices stay, also what was added since.
set -euo pipefail
fail() { echo "back-to-0.9: $*" >&2; exit 1; }
(( EUID == 0 )) || fail 'run with sudo.'
cd /
now=$(readlink /srv/inklists/current); to=$(cat /srv/inklists/previous 2>/dev/null) || fail 'there is no earlier release.'
newest() { basename "$(printf '%s\n' "$1"/migrations/*.sql | sort | tail -1)"; }
[[ $(newest "$now") == 002_can_invite.sql && $(newest "$to") == 001_core.sql ]] || fail 'this only goes from 0.10 back to 0.9; nothing was changed.'
exec 9>/run/lock/inklists-install.lock
flock -n 9 || fail 'an upgrade is running; nothing was changed.'
copy=/var/lib/inklists/private/before-going-back-$(date +%F-%H%M%S).sqlite
trap '' HUP INT TERM
runuser -u inklists -- php -r '
    umask(077); $d = new PDO("sqlite:/var/lib/inklists/data/lists.sqlite"); $d->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $d->exec("PRAGMA busy_timeout = 10000; BEGIN IMMEDIATE; COMMIT");
    $version = (int)$d->query("PRAGMA user_version")->fetchColumn();
    if ($version === 1) exit(0); // an earlier run was cut off after this step: only the switch is left
    if ($version !== 2) { fwrite(STDERR, "The database is not from 0.10.\n"); exit(1); }
    $d->exec("VACUUM INTO " . $d->quote($argv[1]));
    $d->exec("BEGIN IMMEDIATE");
    foreach (["ALTER TABLE people DROP COLUMN can_invite", "ALTER TABLE invites DROP COLUMN made_by", "DELETE FROM schema_meta WHERE version = 2", "PRAGMA user_version = 1"] as $q) $d->exec($q);
    $d->exec("COMMIT");' "$copy" || fail 'the database could not be changed; nothing was changed.'
INKLISTS_LOCKED=1 bash "$now/deploy/rollback.sh" && { echo 'Everything in the lists was kept.'; [[ ! -e $copy ]] || echo "A copy from just before is $copy. Only 0.10 can restore it."; exit 0; }
bash "$now/deploy/inklists-admin" migrate >/dev/null && fail 'going back did not work, so 0.10 is still running, with all lists. Who may invite has to be set again.'
fail "going back did not work and 0.10 cannot open the lists. They are safe. Run this again, or: sudo inklists-admin migrate"
