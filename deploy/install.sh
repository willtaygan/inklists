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
for m in mbstring pdo_sqlite sqlite3; do php -m | grep -xF $m >/dev/null || fail "PHP's $m is missing (Ubuntu's php8.3-mbstring and php8.3-sqlite3 have what it needs); nothing was changed."; done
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
stamp=${commit:0:12}-$(date -u +%Y%m%dT%H%M%SZ)
parts=(bin deploy migrations public src COMMIT)
whole() { local p; for p in "${parts[@]}"; do diff -rq -- "$p" "$rel/$p" >/dev/null 2>&1 || return 1; done; }
if ! whole; then    # not there yet, or a power cut left it with empty files
    [[ ! -d $rel.part ]] || find "$rel.part" -delete
    install -d -m 0755 "$rel.part"
    cp -r --no-preserve=all "${parts[@]}" "$rel.part/"
    chmod -R u=rwX,go=rX "$rel.part"
    sync -f "$rel.part"
    [[ ! -d $rel ]] || mv -T "$rel" "$rel.damaged-$stamp"
    mv -T "$rel.part" "$rel"
fi
old=$(readlink $srv/current 2>/dev/null || true)
at() { local file=$1; shift; INKLISTS_CODE=$rel INKLISTS_DB=$file bash "$rel/deploy/inklists-admin" "$@"; }
opens() { [[ $(INKLISTS_CODE=$1 INKLISTS_DB=$2 bash "$rel/deploy/inklists-admin" version 2>/dev/null) == current ]]; }
# Moves a whole database, the main file last: until that one has moved, the lists still count as being at $1.
# A page that ends just then puts its -wal into the main file and deletes it, so one that is gone by now is no fault.
move() { [[ -f $1 ]] || return 1; local s; for s in -wal -shm ''; do [[ ! -e $1$s ]] || mv -T -- "$1$s" "$2$s" 2>/dev/null || [[ -n $s && ! -e $1$s ]] || return 1; done; }
drop() { rm -f -- "$1" "$1-wal" "$1-shm" "$1.part" "$1.part-journal" "$1.new"*; }
stopped=$var/data/stopped.sqlite; next=$var/data/next.sqlite; trial=$var/data/trial.sqlite
readonly srv rel var db pool unit stopped next trial    # undo depends on these: nothing may stand in for them
# While the lists are set aside, an empty folder holds their place: nothing can then start empty lists there, not even
# the installer of an older release.
unblock() { [[ ! -d $db ]] || rmdir -- $db; }
# Puts lists that were set aside back. Never deletes any: the file that is not used is kept in private/.
put_back() {
    [[ -f $stopped ]] || return 0
    unblock || return 1
    local aside; aside=$var/private/unused-$stamp-$(date +%N).sqlite
    if [[ -f $db ]]; then echo "install: also keeping the other copy of the lists: $aside" >&2; fi
    if [[ -f $db && $1 == yes ]]; then move $stopped "$aside"
    else { [[ ! -f $db ]] || move $db "$aside"; } && move $stopped $db; fi
}
in_use() { [[ -n $old && -f $db ]] && opens "$old" $db && echo yes || echo no; }
# An empty file from a first install that was cut off holds no lists.
[[ -n $old || ! -f $db || -s $db || -s $db-wal ]] || drop $db
# An upgrade that was cut off (power, kill -9) may have left the lists set aside. A live file that the release in use
# can open may hold newer edits, so it stays; so does one with no release at all, because it was finished before it was
# moved there. Any other live file was never in use.
kept=$(in_use); [[ -n $old || ! -f $db ]] || kept=yes
put_back "$kept" && unblock || fail "the lists were set aside by an upgrade that was cut off, and could not be put back. They are safe in $var/data."
[[ -f $db || -z $old ]] || fail "InkLists is installed but its lists ($db) are missing. Restore a copy first; see README.md. Nothing was changed."
before=$var/private/before-$stamp.sqlite; upgrade=0
if [[ -f $db ]]; then
    # Try this release on a copy first, so a release that cannot open the database never goes live.
    at $db copy "$before" >/dev/null || { drop "$before"; fail 'could not copy the lists first (is the disk full?); nothing was changed.'; }
    drop $trial
    at $trial restore "$before" >/dev/null || { drop $trial; fail 'this release cannot open the current database; nothing was changed.'; }
    drop $trial
    opens "$rel" "$before" || upgrade=1
fi
pool_was=; [[ ! -e $pool ]] || { pool_was=$(mktemp); cp -p $pool "$pool_was"; }

# Nothing below is in use until the last step, the switch: while the lists are being upgraded the site answers with
# an error, and phones keep their edits and send them again.
undo() {
    [[ $BASHPID == "$$" ]] || exit 1
    set +e; trap - ERR; trap '' HUP INT TERM PIPE
    # With no $db yet, a $db-wal beside it still belongs to the lists set aside and holds the newest edits.
    drop $next
    local result='the previous state is back.'
    put_back "$(in_use)" && unblock || result="the lists are safe in $var/data, but not in use. Run this again."
    if [[ -z $pool_was ]] || ! cmp -s "$pool_was" $pool; then
        if [[ -n $pool_was ]]; then cp -p "$pool_was" $pool; else rm -f $pool; fi
        php-fpm8.3 -t 2>/dev/null && systemctl reload php8.3-fpm
    fi
    fail "that did not work; $result"
}
# Its error names the file at fault, which may be another site's.
fpm_ok() { local out; out=$(php-fpm8.3 -t 2>&1) || { echo "$out" >&2; return 1; }; }
set -E
trap undo ERR HUP INT TERM
if (( upgrade )); then
    systemctl stop inklists-nightly.service 2>/dev/null || true
    mv -T -- $db $stopped                      # from here every new request is refused
    mkdir -m 0700 $db
    pids=$(pgrep -u inklists || true)          # pages and inklists-admin commands
    for p in $pids; do kill -KILL "$p" 2>/dev/null || true; done    # unanswered edits are sent again
    for p in $pids; do for _ in {1..50}; do [[ -e /proc/$p ]] || break; sleep .1; done; [[ ! -e /proc/$p ]]; done
    for s in -wal -shm; do [[ ! -e $db$s ]] || mv -T -- "$db$s" "$stopped$s"; done
    at $stopped copy "$before" >/dev/null
    [[ -s $before ]]
    drop $next
    at $stopped copy $next >/dev/null
    at $next migrate
    [[ -s $next ]]
    unblock
    move $next $db
elif [[ ! -f $db ]]; then    # made beside its place, so that the file there is never half made
    drop $next
    at $next migrate
    [[ -s $next ]]
    move $next $db
fi
cmp -s "$rel/deploy/fpm-pool.conf" $pool || install -m 0644 "$rel/deploy/fpm-pool.conf" $pool
fpm_ok
# A reload cuts off the pages that other PHP sites are making right then, so only if PHP has not read this file yet.
if [[ ! -S /run/php/inklists.sock || $pool -nt /run/php/php8.3-fpm.pid ]]; then systemctl reload-or-restart php8.3-fpm; fi
for i in 1 2 3 4 5 6 7 8 9 10; do [[ ! -S /run/php/inklists.sock ]] || break; sleep 1; done
python3 -I "$rel/deploy/fpm-check.py" "$rel/public"
trap '' HUP INT TERM
[[ -z $old || $old == "$rel" ]] || echo "$old" > $srv/previous    # first, so a power cut cannot lose it
ln -sfnT "$rel" $srv/current
trap - ERR
sync -f $var
drop $stopped                                  # $before is a checked copy of it
trap - HUP INT TERM
[[ -z $pool_was ]] || rm -f "$pool_was"

install -m 0755 "$rel/deploy/inklists-admin" /usr/local/sbin/inklists-admin
install -m 0644 "$rel/deploy/logrotate.conf" /etc/logrotate.d/inklists
install -m 0644 "$rel/deploy/inklists-nightly.service" "$rel/deploy/inklists-nightly.timer" $unit/
systemctl daemon-reload
systemctl enable -q --now inklists-nightly.timer
systemctl start inklists-nightly.service || fail 'this release is live, but its nightly copy failed: journalctl -u inklists-nightly'
# Keep only the five newest copies made before upgrades.
find $var/private -name 'before-*.sqlite' -printf '%T@ %p\n' | sort -rn | tail -n +6 | cut -d' ' -f2- | xargs -r -d '\n' rm -f --
echo "InkLists ${commit:0:12} is installed and answering. Tonight's copies work."
