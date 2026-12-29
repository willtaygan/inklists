#!/usr/bin/env bash
# The whole go-live:  sudo bash deploy/go-live.sh ADDRESS NAME [COPY_USER]
#   ADDRESS    the web address, such as lists.example.com. Its DNS record must already point at this server.
#   NAME       the first person, who can invite the others
#   COPY_USER  a login on this server that may collect the nightly copy without passwords (optional)
# The answers are kept in /etc/inklists.conf. Safe to run again; upgrades need no answers.
set -euo pipefail
fail() { echo "go-live: $*" >&2; exit 1; }
(( EUID == 0 )) || fail 'run with sudo.'
here=$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")
conf=/etc/inklists.conf
if [[ $# -gt 0 || ! -e $conf ]]; then
    [[ $# == 2 || $# == 3 ]] || fail 'usage: go-live.sh ADDRESS NAME [COPY_USER]'
    [[ $1 =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$ ]] || fail 'the address must look like lists.example.com (no https://).'
    [[ -z ${3:-} ]] || id -- "$3" >/dev/null 2>&1 || fail "there is no login called $3 on this server."
    want=$(printf 'host=%s\ncopy_user=%s' "$1" "${3:-}")
    if [[ ! -e $conf ]]; then
        (umask 022; printf '%s\n' "$want" > $conf)
    elif [[ $(cat $conf) != "$want" ]]; then
        fail "$conf has different answers; change or delete it first. Nothing was changed."
    fi
fi
has_block() { grep -q '^# >>> inklists' /etc/caddy/Caddyfile; }
has_block || bash "$here/caddy-site.sh" check
bash "$here/install.sh"
if has_block; then echo 'The website address is already set up.'; else bash "$here/caddy-site.sh" add; fi
if [[ $(inklists-admin people) == '[]' ]]; then
    [[ $# -ge 2 ]] || fail 'nobody can sign in yet. Run:  sudo inklists-admin add-person NAME --admin'
    echo; echo 'Your invite link. It works once, for 7 days:'
    inklists-admin add-person "$2" --admin
elif [[ $(inklists-admin people) != *'"joined":1'* ]]; then
    echo 'Nobody has signed in yet. For a new invite link:  sudo inklists-admin invite NAME'
fi
