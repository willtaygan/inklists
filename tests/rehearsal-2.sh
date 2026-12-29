#!/usr/bin/env bash
# After the throwaway machine was stopped and started: it must come back by itself, then come out cleanly.
#   rehearsal-2.sh CADDYFILE_IT_STARTED_WITH
set -uo pipefail
[[ $(cat /etc/wsl-rehearsal) == inklists-rehearsal ]] || { echo 'wrong machine'; exit 1; }
printf '127.0.0.1 localhost\n%s lists.home.test\n' "$(ip -o -4 addr show eth0 | awk '{sub("/.*","",$4);print $4}')" > /etc/hosts
P=0; F=0; same() { if [[ $2 == "$3" ]]; then P=$((P+1)); echo "PASS  $1"; else F=$((F+1)); echo "FAIL  $1  got '$2' wanted '$3'"; fi; }
site=https://lists.home.test
for i in $(seq 20); do curl -sk -o /dev/null --max-time 3 $site/ && break; sleep 1; done
same 'after a reboot the lists are back by themselves' "$(curl -sk $site/api/v1/sync -H 'Content-Type: application/json' -H "Authorization: Bearer $(cat /root/token)" -d '{}' | python3 -c "import json,sys; print(len(json.load(sys.stdin)['items']))")" "$(cat /root/count)"
same 'and so is the nightly timer' "$(systemctl is-active inklists-nightly.timer)" active
bash /srv/inklists/current/deploy/uninstall.sh >/tmp/o 2>&1; same 'removal waits until the website step is undone' "$?" 1
bash /srv/inklists/current/deploy/caddy-site.sh remove
cmp "$1" /etc/caddy/Caddyfile; same 'the Caddy file is exactly as it was' "$?" 0
mv /etc/php/8.3/fpm/pool.d/www.conf /root/
bash /srv/inklists/current/deploy/uninstall.sh; same 'removal works, even with no other PHP site' "$? $(ls /srv/inklists 2>/dev/null | wc -l)" '0 0'
systemctl stop php8.3-fpm
bash "$(cat /root/go)" lists.home.test Alex keeper >/tmp/o 2>&1; same 'it can be installed again, and the lists are still there' "$? $(curl -sk $site/api/v1/sync -H 'Content-Type: application/json' -H "Authorization: Bearer $(cat /root/token)" -d '{}' | grep -c '"ok":true')" '0 1'
tail -2 /tmp/o
mv /root/www.conf /etc/php/8.3/fpm/pool.d/
same 'and keeps the lists' "$(ls /var/lib/inklists/data/lists.sqlite)" /var/lib/inklists/data/lists.sqlite
same 'PHP and Caddy still run' "$(systemctl is-active caddy php8.3-fpm | paste -sd' ')" 'active active'
echo "part 2: $P passed, $F failed"; [[ $F == 0 ]]
