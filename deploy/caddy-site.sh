#!/usr/bin/env bash
# Adds or removes ONLY the marked inklists block in the Caddyfile:  sudo bash caddy-site.sh add|remove
# Validates first, keeps a copy of the file it replaces, and puts that copy back if any existing site
# answers differently afterwards.
set -euo pipefail
fail() { echo "caddy-site: $*" >&2; exit 1; }
(( EUID == 0 )) || fail 'run with sudo.'
op=${1:-}
[[ $op == add || $op == remove ]] || fail 'usage: caddy-site.sh add|remove'
cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"
live=/etc/caddy/Caddyfile
host=$(sed -n 's/^host=//p' /etc/inklists.conf)
[[ -n $host ]] || fail 'no address in /etc/inklists.conf; run go-live.sh.'
copies=/var/lib/inklists-caddy
exec 9>/run/lock/inklists-caddy.lock
flock -n 9 || fail 'already running.'
systemctl is-active -q caddy || fail 'Caddy is not running; stopping.'
work=$(mktemp -d)
new=
cleanup() { rm -f -- "$work/new" "$work/err"; rmdir -- "$work"; [[ -z $new ]] || rm -f -- "$new"; }
trap cleanup EXIT
chmod 755 "$work"

python3 -I - "$op" $live caddy-block.txt "$work/new" "$host" <<'PY'
import sys
op, live, block_file, out, host = sys.argv[1:]
def read(p):
    with open(p, encoding='utf-8', newline='') as f:
        return f.read()
text, block = read(live), read(block_file).replace('SITE_HOST', host)
first, last = '# >>> inklists', '# <<< inklists'
if op == 'add':
    if first in text or f'\n{host} {{' in '\n' + text:
        sys.exit('caddy-site: the block is already there; nothing to do.')
    if not text.endswith('\n'):
        sys.exit('caddy-site: the Caddyfile does not end with a newline; nothing changed.')
    result = text + '\n' + block
else:
    if text.count(first) != 1 or text.count(last) != 1:
        sys.exit('caddy-site: the marked block is not there exactly once; nothing changed.')
    i, j = text.index(first), text.index(last) + len(last) + 1
    result = text[:i].removesuffix('\n') + text[j:]
with open(out, 'w', encoding='utf-8', newline='') as f:
    f.write(result)
PY

if [[ $op == add ]]; then
    [[ -S /run/php/inklists.sock ]] || fail 'the server is not running yet; run install.sh first.'
    ours=$(ip -o addr show scope global | awk '{sub("/.*", "", $4); print $4}')
    found=$(getent ahosts $host | awk '{print $1}' | sort -u) || true
    [[ -n $found ]] || fail "$host has no DNS record yet; nothing changed."
    for a in $found; do
        grep -qxF -- "$a" <<<"$ours" || fail "$host points at $a, which is not this server; nothing changed."
    done
fi
chmod 644 "$work/new"
runuser -u caddy -- env HOME=/var/lib/caddy caddy adapt --config "$work/new" --adapter caddyfile --validate >/dev/null 2>"$work/err" \
    || { cat "$work/err" >&2; fail 'Caddy rejected the new file; nothing changed.'; }

mapfile -t sites < <(sed -nE 's/^([a-z0-9.-]+\.[a-z]+) \{$/\1/p' $live | grep -vxF $host)
(( ${#sites[@]} > 0 )) || fail 'could not list the existing sites; nothing changed.'
answers() {
    local s
    for s in "${sites[@]}"; do
        printf '%s %s\n' "$s" "$(curl -s -o /dev/null --max-time 10 -w '%{http_code}' --resolve "$s:443:127.0.0.1" "https://$s/" || true)"
    done
}
before=$(answers)
if grep -q ' 000$' <<<"$before"; then echo "$before" >&2; fail 'an existing site is already not answering; fix that first. Nothing changed.'; fi
install -d -m 0700 $copies
copy=$copies/Caddyfile.$(date -u +%Y%m%dT%H%M%SZ).before-$op
cp -p -- $live "$copy"

put() {  # replace the live file in one step, keeping its owner and mode, then reload
    new=$(mktemp /etc/caddy/.inklists.XXXXXX)
    cat -- "$1" > "$new"
    chown --reference="$copy" "$new"
    chmod --reference="$copy" "$new"
    mv -- "$new" $live
    new=
    systemctl reload caddy
}
ok() {  # the certificate for a new site can take a minute
    local after code end=$((SECONDS + ${CADDY_SITE_WAIT:-90}))
    while :; do
        after=$(answers)
        code=$(curl -s -o /dev/null --max-time 10 -w '%{http_code}' --resolve "$host:443:127.0.0.1" "https://$host/" || true)
        if [[ $after == "$before" ]]; then
            if [[ $op == add && $code == 200 ]] || [[ $op == remove && $code == 000 ]]; then return 0; fi
        fi
        (( SECONDS < end )) || break
        sleep 2
    done
    printf 'before:\n%s\nafter:\n%s\n%s: %s\n' "$before" "$after" $host "$code" >&2
    return 1
}
if put "$work/new" && ok; then
    echo "Done ($op). The ${#sites[@]} existing sites answer exactly as before."
    echo "Copy of the previous Caddyfile: $copy"
    exit 0
fi
echo 'Putting the previous Caddyfile back.' >&2
put "$copy" || fail 'Caddy did not reload the old file. Check now: systemctl status caddy'
sleep 1
[[ $(answers) == "$before" ]] || fail 'the old file is back but a site still answers differently. Check now: systemctl status caddy'
fail 'the change did not work, so the previous Caddyfile is back. The existing sites answer as before.'
