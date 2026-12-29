#!/usr/bin/env bash
# Rehearses go-live, daily use, upgrades, failures and a restore on the throwaway machine.
set -uo pipefail
[[ $(cat /etc/wsl-rehearsal) == inklists-rehearsal ]] || { echo 'wrong machine'; exit 1; }
P=0; F=0
ok() { if [[ $2 == 1 ]]; then P=$((P+1)); echo "PASS  $1"; else F=$((F+1)); echo "FAIL  $1  ${3:-}"; fi; }
t() { local n=$1; shift; if "$@" >/tmp/o 2>&1; then ok "$n" 1; else ok "$n" 0 "$(tail -5 /tmp/o)"; fi; }
no() { local n=$1 want=$2; shift 2; if "$@" >/tmp/o 2>&1; then ok "$n" 0 'it was allowed'; elif grep -qF -- "$want" /tmp/o; then ok "$n" 1; else ok "$n" 0 "$(tail -5 /tmp/o)"; fi; }
field() { python3 -c "import json,sys; print(json.load(sys.stdin)$1)" 2>&1 | tail -1; }
same() { ok "$1" $([[ $2 == "$3" ]] && echo 1 || echo 0) "got '$2' wanted '$3'"; }
site=https://lists.home.test; cf=/etc/caddy/Caddyfile
h() { sha256sum "$1" | cut -d' ' -f1; }
post() { curl -sk --max-time 20 "$site/api/v1/$1" -H 'Content-Type: application/json' ${3:+-H "Authorization: Bearer $3"} -d "$2"; }
now() { date +%s%3N; }
item() { echo "{\"id\":\"op-$1-0000\",\"type\":\"item\",\"target\":\"item-$1-0000\",\"list\":\"list-0000\",\"create\":true,\"set\":{\"text\":\"$1\"},\"made_at\":$(now),\"base\":0}"; }
count() { post sync '{}' "$T" | field "['items'].__len__()"; }
# Every copy of the package gets its own new folder, so nothing has to be deleted.
w=$(mktemp -d /root/rehearsal.XXXXXX)
unpack() { mkdir "$w/$1"; tar -xzf "$pkg" --strip-components=1 -C "$w/$1"; }
seal() { printf '%s\n' "$2" > "$w/$1/COMMIT"; (cd "$w/$1" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > /tmp/sums && cp /tmp/sums SHA256SUMS); }
fake() { printf "$1%.0s" {1..40}; }
pkg=$1; answers=(lists.home.test Alex keeper)

for i in $(seq 20); do systemctl is-active -q caddy php8.3-fpm && break; sleep 1; done
# Trust the stand-in's own certificates, as the real server trusts Let's Encrypt's.
ca=/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt
for i in $(seq 20); do [[ -e $ca ]] && break; sleep 1; done
cp $ca /usr/local/share/ca-certificates/rehearsal.crt; update-ca-certificates >/dev/null 2>&1
first=$(h $cf); caddy_pid=$(systemctl show -p MainPID --value caddy)
t 'the stand-in server is up' systemctl is-active caddy php8.3-fpm
unpack real; go=$w/real/deploy/go-live.sh
no 'it asks for its answers' 'usage:' bash "$go"
no 'it refuses a bad address' 'must look like' bash "$go" https://lists.home.test Alex
no 'it refuses an unknown login' 'no login called' bash "$go" lists.home.test Alex nobody-here
unpack damaged; echo x >> "$w/damaged/src/Db.php"
no 'a damaged package is refused' 'does not match its checksums' bash "$w/damaged/deploy/go-live.sh" "${answers[@]}"
no 'without a DNS record the website step stops' 'no DNS record yet' bash "$go" "${answers[@]}"
same '…and Caddy is untouched' "$(h $cf)" "$first"
echo '203.0.113.9 lists.home.test' >> /etc/hosts
no 'a DNS record for another server stops it too' 'which is not this server' bash "$go" "${answers[@]}"
printf '127.0.0.1 localhost\n%s lists.home.test\n' "$(ip -o -4 addr show eth0 | awk '{sub("/.*","",$4);print $4}')" > /etc/hosts
out=$(bash "$go" "${answers[@]}" 2>&1); inv=${out##*#invite=}
ok 'go-live works in one command and prints an invite' $([[ $out == *'answer exactly as before'* && ${#inv} == 48 ]] && echo 1 || echo 0) "$out"
same 'Caddy was reloaded, not restarted' "$(systemctl show -p MainPID --value caddy)" "$caddy_pid"

hd=$(curl -sk -D- -o /tmp/page $site/); ok 'the page opens over HTTPS' $(grep -q '<title>InkLists' /tmp/page && echo 1 || echo 0) "$hd"
ok 'with the protective headers' $(grep -qi strict-transport <<<"$hd" && grep -qi content-security <<<"$hd" && echo 1 || echo 0) "$hd"
for p in src/Db.php ../src/Db.php static/app.js index.php/x .git/config; do same "$p is not served" "$(curl -sk --path-as-is -o /dev/null -w '%{http_code}' $site/$p)" 404; done
ck=$(curl -sk -D- -o /dev/null $site/api/v1/invite/accept -H 'Content-Type: application/json' -H "Origin: $site" -d "{\"invite\":\"$inv\",\"password\":\"rehearsal-pass\",\"device\":\"web\"}" | grep -i set-cookie)
ok 'the cookie is Secure, HttpOnly and tied to this site' $([[ $ck == *__Host-inklists=* && ${ck,,} == *secure* && ${ck,,} == *httponly* && ${ck,,} == *samesite=strict* ]] && echo 1 || echo 0) "$ck"
T=$(post login '{"name":"Alex","password":"rehearsal-pass","kind":"app","device":"app"}' | field "['token']")
post sync "{\"now\":$(now),\"ops\":[{\"id\":\"op-list-0000\",\"type\":\"list\",\"target\":\"list-0000\",\"create\":true,\"set\":{\"name\":\"L\"},\"made_at\":$(now),\"base\":0},$(item milk)]}" "$T" >/dev/null
same 'an item is saved' "$(count)" 1

# 40 phones saving at the same moment, on real parallel PHP processes.
for i in $(seq 40); do (post sync "{\"now\":$(now),\"ops\":[$(item n$i)]}" "$T" | grep -c '"applied"' > "$w/r$i") & done; wait
same '40 edits at the same moment are all saved' "$(count) $(cat "$w"/r[0-9]* | awk '{s+=$1}END{print s}')" '41 40'

db=/var/lib/inklists/data/lists.sqlite
no 'the keeper login cannot read the lists' 'Permission denied' runuser -u keeper -- cat $db
no 'nor the private copies' 'Permission denied' runuser -u keeper -- ls /var/lib/inklists/private
t 'but can collect the off-server copy' runuser -u keeper -- cat /var/lib/inklists/offsite/inklists-offsite.sqlite
no 'the app cannot change its own code' 'Permission denied' runuser -u inklists -- touch /srv/inklists/current/src/x
t 'the nightly job runs' systemctl start inklists-nightly
same '…and its copy holds the items' "$(field "['counts']['items']" < /var/lib/inklists/offsite/inklists-offsite.json)" 41
t 'the nightly timer is on' systemctl is-active inklists-nightly.timer
t 'the log rotation file is valid' logrotate -d /etc/logrotate.d/inklists
no 'different answers are refused' 'different answers' bash "$go" other.home.test Alex
c=$(h $cf); t 'running go-live again is safe, without answers' bash "$go"; same '…and changes nothing' "$(h $cf) $(count)" "$c 41"

one=$(readlink /srv/inklists/current)
unpack code; seal code "$(fake a)"
t 'a small upgrade' bash "$w/code/deploy/install.sh"; same '…is live with everything kept' "$(basename "$(readlink /srv/inklists/current)") $(count)" 'aaaaaaaaaaaa 41'
t 'rolling it back' bash /srv/inklists/current/deploy/rollback.sh; same '…returns to the first release' "$(readlink /srv/inklists/current) $(count)" "$one 41"
unpack broken; printf '<?php syntax error' > "$w/broken/public/index.php"; seal broken "$(fake b)"
no 'a release that does not answer is backed out' 'previous state is back' bash "$w/broken/deploy/install.sh"; same '…with the site still working' "$(readlink /srv/inklists/current) $(count)" "$one 41"
unpack badsql; echo 'CREATE TABLE nonsense (' > "$w/badsql/migrations/002_bad.sql"; seal badsql "$(fake c)"
no 'a release that cannot upgrade the database is refused' 'nothing was changed' bash "$w/badsql/deploy/install.sh"; same '…with the site still working' "$(count)" 41
unpack half; echo 'CREATE TABLE extra (x INTEGER) STRICT;' > "$w/half/migrations/002_extra.sql"; printf '<?php syntax error' > "$w/half/public/index.php"; seal half "$(fake e)"
no 'failing after the database was upgraded is backed out' 'previous state is back' bash "$w/half/deploy/install.sh"; same '…database and all' "$(count)" 41
unpack grow; echo 'CREATE TABLE extra (x INTEGER) STRICT;' > "$w/grow/migrations/002_extra.sql"; seal grow "$(fake d)"
t 'an upgrade that changes the database' bash "$w/grow/deploy/install.sh"; same '…keeps everything' "$(count)" 41
no 'rolling back past it is refused, so no edits are lost' 'nothing was changed' bash /srv/inklists/current/deploy/rollback.sh

# Family-size load: 8 open phones, each checking every 3 seconds, for 15 seconds.
python3 - "$site" "$T" > "$w/load" <<'PY'
import json, ssl, sys, threading, time, urllib.request
site, token = sys.argv[1:]; ctx = ssl._create_unverified_context(); took = []
def phone(i):
    time.sleep(i * .37)
    for _ in range(5):
        t = time.time()
        r = urllib.request.Request(site + '/api/v1/sync', b'{}', {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token})
        json.load(urllib.request.urlopen(r, context=ctx)); took.append(time.time() - t); time.sleep(3)
ts = [threading.Thread(target=phone, args=(i,)) for i in range(8)]; [t.start() for t in ts]; [t.join() for t in ts]
took.sort(); print(len(took), f'median {took[len(took)//2]*1000:.0f} ms, slowest {took[-1]*1000:.0f} ms')
PY
echo "load: $(cat "$w/load"); PHP memory $(ps -C php-fpm8.3 -o rss= | awk '{s+=$1}END{printf "%.0f MB", s/1024}')"; same 'every check was answered' "$(cut -d' ' -f1 "$w/load")" 40

# The database is lost: rebuild from the off-server copy.
systemctl start inklists-nightly
install -o inklists -g inklists -m 600 /var/lib/inklists/offsite/inklists-offsite.sqlite /var/lib/inklists/data/copy.sqlite
mkdir "$w/lost"; mv $db* "$w/lost/"
same 'with no database it says unavailable' "$(post sync '{}' "$T" | field "['error']")" unavailable
t 'restoring the copy' inklists-admin restore /var/lib/inklists/data/copy.sqlite
inv=$(inklists-admin invite Alex); inv=${inv##*=}
T=$(post invite/accept "{\"invite\":\"$inv\",\"password\":\"rehearsal-new\",\"kind\":\"app\",\"device\":\"app\"}" | field "['token']"); same 'a new invite opens the restored lists' "$(count)" 41
log=$(grep -v -E 'syntax error|does not exist' /var/lib/inklists/data/error.log); same 'PHP logged only the faults made on purpose' "$log" ''
echo "$T" > /root/token
echo "part 1: $P passed, $F failed"; [[ $F == 0 ]]
