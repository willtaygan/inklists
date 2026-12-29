#!/usr/bin/env bash
# Turns a fresh, throwaway Ubuntu 24.04 (WSL) into a stand-in for the server. Never run it anywhere else.
set -euo pipefail
[[ ${WSL_DISTRO_NAME:-} == inklists-rehearsal ]] || { echo 'wrong machine'; exit 1; }
cd "$1"
export DEBIAN_FRONTEND=noninteractive
apt-get -qq update && apt-get -qq install -y php8.3-fpm php8.3-sqlite3 php8.3-mbstring sqlite3 curl python3 logrotate >/dev/null
tar -xzf caddy.tar.gz -C /usr/bin caddy
useradd -r -d /var/lib/caddy -s /usr/sbin/nologin caddy; useradd -m keeper
install -d -m 750 -o caddy -g caddy /var/lib/caddy; install -d -o caddy -g caddy /var/log/caddy; install -d /etc/caddy
cp "$2" /etc/caddy/Caddyfile
install -d /etc/caddy/sites; printf 'four.home.test {\n\trespond "four"\n}\n' > /etc/caddy/sites/four.caddy
cat > /etc/systemd/system/caddy.service <<'U'
[Service]
Type=notify
User=caddy
Group=caddy
ExecStart=/usr/bin/caddy run --environ --config /etc/caddy/Caddyfile
ExecReload=/usr/bin/caddy reload --config /etc/caddy/Caddyfile --force
AmbientCapabilities=CAP_NET_BIND_SERVICE
[Install]
WantedBy=multi-user.target
U
printf '[boot]\nsystemd=true\n[network]\ngenerateHosts=false\n[interop]\nenabled=false\nappendWindowsPath=false\n' > /etc/wsl.conf
echo inklists-rehearsal > /etc/wsl-rehearsal
printf '127.0.0.1 localhost\n' > /etc/hosts
ln -sf /etc/systemd/system/caddy.service /etc/systemd/system/multi-user.target.wants/caddy.service
echo 'setup done'
