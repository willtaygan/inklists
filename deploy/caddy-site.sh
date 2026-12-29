#!/usr/bin/env bash
# Adds, updates or removes ONLY the marked inklists block in the Caddyfile:  sudo bash caddy-site.sh add|update|remove|check
# Validates first, keeps a copy of the file it replaces, and puts that copy back if any existing site
# answers differently afterwards, or if it is interrupted. "check" only says whether this Caddyfile is one it can change.
set -euo pipefail
fail() { echo "caddy-site: $*" >&2; exit 1; }
(( EUID == 0 )) || fail 'run with sudo.'
op=${1:-}
[[ $op == add || $op == update || $op == remove || $op == check ]] || fail 'usage: caddy-site.sh add|update|remove|check'
cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"
live=/etc/caddy/Caddyfile
host=$(sed -n 's/^host=//p' /etc/inklists.conf 2>/dev/null) || true
if [[ $op == remove ]]; then    # the address to take out is the one in the file, whatever the answers say now
    there=$(sed -n '/^# >>> inklists/,/^# <<< inklists/s/^\([^[:space:]#]\{1,\}\) {$/\1/p' $live | head -1)
    host=${there:-$host}
fi
[[ -n $host ]] || fail 'no address in /etc/inklists.conf; run go-live.sh.'
by_hand() {
    echo "caddy-site: $1" >&2
    if [[ $op == remove ]]; then echo 'Delete the block between "# >>> inklists" and "# <<< inklists" yourself, and reload Caddy.' >&2
    else { echo 'Put this block there yourself (in place of the old one, if there is one), with both marker lines, reload Caddy, and run go-live.sh again:'; echo; sed "s/SITE_HOST/$host/" caddy-block.txt; } >&2; fi
    exit 1
}
[[ ! -L $live ]] || by_hand "$live is a link to a file kept somewhere else, so this script leaves it alone."
if grep -qE '\{(\$|env\.)' $live; then by_hand "$live uses values that only the Caddy service knows, so it cannot be checked from here."; fi
[[ $op != check ]] || exit 0
copies=/var/lib/inklists-caddy
exec 9>/run/lock/inklists-caddy.lock
flock -n 9 || fail 'already running.'
systemctl is-active -q caddy || fail 'Caddy is not running; stopping.'
# Both files are made here first, beside the live one: swapping and swapping back then need no disk space.
new=$(mktemp /etc/caddy/.inklists-new.XXXXXX); back=; err=; swapped=0
cleanup() {
    local code=$?
    set +e; trap '' HUP INT TERM PIPE
    if (( swapped )) && ! cmp -s -- $live "$back"; then
        if ! sha256sum --status -c <<<"$ours_sum  $live"; then
            rm -f -- "$new" "$back" "$err"
            echo "caddy-site: this did not finish, and someone else changed the Caddyfile meanwhile, so it was left as they made it. The one from before is $copy. Check your sites now." >&2; exit 1
        fi
        echo 'Putting the previous Caddyfile back.' >&2
        if mv -T -- "$back" $live && systemctl reload caddy; then
            sleep 1
            if [[ $(answers) == "$before" ]]; then echo 'caddy-site: the change did not work, so the previous Caddyfile is back. The existing sites answer as before.' >&2
            else echo 'caddy-site: the old file is back but a site still answers differently. Check now: systemctl status caddy' >&2; fi
        else echo "caddy-site: Caddy did not reload the old file ($copy). Check now: systemctl status caddy" >&2; fi
        code=1
    fi
    rm -f -- "$new" ${back:+"$back"} ${err:+"$err"}
    exit $code
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
err=$(mktemp)
back=$(mktemp /etc/caddy/.inklists-back.XXXXXX)
cp -p -- $live "$back"
cmp -s -- $live "$back" || fail 'the Caddyfile changed while it was being copied; nothing changed. Try again.'

python3 -I - "$op" "$back" caddy-block.txt "$new" "$host" <<'PY'
import sys
op, live, block_file, out, host = sys.argv[1:]
def read(p):
    with open(p, encoding='utf-8', newline='') as f:
        return f.read()
text, block = read(live), read(block_file).replace('SITE_HOST', host)
first, last = '# >>> inklists', '# <<< inklists'
if op == 'add':
    if first in text:
        sys.exit('caddy-site: the block is already there; nothing to do.')
    if f'\n{host} {{' in '\n' + text:
        sys.exit(f'caddy-site: the Caddyfile already has a site for {host}, without the InkLists marker lines; nothing changed.\n'
                 f'If that is the InkLists block, put "{first}" on a line above it and "{last}" on a line below it.')
    result = text + ('' if text.endswith('\n') else '\n') + '\n' + block
else:
    if text.count(first) != 1 or text.count(last) != 1:
        sys.exit('caddy-site: the marked block is not there exactly once; nothing changed.')
    i, j = text.index(first), text.index(last) + len(last) + 1
    if op == 'update' and text[i:j] == block:
        sys.exit('caddy-site: the block is up to date; nothing to do.')
    above = text[:i]   # with the empty line that "add" put there; a block pasted by hand may have none
    result = (above[:-1] if above == '\n' or above.endswith('\n\n') else above) + text[j:]
    if op == 'update':
        result = above + block + text[j:]
with open(out, 'w', encoding='utf-8', newline='') as f:
    f.write(result)
PY

if [[ $op == add ]]; then
    [[ -S /run/php/inklists.sock ]] || fail 'the server is not running yet; run install.sh first.'
    ours=$(ip -o addr show scope global | awk '{sub("/.*", "", $4); print $4}')
    found=$(getent ahosts $host | awk '{print $1}' | sort -u) || true
    [[ -n $found ]] || fail "$host has no DNS record yet; nothing changed."
    for a in $found; do
        grep -qxF -- "$a" <<<"$ours" || echo "Note: $host points at $a, which is not an address of this machine. That is normal behind a router or at some cloud hosts; if it is a mistake, the next step fails and is undone."
    done
fi
chown --reference=$live "$new"
chmod --reference=$live "$new"
adapt() { runuser -u caddy -- env HOME=/var/lib/caddy caddy adapt --config "$1" --adapter caddyfile "${@:2}" 2>"$err"; }
adapt "$new" --validate >/dev/null || { cat "$err" >&2; fail "$(caddy version | cut -d' ' -f1) rejected the new file, for the reason above; nothing changed. Two known causes: an older Caddy that needs an upgrade, or imported files with values that only the Caddy service knows; those cannot be checked from here."; }

# The reload would also bring in edits that someone made to the file but did not load yet. Those are theirs to load.
was=$(adapt "$back") || { cat "$err" >&2; fail 'Caddy cannot read the present file; nothing changed.'; }
was=${was//"$back"/$live}    # a file server hides the Caddyfile by its path, and Caddy read it at its own
admin=$(python3 -I -c 'import json, sys; a = (json.load(sys.stdin) or {}).get("admin", {}); print("off" if a.get("disabled") else a.get("listen", "localhost:2019"))' <<<"$was")
[[ $admin != off ]] || by_hand 'this Caddyfile has "admin off", so Caddy cannot load a changed file while it runs; nothing changed. Restart Caddy instead of reloading it.'
if ! running=$(curl -sf --max-time 10 "http://$admin/config/"); then echo 'Note: could not ask Caddy whether it already runs the present Caddyfile.'
elif ! python3 -I -c 'import json, sys; a, b = map(json.loads, sys.stdin.read().split("\0")); sys.exit(a != b)' < <(printf '%s\0%s' "$was" "$running"); then
    by_hand 'Caddy is not running what is in the Caddyfile, so a reload would change more than InkLists; nothing changed. If someone edited the file, load those edits, check your sites and try again. If imported files use values only the Caddy service knows, or sites were set up another way:'
fi

# Every site Caddy serves now, as "scheme name", or "- name" for what cannot be asked from here.
listed=$(python3 -I -c '
import json, sys
seen = {}
for server in ((json.load(sys.stdin) or {}).get("apps", {}).get("http", {}).get("servers", {}) or {}).values():
    schemes = [{":443": "https", ":80": "http"}.get(a) for a in server.get("listen", [])]
    for route in server.get("routes", []):
        for host in [h for m in route.get("match", [{}]) for h in m.get("host", ["(any name)"])]:
            plain = host.replace("-", "").replace(".", "").isalnum() and host.isascii()
            for scheme, address in zip(schemes, server.get("listen", [])):
                seen[f"{scheme} {host}" if scheme and plain else f"- {host} on {address}"] = 1
print("\n".join(seen))' <<<"$was" 2>"$err") || { cat "$err" >&2; fail 'could not list the existing sites; nothing changed.'; }
sites=(); skipped=()
# Any certificate will do here (it may be a private one), but it is part of the answer. Our own address needs a trusted one.
answer() { curl -s ${3:--k} -o /dev/null --max-time 10 -w '%{http_code} %{ssl_verify_result}' --resolve "$2:443:127.0.0.1" --resolve "$2:80:127.0.0.1" "$1://$2/" || true; }
while read -r scheme name; do
    [[ -n $scheme && $name != "$host" ]] || continue
    if [[ $scheme == - ]]; then skipped+=("$name")
    elif [[ $(answer "$scheme" "$name") == 000* ]]; then skipped+=("$name (it did not answer before either)")
    else sites+=("$scheme $name"); fi
done <<<"$listed"
answers() { local s; for s in "${sites[@]}"; do printf '%s %s\n' "$s" "$(answer ${s% *} ${s#* })"; done; }
before=$(answers)
install -d -m 0700 $copies
copy=$copies/Caddyfile.$(date -u +%Y%m%dT%H%M%SZ).before-$op
cp -p -- "$back" "$copy"
ours_sum=$(sha256sum < "$new"); ours_sum=${ours_sum%% *}

ok() {  # the certificate for a new site can take a minute
    local after code page='' end=$((SECONDS + ${CADDY_SITE_WAIT:-90}))
    while :; do
        after=$(answers)
        code=$(answer https "$host" --no-insecure)
        [[ $op == remove ]] || page=$(curl -s --max-time 10 --resolve "$host:443:127.0.0.1" "https://$host/") || true
        [[ $after != "$before" ]] || [[ $op != remove && $page != *'<title>InkLists'* ]] || return 0
        (( SECONDS < end )) || break
        sleep 2
    done
    printf 'before:\n%s\nafter:\n%s\n%s: %s\n' "$before" "$after" "$host" "$code" >&2
    [[ $op == remove || $code != 200* ]] || echo "caddy-site: another site already answers at $host, not InkLists. Take that address out of the Caddyfile first, or use another one." >&2
    return 1
}
cmp -s -- $live "$back" || fail 'someone else changed the Caddyfile meanwhile; nothing changed. Try again.'
swapped=1
mv -T -- "$new" $live
systemctl reload caddy
ok
swapped=0
echo "Done ($op). The ${#sites[@]} existing sites that could be checked answer exactly as before."
(( ${#skipped[@]} == 0 )) || printf 'Not checked, please look yourself: %s\n' "${skipped[@]}"
echo "Copy of the previous Caddyfile: $copy"
