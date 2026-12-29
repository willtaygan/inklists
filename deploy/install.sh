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
old=$(readlink $srv/current 2>/dev/null || true)
at() { local file=$1; shift; INKLISTS_CODE=$rel INKLISTS_DB=$file bash "$rel/deploy/inklists-admin" "$@"; }
opens() { [[ $(INKLISTS_CODE=$1 INKLISTS_DB=$2 bash "$rel/deploy/inklists-admin" version 2>/dev/null) == current ]]; }
move() { local s; for s in -wal -shm ''; do [[ ! -e $1$s ]] || mv -T -- "$1$s" "$2$s" || return 1; done; }
drop() { rm -f -- "$1" "$1-wal" "$1-shm" "$1.part" "$1.part-journal"; }
stopped=$var/data/stopped.sqlite; next=$var/data/next.sqlite; trial=$var/data/trial.sqlite
readonly srv rel var db pool unit stopped next trial    # undo depends on these: nothing may stand in for them
stamp=${commit:0:12}-$(date -u +%Y%m%dT%H%M%SZ)
# An upgrade that was cut off (power, kill -9) may have left the lists set aside. If the release in use can open
# the live file, that upgrade had finished; otherwise nobody could save anything to it, and the lists go back.
if [[ -e $stopped ]]; then
    if [[ -n $old && -e $db ]] && opens "$old" $db; then move $stopped "$var/private/left-$stamp.sqlite"
    else [[ ! -e $db ]] || move $db "$var/private/unfinished-$stamp.sqlite"; move $stopped $db; fi
fi
[[ -e $db || -z $old ]] || fail "InkLists is installed but its lists ($db) are missing. Restore a copy first; see README.md. Nothing was changed."
before=$var/private/before-$stamp.sqlite; upgrade=0
if [[ -e $db ]]; then
    # Try this release on a copy first, so a release that cannot open the database never goes live.
    at $db copy "$before" >/dev/null
    drop $trial
    at $trial restore "$before" >/dev/null || { drop $trial; fail 'this release cannot open the current database; nothing was changed.'; }
    drop $trial
    opens "$rel" "$before" || upgrade=1
fi
pool_was=; [[ ! -e $pool ]] || { pool_was=$(mktemp); cp -p $pool "$pool_was"; }

# Nothing below is in use until the last step, the switch. So undoing never throws away a saved edit: while the
# lists are being upgraded the site answers with an error, and phones keep their edits and send them again.
undo() {
    [[ $BASHPID == "$$" ]] || exit 1
    set +e; trap - ERR; trap '' HUP INT TERM PIPE
    # With no $db yet, a $db-wal beside it still belongs to the lists set aside and holds the newest edits.
    drop $next
    if [[ -e $stopped ]]; then [[ ! -e $db ]] || drop $db; move $stopped $db; fi
    if [[ -n $pool_was ]]; then cp -p "$pool_was" $pool; else rm -f $pool; fi
    php-fpm8.3 -t 2>/dev/null && systemctl reload php8.3-fpm
    fail 'that did not work; the previous state is back.'
}
set -E
trap undo ERR HUP INT TERM
if (( upgrade )); then
    systemctl stop inklists-nightly.service 2>/dev/null || true
    mv -T -- $db $stopped                      # from here every new request is refused
    pids=$(pgrep -u inklists -f '^php-fpm: pool inklists' || true)
    for p in $pids; do kill -KILL "$p" 2>/dev/null || true; done    # unanswered edits are sent again
    for p in $pids; do for _ in {1..50}; do [[ -e /proc/$p ]] || break; sleep .1; done; [[ ! -e /proc/$p ]]; done
    for s in -wal -shm; do [[ ! -e $db$s ]] || mv -T -- "$db$s" "$stopped$s"; done
    at $stopped copy "$before" >/dev/null
    drop $next
    at $stopped copy $next >/dev/null
    at $next migrate
    move $next $db
else
    at $db migrate
fi
install -m 0644 "$rel/deploy/fpm-pool.conf" $pool
php-fpm8.3 -t 2>/dev/null
systemctl reload-or-restart php8.3-fpm
for i in 1 2 3 4 5 6 7 8 9 10; do [[ ! -S /run/php/inklists.sock ]] || break; sleep 1; done
python3 -I "$rel/deploy/fpm-check.py" "$rel/public"
trap '' HUP INT TERM
ln -sfnT "$rel" $srv/current
trap - ERR
drop $stopped                                  # $before is a checked copy of it
trap - HUP INT TERM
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
