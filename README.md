# InkLists

Shared lists for a household, on your own server. Works in the browser on phones and computers, and offline.

- Several lists; add, edit, complete, undo, clear, archive, and restore removed items for 30 days. Tap an item to complete
  it, or its pencil to edit it. Completed items move out of the way, and a Show button brings them back into view.
- Each list is shared with nobody, everyone, or the people its maker chose. New lists start private.
- Everyone's changes show up within a few seconds while a list is open.
- Edits made offline are sent later and merged item by item.
- People join with an invite link and choose their own password. A lost phone can be signed out.
- Someone who forgot their password can get a link by email, if you give InkLists a mailbox to send from. Without one it sends no email.
- One small PHP and SQLite app: no build step, no tracking, and no outside services except that mailbox.
- A documented API for other clients. An Android app for the Mudita Kompakt, an e-ink phone, is in beta: see [`android/`](android/README.md).

## What you need

InkLists is not a service you can sign up for. Each household runs its own, so you, or someone you know, need:

- **A server** of your own, such as a small rented one, that you can sign in to and run commands on. See Install below.
- **A web address** for it, such as `lists.example.com`, in a domain you own.
- **A mailbox**, only if people should be able to reset a forgotten password by email. See "Email for forgotten passwords" below. Without one,
  an admin gives them a link.

Everyone else in the household only needs a browser and an invite link from you. The Android app is optional, and signs in to that same server.

**Who can invite.** An admin, which is whoever installed it. An admin can let others invite new people too: Settings, People, Manage,
Can invite other people. That allows nothing else: only an admin can remove people, make new password links, sign out other people's
devices, or invite back someone who was removed. Removing someone also stops the invites they sent that nobody has used yet.

**Who sees a list.** Its maker decides, in the list under List settings, Shared with. The others can do everything else to it.
The maker can also let them add people, with a switch there that starts off. They then see the names of everyone who uses InkLists, and cannot take
anyone off or share the list with Everyone. Everyone on a list always sees who is on it.
If the maker is removed, an admin who sees the list can change its sharing. Lists only the maker could see are then hidden, and
come back if they are invited again under the same username, so give a different person a different one. Other people's lists have
to be shared with them again. Lists made before this was added stay shared with everyone. The app does not show an admin other
people's private lists, but **whoever runs the server can read them** in the database and in every copy of it.

## Install

You need a server with Ubuntu 24.04, PHP 8.3 (`php8.3-fpm php8.3-sqlite3 php8.3-mbstring`), Python 3, and
[Caddy](https://caddyserver.com) (a recent version; tested with 2.11) already serving at least one site from `/etc/caddy/Caddyfile`. That is the only setup tested.

1. Point a DNS record, such as `lists.example.com`, at the server.
2. On your computer, in a clone of this repo: `bash deploy/pack.sh` makes `build/inklists-package.tar.gz`. Copy it to the server.
3. On the server, unpack it somewhere only root can write, then:

   ```sh
   sudo bash inklists/deploy/go-live.sh lists.example.com YourName
   ```

It prints your invite link. Invite everyone else from Settings, and share lists with them. The installer adds one marked block to the Caddyfile, checks that
your other sites answer as before, and puts the old file back if they do not. It lists any site it could not check. If your Caddyfile
is a link, or uses values from the environment, it leaves that file alone and shows you the block to add yourself. The first install
reloads PHP, which can interrupt a page that another PHP site is making at that moment.

**On an iPhone:** open the link in Safari, choose a password, then Share, Add to Home Screen. Sign in once more there.

## Looking after it

| To | Run on the server |
|---|---|
| Upgrade | `sudo bash inklists/deploy/go-live.sh` from the new package |
| Undo an upgrade | `sudo bash /srv/inklists/current/deploy/rollback.sh` (one release back; not after an upgrade that changed the database) |
| Help someone who forgot their password | `sudo inklists-admin invite NAME` (or Settings, in the web app) |
| Let people reset a forgotten password by email | `sudo inklists-admin mail-setup smtp.example.com YOU@example.com`, see below |
| Update its part of the Caddyfile, when an upgrade says so | `sudo bash /srv/inklists/current/deploy/caddy-site.sh update` |
| Remove it | `sudo bash /srv/inklists/current/deploy/caddy-site.sh remove`, then `uninstall.sh` beside it. The lists are kept. |

**If an upgrade was cut off** (power, a lost machine), run `go-live.sh` from the same package again. It finds the lists and finishes.

**An upgrade that changes the database cannot be undone** with `rollback.sh`, which then says so and changes nothing. From 0.11,
`sudo bash /srv/inklists/current/deploy/back-to-0.10.sh` goes back to 0.10 and keeps all lists, also what was added since. It only forgets
people's email addresses, the links emailed to them, and which lists let others add people.

**After going back to a release from before lists could be private,** new lists made there are visible to everyone.

**Email for forgotten passwords.** InkLists sends through a mailbox you already have, over an encrypted connection (port 465, not
587), and signs in with the mailbox's address and its password, or an app password. `mail-setup` asks for the mailbox's password, checks that it works, and sends nothing.
`sudo inklists-admin mail-test YOU@example.com` sends one email, and `sudo inklists-admin mail-off` stops it all and forgets the mailbox.
The password is in `/var/lib/inklists/data/mail.json`, which only InkLists and root can read, and in none of the copies. Run `mail-setup`
again if InkLists moves to another address, because the links hold it.

If these emails land in spam, look at the domain of the mailbox: whoever runs its email tells you which SPF and DKIM records to add to its DNS. Add a
DMARC record too, starting with `v=DMARC1; p=none`. In Gmail, "Show original" on the test email says whether all three pass.

Someone new can give their address when they open their invite link. Anyone else adds it in the web app: Settings, Your email. It asks for their InkLists password.
The address counts once they open the link that is emailed to it, and until then the lists page keeps asking. An admin sees who has added one, not the address, and
is told in Settings when InkLists cannot send. The link to choose a new password works once, for an hour, and signs out that person's other
devices. "Forgot password?" says the same whether or not there is such a person or address. At most 3 emails an hour go to one person, and 60 a
day in all. New password links from an admin work as before, with or without email.

**Copies.** Each night the server keeps a full copy in `/var/lib/inklists/private` (14 nights) and one without passwords and email addresses in
`/var/lib/inklists/offsite`. Collect that second one somewhere else: give `go-live.sh` a login name as a third answer, and that
login may read it. `tools/collect_copy.py` does the collecting on Windows.

**Restore.** Move the lists aside, put the copy in their place, and open it:

```sh
sudo bash -c 'd=/root/lists-before-restore-$(date +%F-%H%M%S) && mkdir -m 700 "$d" && mv /var/lib/inklists/data/lists.sqlite* "$d"/'
sudo install -o inklists -g inklists -m 600 THE-COPY.sqlite /var/lib/inklists/data/copy.sqlite
sudo inklists-admin restore /var/lib/inklists/data/copy.sqlite
```

If it refuses the copy, do all three steps again with another one. Your lists from before are in `/root/lists-before-restore-…`.

Everyone has to sign in again. A restored copy also brings back people you removed, passwords and email addresses changed, and who saw each list when
it was made: check Settings, remove whoever should not be there, and send new invites. Everyone should check "Shared with" on
their private lists, and Your email in Settings. After restoring a copy without passwords, invite everyone; they add
their email address again.

## Good to know

- Two people changing the same thing within a few seconds of each other may see either change win on a slow connection. Everyone
  still ends up with the same list. The merge rules are explained in `src/Sync.php`, with test cases in `docs/merge-cases.json`.
- Two people adding "Milk" offline gives two Milks.
- Open screens ask for news every 3 seconds.
- Not built: drag to reorder, notifications, due dates.

## Working on it

- `src/`: the server. `public/index.php`: its only entry point. `public/static/`: the web app. `docs/API.md`: the API.
- Tests: `npm install`, `npx playwright install webkit`, `npm test`. They use Safari's engine and Microsoft Edge.
- `bash tests/rehearse.sh` (Windows with WSL, about 4 minutes) tries the real package on a throwaway Ubuntu machine: install, 40
  edits at once, email through a stand-in mail server, back to the release before and up again, bad upgrades, rollback, a restore, a reboot, removal. Put two downloads in `build/rehearsal/` first:
  `ubuntu.tar.gz` (the Ubuntu 24.04 WSL root filesystem, from cloud-images.ubuntu.com) and `caddy.tar.gz` (a `linux_amd64` release
  from github.com/caddyserver/caddy).
- A migration that has shipped is never edited; add the next number. The API only gains fields.

Found a security problem? Please report it privately, through this repository's Security tab.

MIT license. See `LICENSE`.
