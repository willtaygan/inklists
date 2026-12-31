#!/usr/bin/env bash
# Stops InkLists and removes its setup, also the password of the mailbox it sends from. KEEPS the lists and copies in /var/lib/inklists.
# First:  sudo bash /srv/inklists/current/deploy/caddy-site.sh remove
set -euo pipefail
(( EUID == 0 )) || { echo 'uninstall: run with sudo.' >&2; exit 1; }
! grep -q '^# >>> inklists' /etc/caddy/Caddyfile || { echo 'uninstall: run caddy-site.sh remove first.' >&2; exit 1; }
systemctl disable -q --now inklists-nightly.timer || true
rm -f /etc/systemd/system/inklists-nightly.{service,timer} /etc/logrotate.d/inklists /etc/php/8.3/fpm/pool.d/inklists.conf /usr/local/sbin/inklists-admin /etc/inklists.conf /var/lib/inklists/data/mail{.json,.json.part,-failed.json}
systemctl daemon-reload
if compgen -G '/etc/php/8.3/fpm/pool.d/*.conf' >/dev/null; then
    php-fpm8.3 -t && systemctl reload php8.3-fpm || echo 'uninstall: PHP was not reloaded, because of the problem above. Your other PHP sites still run as they were.' >&2
else echo 'PHP has no other site to run, so it was left as it is. If nothing else needs it:  sudo systemctl disable --now php8.3-fpm'; fi
find /srv/inklists -delete
echo 'InkLists is removed. The lists and copies are still in /var/lib/inklists.'
