#!/usr/bin/env bash
# Rehearses go-live, daily use, upgrades, failures and a restore on the throwaway machine.
set -uo pipefail
[[ $(cat /etc/wsl-rehearsal) == inklists-rehearsal ]] || { echo 'wrong machine'; exit 1; }
P=0; F=0
ok() { if [[ $2 == 1 ]]; then P=$((P+1)); echo "PASS  $1"; else F=$((F+1)); echo "FAIL  $1  ${3:-}"; fi; }
t() { local n=$1; shift; if "$@" >/tmp/o 2>&1; then ok "$n" 1; else ok "$n" 0 "$(tail -5 /tmp/o)"; fi; }
no() { local n=$1 want=$2; shift 2; if "$@" >/tmp/o 2>&1; then ok "$n" 0 'it was allowed'; elif grep -qF -- "$want" /tmp/o; then ok "$n" 1; else ok "$n" 0 "$(tail -5 /tmp/o)"; fi; }
# When a reply is not what was expected, say what it was and what Caddy thought of it.
field() { python3 -c "import json,subprocess,sys
raw = sys.stdin.read()
try: print(json.loads(raw)$1)
except Exception as e: print(repr(e), repr(raw[:200]), subprocess.run('tail -1 /tmp/curl; journalctl -u caddy -o cat --no-pager --since -30s | grep error | tail -1', shell=True, capture_output=True, text=True).stdout)"; }
same() { ok "$1" $([[ $2 == "$3" ]] && echo 1 || echo 0) "got '$2' wanted '$3'"; }
site=https://lists.home.test; cf=/etc/caddy/Caddyfile
h() { sha256sum "$1" | cut -d' ' -f1; }
post() { curl -sk --max-time 20 -w '%{stderr}%{http_code} after %{time_total} s %{errormsg}\n' "$site/api/v1/$1" -H 'Content-Type: application/json' ${3:+-H "Authorization: Bearer $3"} -d "$2" 2>/tmp/curl; }
now() { date +%s%3N; }
item() { echo "{\"id\":\"op-$1-0000\",\"type\":\"item\",\"target\":\"item-$1-0000\",\"list\":\"list-0000\",\"create\":true,\"set\":{\"text\":\"$1\"},\"made_at\":$(now),\"base\":0}"; }
count() { post sync '{}' "$T" | field "['items'].__len__()"; }
# Every copy of the package gets its own new folder, so nothing has to be deleted.
w=$(mktemp -d /root/rehearsal.XXXXXX)
unpack() { mkdir "$w/$1"; tar -xzf "$pkg" --strip-components=1 -C "$w/$1"; }
seal() { printf '%s\n' "$2" > "$w/$1/COMMIT"; (cd "$w/$1" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > /tmp/sums && cp /tmp/sums SHA256SUMS); }
fake() { printf "$1%.0s" {1..40}; }
pkg=$1; ten=$2; answers=(lists.home.test Alex keeper)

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
phpdismod -v 8.3 -s cli mbstring; no 'a missing part of PHP is named' "PHP's mbstring is missing" bash "$go" "${answers[@]}"; phpenmod -v 8.3 -s cli mbstring
# A first install that cannot finish leaves nothing that looks like lists, and an empty file from one that was cut off is no obstacle.
unpack never; echo 'CREATE TABLE nonsense (' > "$w/never/migrations/005_bad.sql"; seal never "$(fake 9)"
no 'a first install that fails is backed out' 'previous state is back' bash "$w/never/deploy/go-live.sh" "${answers[@]}"; same '…with no lists left half made' "$(ls -A /var/lib/inklists/data)" ''
: > /var/lib/inklists/data/lists.sqlite; read_php=$(stat -c %y /run/php/php8.3-fpm.pid)
no 'without a DNS record the website step stops' 'no DNS record yet' bash "$go" "${answers[@]}"
same '…and Caddy is untouched' "$(h $cf)" "$first"
ok '…and PHP has read the new file' $([[ $(stat -c %y /run/php/php8.3-fpm.pid) != "$read_php" ]] && echo 1 || echo 0); read_php=$(stat -c %y /run/php/php8.3-fpm.pid)
echo '203.0.113.9 lists.home.test' >> /etc/hosts
cp -p $cf "$w/cf"; mv $cf /etc/caddy/elsewhere; ln -s elsewhere $cf
no 'a linked Caddyfile is left alone, and the block is shown' 'lists.home.test {' bash "$go" "${answers[@]}"; ok '…and stays a link' $([[ -L $cf ]] && echo 1 || echo 0)
rm $cf; mv /etc/caddy/elsewhere $cf; printf '{$NAME} {\n}\n' >> $cf
no 'so is one that uses values from the environment' 'only the Caddy service knows' bash "$go" "${answers[@]}"
cp -p "$w/cf" $cf; printf 'https://lists.home.test {\n\trespond "an old site"\n}\n' >> $cf; systemctl reload caddy; sleep 2; old_site=$(h $cf)
no 'an address where another site answers is not called done' 'another site already answers' env CADDY_SITE_WAIT=5 bash "$go" "${answers[@]}"; same '…and that site stays' "$(h $cf) $(curl -sk https://lists.home.test/ --resolve lists.home.test:443:127.0.0.1)" "$old_site an old site"
cp -p "$w/cf" $cf; sed -i '1,/^{/s/^{/{\n\tadmin off/' $cf; no 'a Caddy that cannot reload is left alone' 'admin off' bash "$go" "${answers[@]}"
cp -p "$w/cf" $cf; truncate -s -1 $cf; systemctl reload caddy; sleep 1    # and with no newline at the end
out=$(bash "$go" "${answers[@]}" 2>&1); inv=${out##*#invite=}
printf '127.0.0.1 localhost\n%s lists.home.test\n' "$(ip -o -4 addr show eth0 | awk '{sub("/.*","",$4);print $4}')" > /etc/hosts
ok 'an address behind a router gets a note, not a refusal' $([[ $out == *'Note: '*'normal behind a router'*'Done (add)'* ]] && echo 1 || echo 0) "$out"
ok 'sites written in every usual way are checked' $([[ $out == *'The 6 existing sites'* ]] && echo 1 || echo 0) "$out"
ok 'and one it cannot check is named' $([[ $out == *'odd.home.test on :8443'* ]] && echo 1 || echo 0) "$out"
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

# Phones on a bad signal, stuck halfway through sending, must not keep everyone else out.
same 'slow senders do not stop the app' "$(python3 - <<'PY'
import socket, ssl, subprocess, time
held = []
for _ in range(6):
    s = ssl._create_unverified_context().wrap_socket(socket.create_connection(('lists.home.test', 443)), server_hostname='lists.home.test')
    s.sendall(b'POST /api/v1/login HTTP/1.1\r\nHost: lists.home.test\r\nContent-Type: application/json\r\nContent-Length: 120000\r\n\r\n{' + b' ' * 60000); held.append(s)
time.sleep(1)
print(subprocess.run(['curl', '-sk', '-o', '/dev/null', '--max-time', '8', '-w', '%{http_code}', 'https://lists.home.test/'], capture_output=True, text=True).stdout)
PY
)" 200

# More than Caddy holds back at once still arrives whole.
python3 - "$(now)" > /tmp/big <<'PY'
import json, sys
print(json.dumps({'now': int(sys.argv[1]), 'ops': [], 'filler': 'x' * 900000}))
PY
same 'a big request arrives whole' "$(curl -sk --max-time 20 "$site/api/v1/sync" -H 'Content-Type: application/json' -H "Authorization: Bearer $T" --data-binary @/tmp/big | field "['ok']")" True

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
same '…and the collecting login never sees one with passwords in it' "$(stat -c %a /var/lib/inklists/offsite/inklists-offsite.sqlite) $(ls /var/lib/inklists/offsite | wc -l) $(stat -c %a /var/lib/inklists/private/inklists-*.sqlite)" '640 2 600'
t 'the nightly timer is on' systemctl is-active inklists-nightly.timer
t 'the log rotation file is valid' logrotate -d /etc/logrotate.d/inklists
no 'different answers are refused' 'different answers' bash "$go" lists.home.test Alex
c=$(h $cf); no 'another address is refused, with the way to move' 'caddy-site.sh remove' bash "$go" other.home.test Alex; same '…and nothing changed' "$(h $cf) $(grep -c lists.home.test /etc/inklists.conf)" "$c 1"
more=$(sed -n 's/lists\.home/other.home/p' /etc/hosts); echo "$more" >> /etc/hosts
code_at() { curl -s -o /dev/null -w '%{http_code}' "https://$1/"; }
t 'moving: the old address is taken out' bash "$w/real/deploy/caddy-site.sh" remove; rm -f /etc/inklists.conf
t '…and it goes live at the new one' bash "$go" other.home.test Alex keeper; same '…only there' "$(code_at other.home.test) $(grep -c '^lists.home.test {' $cf)" '200 0'
rm -f /etc/inklists.conf; no 'with the answers deleted too early it still says how' 'set up at other.home.test' bash "$go" "${answers[@]}"
t '…and the old address can still be taken out' bash "$w/real/deploy/caddy-site.sh" remove
t 'moving back' bash "$go" "${answers[@]}"; same '…leaves the file as it was, and the lists' "$(h $cf) $(count)" "$c 41"
t 'running go-live again is safe, without answers' bash "$go"; same '…and changes nothing' "$(h $cf) $(count)" "$c 41"
same '…and leaves PHP, and so the other sites, running' "$(stat -c %y /run/php/php8.3-fpm.pid)" "$read_php"

# Email for a forgotten password, through a stand-in mail server that is slow to say hello, over a real encrypted connection.
openssl req -x509 -newkey rsa:2048 -nodes -days 9 -subj /CN=mail.home.test -addext subjectAltName=DNS:mail.home.test -keyout "$w/mail.key" -out "$w/mail.pem" 2>/dev/null
echo '127.0.0.1 mail.home.test' >> /etc/hosts; : > "$w/letters"
python3 -I - "$w" <<'PY' &
import base64, socket, ssl, sys, threading, time
w = sys.argv[1]; tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); tls.load_cert_chain(w + '/mail.pem', w + '/mail.key')
s = socket.create_server(('127.0.0.1', 465))
def talk(c):
    try:
        c = tls.wrap_socket(c, server_side=True); f = c.makefile('rwb'); time.sleep(2)
        def say(x): f.write(x.encode() + b'\r\n'); f.flush()
        say('220 hello'); body = None
        for line in f:
            line = line.decode().rstrip('\r\n')
            if body is not None:
                if line != '.': body.append(line); continue
                with open(w + '/letters', 'ab') as o: o.write(base64.b64decode(''.join(body[body.index('') + 1:])))
                body = None; say('250 kept')
            elif line.startswith('AUTH'): say('235 in' if base64.b64decode(line.split()[2]) == b'\0lists@home.test\0mailbox-secret' else '535 no')
            elif line == 'DATA': body = []; say('354 go on')
            elif line == 'QUIT': break
            else: say('250 ok')
        c.close()
    except Exception as e: print('mail stand-in:', e, file=sys.stderr)
while True: threading.Thread(target=talk, args=(s.accept()[0],), daemon=True).start()
PY
mailer=$!; sleep 1
box() { inklists-admin mail-setup mail.home.test lists@home.test; }
no 'a mail server with an unknown certificate is refused' 'over a safe connection' box < <(echo mailbox-secret)
cp "$w/mail.pem" /usr/local/share/ca-certificates/mail.crt; update-ca-certificates >/dev/null 2>&1; systemctl restart php8.3-fpm; read_php=$(stat -c %y /run/php/php8.3-fpm.pid)
no 'a wrong mailbox password is refused' 'said no at sign-in' box < <(echo wrong-secret); same '…and not saved' "$(ls /var/lib/inklists/data | grep -c mail)" 0
asked=$(python3 -I - <<'PY'
import os, pty, sys, time
pid, fd = pty.fork()
if pid == 0: os.execvp('inklists-admin', ['inklists-admin', 'mail-setup', 'mail.home.test', 'lists@home.test'])
seen = b''
while b'type): ' not in seen: seen += os.read(fd, 999)
time.sleep(.5); os.write(fd, b'mailbox-secret\n')
try:
    while more := os.read(fd, 999): seen += more
except OSError: pass
os.waitpid(pid, 0); print(seen.decode())
PY
)
ok 'the mailbox password is asked for, and not shown' $([[ $asked == *'The mailbox works'* && $asked != *mailbox-secret* ]] && echo 1 || echo 0) "$asked"
same '…and only InkLists can read it' "$(stat -c '%a %U' /var/lib/inklists/data/mail.json)" '600 inklists'
Binv=$(post people/add '{"name":"Bea"}' "$T" | field "['person']['invite']"); B=$(post invite/accept "{\"invite\":\"$Binv\",\"password\":\"bea-password\",\"kind\":\"app\",\"device\":\"app\"}" | field "['token']")
same 'a link is sent to a new address' "$(post email/change '{"email":"bea@home.test","password":"bea-password"}' "$B" | field "['ok']")" True
code=$(grep -oE '#confirm=[0-9a-f]{48}' "$w/letters"); same '…and puts it in use' "$(post email/confirm "{\"token\":\"${code##*=}\"}" | field "['email']")" bea@home.test
ask() { curl -sk -o /tmp/ask -w '%{http_code} %{time_total}' "$site/api/v1/password/forgot" -H 'Content-Type: application/json' -d "{\"name\":\"$1\"}"; echo " $(cat /tmp/ask)"; }
a=$(ask Bea); b=$(ask Nobody); echo "forgot: someone '$a', nobody '$b'"
same 'the answer is the same for nobody' "${a%% *} ${a#* * }" "${b%% *} ${b#* * }"
ok '…and as quick, though the mail server is slow' "$(python3 -c "import sys; print(int(all(float(x.split()[1]) < 1 for x in sys.argv[1:])))" "$a" "$b")" "$a, $b"
for i in $(seq 20); do grep -q '#invite=' "$w/letters" && break; sleep .5; done
link=$(grep -oE 'https://[^ ]*#invite=[0-9a-f]{48}' "$w/letters"); same 'the link comes by email, for this site' "${link%#*}" "$site/"
post invite/accept "{\"invite\":\"${link##*=}\",\"password\":\"bea-new-pass\",\"kind\":\"app\",\"device\":\"app\"}" > /tmp/r; B2=$(field "['token']" < /tmp/r)
same '…and sets a new password, once, and signs out the rest' "$(post sync '{}' "$B2" | field "['ok']") $(post sync '{}' "$B" | field "['error']") $(post invite/check "{\"invite\":\"${link##*=}\"}" | field "['error']")" 'True signed_out invite_expired'
same 'no log holds an address, a link, a code or a password' "$( (cat /var/lib/inklists/data/error.log /var/log/caddy/* /var/log/php8.3-fpm.log; journalctl -o cat --no-pager) 2>/dev/null | grep -cE "bea@home|${link##*=}|mailbox-secret|bea-new-pass")" 0
systemctl start inklists-nightly; grep -q bea@home.test $db* && there=1 || there=0
same 'the off-server copy has no address, and no copy has the mailbox' "$there $(cat /var/lib/inklists/offsite/* | grep -c bea@home) $(cat /var/lib/inklists/offsite/* /var/lib/inklists/private/* | grep -c mailbox-secret)" '1 0 0'
kill $mailer

post lists/share "{\"id\":\"list-0000\",\"others_add\":true}" "$T" >/dev/null
# Back to the real 0.10, some use there, and up again with the real upgrade.
mkdir "$w/ten"; tar -xzf "$ten" --strip-components=1 -C "$w/ten"; r=/srv/inklists/releases/$(head -c 12 "$w/ten/COMMIT"); new=$(readlink /srv/inklists/current)
install -d "$r"; cp -r "$w/ten/"{bin,deploy,migrations,public,src,COMMIT} "$r/"; chmod -R u=rwX,go=rX "$r"; echo "$r" > /srv/inklists/previous
no 'the plain way back is refused' 'nothing was changed' bash $new/deploy/rollback.sh
t 'going back to 0.10' bash $new/deploy/back-to-0.10.sh; same '…keeps the lists and who is signed in' "$(readlink /srv/inklists/current) $(count) $(post sync '{}' "$B2" | field "['ok']")" "$r 41 True"
same '…and leaves no address' "$(sqlite3 $db 'PRAGMA user_version; PRAGMA integrity_check; SELECT (SELECT count(*) FROM pragma_table_info("people") WHERE name = "email") + (SELECT count(*) FROM pragma_table_info("lists") WHERE name = "others_add")' | paste -sd' ')" '2 ok 0'
post sync "{\"now\":$(now),\"ops\":[$(item ten)]}" "$T" >/dev/null
t 'the upgrade from 0.10' bash "$go"; same '…keeps everything, also what was added there' "$(readlink /srv/inklists/current) $(count) $(post email '{}' "$B2" | field "['email']")" "$new 42 None"
runuser -u inklists -- sqlite3 $db "DELETE FROM items WHERE id = 'item-ten-0000'"   # 41 again, as the rest expects
t 'the mailbox can be forgotten' inklists-admin mail-off; same '…and then a link cannot be asked for' "$(ls /var/lib/inklists/data | grep -c mail) $(post password/forgot '{"name":"Bea"}' | field "['error']")" '0 no_email'
rm -f /srv/inklists/previous

one=$(readlink /srv/inklists/current)
unpack code; seal code "$(fake a)"
t 'a small upgrade' bash "$w/code/deploy/install.sh"; same '…is live with everything kept' "$(basename "$(readlink /srv/inklists/current)") $(count)" 'aaaaaaaaaaaa 41'
t 'rolling it back' bash /srv/inklists/current/deploy/rollback.sh; same '…returns to the first release' "$(readlink /srv/inklists/current) $(count)" "$one 41"
no 'rolling back twice does not go forward' 'no earlier release' bash /srv/inklists/current/deploy/rollback.sh; same '…and changes nothing' "$(readlink /srv/inklists/current) $(count)" "$one 41"
printf '[neighbour]\nlisten = /run/php/neighbour.sock\n' > /etc/php/8.3/fpm/pool.d/neighbour.conf
no 'a broken PHP file of another site is named' 'pool neighbour' bash "$w/code/deploy/install.sh"; same '…and the upgrade is undone' "$(grep -c 'previous state is back' /tmp/o) $(readlink /srv/inklists/current) $(count)" "1 $one 41"
rm /etc/php/8.3/fpm/pool.d/neighbour.conf
unpack broken; printf '<?php syntax error' > "$w/broken/public/index.php"; seal broken "$(fake b)"
no 'a release that does not answer is backed out' 'previous state is back' bash "$w/broken/deploy/install.sh"; same '…with the site still working' "$(readlink /srv/inklists/current) $(count)" "$one 41"
unpack badsql; echo 'CREATE TABLE nonsense (' > "$w/badsql/migrations/005_bad.sql"; seal badsql "$(fake c)"
no 'a release that cannot upgrade the database is refused' 'nothing was changed' bash "$w/badsql/deploy/install.sh"; same '…with the site still working' "$(count)" 41
unpack half; echo 'CREATE TABLE extra (x INTEGER) STRICT;' > "$w/half/migrations/005_extra.sql"; printf '<?php syntax error' > "$w/half/public/index.php"; seal half "$(fake e)"
no 'failing after the database was upgraded is backed out' 'previous state is back' bash "$w/half/deploy/install.sh"; same '…database and all' "$(count)" 41
unpack grow; echo 'CREATE TABLE extra (x INTEGER) STRICT;' > "$w/grow/migrations/005_extra.sql"; seal grow "$(fake d)"
t 'an upgrade that changes the database' bash "$w/grow/deploy/install.sh"; same '…keeps everything' "$(count)" 41
no 'rolling back past it is refused, so no edits are lost' 'nothing was changed' bash /srv/inklists/current/deploy/rollback.sh

# The worst moments. Phones keep saving all the while; an edit answered "applied" must still be there afterwards.
upg() { unpack "$1"; printf '%s\n' "$2" > "$w/$1/migrations/006_$1.sql"; seal "$1" "$(fake "$3")"; }
cp_mig() { cp "$w/grow/migrations/005_extra.sql" "$w/$1/migrations/"; seal "$1" "$(cat "$w/$1/COMMIT")"; }
start=$(count)
writer() { local i=0 o; while [[ ! -e $w/stop ]]; do i=$((i+1)); o=$(item "w$1-$i"); if post sync "{\"now\":$(now),\"ops\":[$o]}" "$T" | grep -q '"applied"'; then echo "item-w$1-$i-0000" >> "$w/told"; else echo "$o" >> "$w/unanswered"; fi; done; }
for i in 1 2 3; do writer $i & done
upg late 'CREATE TABLE late (x INTEGER) STRICT;' f; cp_mig late; sed -i 's/<title>InkLists/<title>Other/' "$w/late/public/static/app.html"; seal late "$(fake f)"
no 'a release that works but fails its last check, while phones save' 'previous state is back' bash "$w/late/deploy/install.sh"
upg live 'CREATE TABLE live (x INTEGER CHECK (x = 0)) STRICT; INSERT INTO live SELECT count(*) FROM devices;' 1; cp_mig live
no 'a database upgrade that fails only on the real lists' 'previous state is back' bash "$w/live/deploy/install.sh"
upg slow "CREATE TABLE slow (x INTEGER) STRICT; INSERT INTO slow WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < 4000000) SELECT count(*) FROM n;" 2; cp_mig slow
D=/var/lib/inklists/data
cut_off() { bash "$w/slow/deploy/install.sh" >/tmp/o 2>&1 & local p=$!; until [[ -e $D/stopped.sqlite ]] || ! kill -0 $p 2>/dev/null; do sleep .01; done; sleep "$2"; kill -"$1" $p; wait $p; true; }
mid=$(count); ok '…neither loses the lists' $(( mid >= start )) "$mid"
cut_off HUP 0; ok 'a dropped connection during the upgrade is undone' $([[ ! -e $D/stopped.sqlite && -e $D/lists.sqlite ]] && echo 1 || echo 0) "$(tail -3 /tmp/o)"
cut_off TERM .4; ok 'so is being stopped later on' $([[ ! -e $D/stopped.sqlite && -e $D/lists.sqlite ]] && echo 1 || echo 0) "$(tail -3 /tmp/o)"
cut_off KILL 0; sleep 2; ok 'after a power cut the lists are set aside' $([[ -e $D/stopped.sqlite ]] && echo 1 || echo 0) "$(ls $D)"
ok '…with a folder in their place' $([[ -d $D/lists.sqlite ]] && echo 1 || echo 0) "$(ls -l $D)"
no '…so an older installer cannot start empty lists there' 'unable to open' env INKLISTS_CODE="$one" inklists-admin migrate
# A power cut can also leave the release just copied with empty files, which all "work" without doing anything.
find /srv/inklists/releases/222222222222 -type f -exec truncate -s 0 {} +
t '…and installing again finds them and finishes' bash "$w/slow/deploy/install.sh"
same '…with the whole release' "$(diff -rq "$w/slow/src" /srv/inklists/current/src && basename "$(readlink /srv/inklists/current)")" 222222222222
# An older installer that was cut off can leave a release in use that opens the upgraded lists before the last check: what phones save then stays.
unpack nxt; cp "$w/slow/migrations/"00[56]* "$w/nxt/migrations/"; echo 'CREATE TABLE nxt (x INTEGER) STRICT;' > "$w/nxt/migrations/007_nxt.sql"; seal nxt "$(fake 3)"
cp -r "$w/nxt" "$w/bad"; sed -i 's/<title>InkLists/<title>Other/' "$w/bad/public/static/app.html"; seal bad "$(fake 4)"
install -d /srv/inklists/releases/333333333333; cp -r "$w/nxt/"{bin,deploy,migrations,public,src,COMMIT} /srv/inklists/releases/333333333333/; chmod -R u=rwX,go=rX /srv/inklists/releases/333333333333
ln -sfnT /srv/inklists/releases/333333333333 /srv/inklists/current
no 'an undo keeps lists that phones were already using' 'also keeping the other copy' bash "$w/bad/deploy/install.sh"
touch "$w/stop"; wait
ids() { post sync '{}' "$T" | python3 -c "import json,sys; print(*(i['id'] for i in json.load(sys.stdin)['items']), sep='\n')" | grep '^item-w' | sort; }
ids > "$w/there"; sort -o "$w/told" "$w/told"; told=$(wc -l < "$w/told"); gone=$(comm -23 "$w/told" "$w/there")
ok 'every edit a phone was told was saved is there' $([[ $told -gt 20 && -z $gone ]] && echo 1 || echo 0) "told $told, missing: $gone"
# More may be there: an edit can be saved just before its answer is lost. The phone sends that one again, with the same id.
comm -13 "$w/told" "$w/there" > "$w/more"; grep -o 'item-w[^"]*' "$w/unanswered" | sort > "$w/unsure"; odd=$(comm -23 "$w/more" "$w/unsure")
echo "told $told, unanswered $(wc -l < "$w/unsure"), of those saved anyway $(wc -l < "$w/more")"
ok 'anything more is an edit whose answer was lost' $([[ -z $odd ]] && echo 1 || echo 0) "$odd"
while read -r o; do post sync "{\"now\":$(now),\"ops\":[$o]}" "$T" | grep -c '"applied"'; done < "$w/unanswered" > "$w/again"
same 'sending those again saves each edit exactly once' "$(ids | wc -l) $(count) $(grep -c 1 "$w/again")" "$((told + $(wc -l < "$w/unsure"))) $((start + told + $(wc -l < "$w/unsure"))) $(wc -l < "$w/unsure")"
ok '…and plenty were saved meanwhile' $(( $(count) > start + 20 )) "$(count)"
same 'nobody was signed out' "$(post sync '{}' "$T" | field "['ok']")" True
c=$(h $cf); bash /srv/inklists/current/deploy/caddy-site.sh remove >/tmp/o 2>&1 & p=$!; while [[ $(h $cf) == "$c" ]] && kill -0 $p 2>/dev/null; do :; done; kill -HUP $p; wait $p
same 'a dropped connection during the website step is undone' "$? $(h $cf) $(curl -s -o /dev/null -w '%{http_code}' $site/)" "1 $c 200"
# A full disk: first no room for the new file, then none for the copy to put back.
cp -a /etc/caddy "$w/caddy"; mount -t tmpfs -o size=64k,mode=755 none /etc/caddy; cp -a "$w/caddy/." /etc/caddy/
for room in 0 1; do
    head -c 1M /dev/zero > /etc/caddy/fill 2>/dev/null; truncate -s -$((room*4096)) /etc/caddy/fill
    no "a full disk stops the website step ($room)" 'No space left' bash /srv/inklists/current/deploy/caddy-site.sh remove; same '…with the Caddy file untouched' "$(h $cf) $(ls -A /etc/caddy | wc -l)" "$c $(($(ls -A "$w/caddy" | wc -l) + 1))"
done
umount /etc/caddy; same '…and the real one still in place' "$(h $cf)" "$c"
# The Caddyfile is other people's too.
f=/srv/inklists/current/deploy/caddy-site.sh; cp -p $cf "$w/cf2"
bash $f remove >/tmp/o 2>&1 & p=$!; until [[ -s $(compgen -G '/etc/caddy/.inklists-new.*') ]] || ! kill -0 $p 2>/dev/null; do :; done; echo '# added by someone else' >> $cf; wait $p
same 'an edit that someone makes meanwhile is kept' "$? $(tail -1 $cf) $(grep -c '>>> inklists' $cf)" '1 # added by someone else 1'
cp -p "$w/cf2" $cf; systemctl reload caddy; c=$(h $cf)
bash $f remove >/tmp/o 2>&1 & p=$!; while [[ $(h $cf) == "$c" ]] && kill -0 $p 2>/dev/null; do :; done; echo '# added even later' >> $cf; kill -HUP $p; wait $p
same '…and one made just after the swap survives the undo' "$? $(tail -1 $cf) $(grep -c 'left as they made it' /tmp/o)" '1 # added even later 1'
cp -p "$w/cf2" $cf; systemctl reload caddy; printf 'five.home.test {\n\trespond "five"\n}\n' >> $cf
no 'edits that Caddy does not run yet are not put live' 'not running what is in the Caddyfile' bash $f remove; ok '…and stay in the file' $(grep -c five.home.test $cf)
# A block from an older release: an upgrade says so and leaves it alone, "update" replaces only that.
cp -p "$w/cf2" $cf; sed -i '/request_buffers/d' $cf; printf 'six.home.test {\n\trespond "six"\n}\n' >> $cf; systemctl reload caddy; sleep 1; c=$(h $cf)
printf '%s\n' "$(cat "$w/cf2")" 'six.home.test {' $'\trespond "six"' '}' > "$w/want"
bash "$w/nxt/deploy/go-live.sh" >/tmp/o 2>&1; same 'an upgrade says when the block is older, and leaves it' "$? $(grep -c 'caddy-site.sh update' /tmp/o) $(h $cf)" "0 1 $c"
t '…and it can be updated' bash $f update; same '…with everything else in the file as it was' "$(h $cf)" "$(h "$w/want")"
bash "$w/nxt/deploy/go-live.sh" >/tmp/o 2>&1; same '…after which the upgrade is content' "$? $(grep -c 'already set up' /tmp/o)" '0 1'
no '…and there is nothing more to update' 'up to date' bash $f update
# The file was swapped, but the machine stopped before Caddy loaded it.
python3 -I - $cf "$w/cf2" <<'PY'
import sys
t = open(sys.argv[2]).read(); i = t.index('# >>> inklists'); j = t.index('# <<< inklists') + len('# <<< inklists\n'); open(sys.argv[1], 'w').write(t[:i] + t[j:])
PY
systemctl reload caddy; cp -p "$w/cf2" $cf
bash "$w/nxt/deploy/go-live.sh" >/tmp/o 2>&1; same 'a block that Caddy did not load yet is not called set up' "$? $(grep -c '^WARNING.*does not answer' /tmp/o) $(grep -c 'already set up' /tmp/o)" '0 1 0'
cp -p "$w/cf2" $cf; systemctl reload caddy; sleep 1
# A block pasted by hand, with no empty line around it.
python3 -I - $cf "$w/cf2" "$w/want" <<'PY'
import sys
t = open(sys.argv[2]).read(); i = t.index('# >>> inklists'); j = t.index('# <<< inklists') + len('# <<< inklists\n')
rest = t[:i] + t[j:] + '# mine\n'
open(sys.argv[1], 'w').write(rest + t[i:j] + '# also mine\n'); open(sys.argv[3], 'w').write(rest + '# also mine\n')
PY
 systemctl reload caddy
t 'a block pasted by hand can be removed' bash $f remove; same '…without touching the lines around it' "$(h $cf)" "$(h "$w/want")"
cp -p "$w/cf2" $cf; systemctl reload caddy; for i in $(seq 20); do [[ $(curl -s -o /dev/null -w '%{http_code}' $site/) == 200 ]] && break; sleep 1; done
mv $D/lists.sqlite $D/away; no 'an upgrade never starts empty lists over missing ones' 'are missing' bash "$go"; mv $D/away $D/lists.sqlite
systemctl start inklists-nightly; N=$(count); echo "$N" > /root/count; echo "$w/nxt/deploy/go-live.sh" > /root/go   # the release these lists now belong to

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
# With the very commands the README gives.
sudo() { "$@"; }
sed 's/\r$//' "$(dirname "$0")/../README.md" | grep -E '^ *sudo .*(lists-before-restore|copy\.sqlite)' | sed 's|THE-COPY\.sqlite|/var/lib/inklists/offsite/inklists-offsite.sqlite|' > "$w/restore"
same 'the README has the three restore commands' "$(wc -l < "$w/restore")" 3
t 'the lists are moved aside' eval "$(sed -n 1p "$w/restore")"; same '…all their files' "$(ls $D | grep -c '^lists.sqlite') $(ls /root/lists-before-restore-*/lists.sqlite | wc -l)" '0 1'
same 'with no database it says unavailable' "$(post sync '{}' "$T" | field "['error']")" unavailable
t 'the copy is put in place' eval "$(sed -n 2p "$w/restore")"
t 'restoring the copy' eval "$(sed -n 3p "$w/restore")"
inv=$(inklists-admin invite Alex); inv=${inv##*=}
T=$(post invite/accept "{\"invite\":\"$inv\",\"password\":\"rehearsal-new\",\"kind\":\"app\",\"device\":\"app\"}" | field "['token']"); same 'a new invite opens the restored lists' "$(count)" "$N"
# Requests that had just opened the lists when an upgrade moved them get an error, and are sent again.
log=$(grep -v -E 'syntax error|does not exist|does not match this release|unable to open database file|disk I/O error|readonly database' /var/lib/inklists/data/error.log); same 'PHP logged only the faults made on purpose' "$log" ''
echo "$T" > /root/token
echo "part 1: $P passed, $F failed"; [[ $F == 0 ]]
