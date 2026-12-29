#!/usr/bin/env bash
# Installs or upgrades InkLists. Does not touch Caddy (caddy-site.sh does) or any other site's files.
# Run from the unpacked package:  sudo bash install.sh   (go-live.sh does this, and writes /etc/inklists.conf first)
set -euo pipefail
fail() { echo "install: $*" >&2; exit 1; }
(( EUID == 0 )) || fail 'run with sudo.'
cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.."
sha256sum --quiet --strict -c SHA256SUMS || fail 'the package does not match its checksums; nothing was changed.'
commit=$(cat COMMIT)
[[ $commit =~ ^[0-9a-f]{40}$ ]] || fail 'bad COMMIT file.'
for t in php php-fpm8.3 python3 curl runuser; do command -v $t >/dev/null || fail "$t is missing."; done
getent passwd caddy >/dev/null || fail 'the caddy user is missing.'
[[ -e /etc/inklists.conf ]] || fail 'it is not set up yet; run go-live.sh.'
# The login that may collect the copy without passwords. Without one, only root can.
reader=$(sed -n 's/^copy_user=//p' /etc/inklists.conf); reader=${reader:-inklists}
exec 9>/run/lock/inklists-install.lock
flock -n 9 || fail 'already running.'
srv=/srv/inklists; rel=$srv/releases/${commit:0:12}; var=/var/lib/inklists; db=$var/data/lists.sqlite
pool=/etc/php/8.3/fpm/pool.d/inklists.conf; unit=/etc/systemd/system

getent passwd inklists >/dev/null \
    || useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin inklists
install -d -m 0755 $srv $srv/releases $var
install -d -m 0700 -o inklists -g inklists $var/data $var/private
install -d -m 2750 -o inklists -g "$(id -gn "$reader")" $var/offsite
if [[ ! -d $rel ]]; then
    [[ ! -d $rel.part ]] || find "$rel.part" -delete
    install -d -m 0755 "$rel.part"
    cp -r --no-preserve=all bin deploy migrations public src COMMIT "$rel.part/"
    chmod -R u=rwX,go=rX "$rel.part"
    mv -T "$rel.part" "$rel"
fi
admin() { INKLISTS_CODE=$rel INKLISTS_DB=${DBX:-$db} bash "$rel/deploy/inklists-admin" "$@"; }

old=$(readlink $srv/current 2>/dev/null || true)
before=
if [[ -e $db ]]; then
    # Try this release on a copy first, so a release that cannot open the database never goes live.
    before=$var/private/before-${commit:0:12}-$(date -u +%Y%m%dT%H%M%SZ).sqlite
    INKLISTS_CODE=${old:-$rel} bash "$rel/deploy/inklists-admin" copy "$before" >/dev/null
    trial=$var/data/trial.sqlite
    clean_trial() { rm -f -- $trial $trial-wal $trial-shm; }
    clean_trial
    DBX=$trial admin restore "$before" >/dev/null || { clean_trial; fail 'this release cannot open the current database; nothing was changed.'; }
    clean_trial
fi
pool_was=; [[ ! -e $pool ]] || { pool_was=$(mktemp); cp -p $pool "$pool_was"; }

undo() {
    trap - ERR
    echo 'install: that did not work. Putting things back.' >&2
    if [[ -n $pool_was ]]; then cp -p "$pool_was" $pool; else rm -f $pool; fi
    if [[ -n $old ]]; then
        ln -sfnT "$old" $srv/current
        if [[ ${migrated:-0} == 1 ]]; then
            for f in "$db" "$db-wal" "$db-shm"; do [[ ! -e $f ]] || mv -- "$f" "$f.failed-${commit:0:12}"; done
            INKLISTS_CODE=$old bash "$rel/deploy/inklists-admin" restore "$before" >/dev/null || echo "install: restore $before by hand." >&2
        fi
    else
        rm -f $srv/current
    fi
    php-fpm8.3 -t 2>/dev/null && systemctl reload php8.3-fpm
    fail 'the previous state is back.'
}
trap undo ERR
[[ -n $before && $(INKLISTS_CODE=$rel INKLISTS_DB=$before bash "$rel/deploy/inklists-admin" version) == current ]] || migrated=1
ln -sfnT "$rel" $srv/current
admin migrate
install -m 0644 "$rel/deploy/fpm-pool.conf" $pool
php-fpm8.3 -t 2>/dev/null
systemctl reload php8.3-fpm
for i in 1 2 3 4 5 6 7 8 9 10; do [[ ! -S /run/php/inklists.sock ]] || break; sleep 1; done
python3 -I "$rel/deploy/fpm-check.py" "$rel/public"
trap - ERR
[[ -z $pool_was ]] || rm -f "$pool_was"
[[ -z $old || $old == "$rel" ]] || echo "$old" > $srv/previous

install -m 0755 "$rel/deploy/inklists-admin" /usr/local/sbin/inklists-admin
install -m 0644 "$rel/deploy/logrotate.conf" /etc/logrotate.d/inklists
install -m 0644 "$rel/deploy/inklists-nightly.service" "$rel/deploy/inklists-nightly.timer" $unit/
systemctl daemon-reload
systemctl enable -q --now inklists-nightly.timer
systemctl start inklists-nightly.service || fail 'this release is live, but its nightly copy failed: journalctl -u inklists-nightly'
# Keep only the five newest copies made before upgrades.
find $var/private -name 'before-*.sqlite' -printf '%T@ %p\n' | sort -rn | tail -n +6 | cut -d' ' -f2- | xargs -r -d '\n' rm -f --
echo "InkLists ${commit:0:12} is installed and answering. Tonight's copies work."
