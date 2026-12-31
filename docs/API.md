# InkLists API, version 1

For the Android e-ink app, and anything else that is not the web app. Base address: `https://lists.example.com/api/v1/`.
Every call is a `POST` with a JSON body and `Content-Type: application/json`. Every reply has `ok`; when it is `false`, `error` is a
fixed code and `message` is plain English that can be shown. New fields may appear in replies: ignore ones you do not know.

## Signing in

The apps call a person's `name` their username. `login` with `{"name", "password", "kind": "app", "device": "Mudita Kompakt"}` returns `{"token", "person"}`. Keep the token in the
phone's secure storage and send it as `Authorization: Bearer <token>`. It lasts until it is signed out, or 400 days unused.

`invite/accept` with `{"invite", "password", "kind": "app", "device"}` does the same for a first sign-in. The invite is the part
after `#invite=` in the link. `invite/check` with `{"invite"}` returns whose it is, and `reset`: true when
that person had a password before, so this link is for a new one, and `can_send`: true when InkLists can send email, so a new person can be asked for an address. `logout` ends this device's token.

`401 signed_out` on any call means the token is finished: take the lists off the phone and ask for the password. Keep unsent edits
only for the same person, and ask before signing out, or somebody else's sign-in, drops them or refused edits not read yet. Do not sync
between sending a sign-in and storing whose lists these are, or one person's edits go out as the other's; that
also holds if the app is closed in between. A `401` to a call sent before a newer sign-in says nothing about the newer one.

`password/forgot` with `{"name"}`, without signing in, emails a link to choose a new password if that person exists and added an address. The
answer is always just `ok`, so say "if you added an address". The link is an invite link that works for an hour. `503 no_email` means
this server sends no email. `429 too_many_attempts` comes after 10 in 15 minutes from one place.

## sync: the one main call

```json
{"epoch": "…", "cursor": 41, "now": 1798502168570, "ops": [ … ]}
```

- `epoch` and `cursor`: exactly what the last reply gave; `""` and `0` the first time.
- `now`: the phone's clock in milliseconds, read just before sending. Needed when there are ops.
- `ops`: this phone's waiting edits, oldest first, at most 200. Leave empty to only collect news.

The reply:

```json
{"ok": true, "epoch": "…", "cursor": 57, "reset": false, "results": [{"id": "…", "status": "applied"}],
 "list_ids": ["…"], "lists": [{"id", "name", "archived", "shared", "created_at", "rev"}],
 "items": [{"id", "list", "text", "done", "done_at", "deleted", "deleted_at", "created_at", "changed_by", "rev"}],
 "me": {"id", "name", "is_admin", "can_invite"}, "app": 1}
```

In one local transaction: if `reset`, forget all stored rows; forget every stored list that is not in `list_ids`, and its items; store every row returned (whole rows, replace by `id`); drop the edits
just sent, **whatever their status**; keep a copy of those answered `gone` or `rejected` until the person has seen them (see `status`
below); save `epoch` and `cursor`; and if the new `epoch` differs from the one you had stored, set `base` to `0` in **every edit still
waiting**. The server was restored from a copy, so old revisions mean nothing, and a second batch sent with them could overwrite newer
edits. An edit whose `base` was read before the change and is saved after it needs `0` too. If the call fails or times out, change
nothing and send the same edits, with the same ids, again later.

### An edit

```json
{"id": "a new UUID", "type": "item", "target": "item id", "set": {"done": true}, "made_at": 1798502160000, "base": 41}
```

- `made_at`: the phone's clock when the person did it. `base`: the stored `cursor` at that moment.
- `set`: for an item any of `text` (1 to 500 characters), `done`, `deleted`; for a list `name` (1 to 80), `archived`.
- New list or item: add `"create": true` and choose the id yourself (a UUID); an item also needs `"list"`.
- Completed items have `"done": true`. Keep them apart from the open ones; whether they are shown is up to each device and is not sent.
- "Clear completed": one edit per completed item, `"set": {"deleted": true}, "only_if_done": true`.
- Undo: the opposite `set`, plus `"undoes": "<id of the edit being undone>"`. Undoing a tick also brings the item back if someone has
  cleared it since; the phone sees that with the reply.

`status` is `applied`; `newer_kept` (someone's later edit stands); `skipped` (a clear or undo that no longer fits); `exists`; `gone`
(the item was removed over 30 days ago, it or its list was made after the copy the server was restored from, or the list is not shared
with this person, or no longer); or `rejected` with an `error`. `results` has one entry for each edit, in the order sent. None needs a retry. For most, the rows returned show the outcome.

**`gone` and `rejected` must be shown to the person.** No row comes back for them, and this phone may hold the only copy, such as an item
added offline to a list the restored copy does not have. Save them in the same transaction that drops the edits, show the text and the
list's name on every screen while signed in, until the person has read it, and also after the app was closed. A removal of something `gone` needs no
message. Keep the names with the edit when it is made: after a restore the rows they came from are no longer on the phone
(`Store.lost()` in `public/static/core.js`).

### Who sees a list

`list_ids` in every reply holds all the lists this person may see now, changed or not. A list that is missing is no longer shared with them:
take it and its items off the phone, and leave its screen if it is open. Waiting edits to it stay, and are answered `gone`.

`shared` is `me` (nobody else sees it), `everyone`, or `chosen`. A new list is `me`. These calls need a connection; they are not edits:

- `lists/sharing {"id"}` returns `{"shared", "maker": "Ann", "can_change", "people": [{"id", "name", "sees"}]}`. `people` is everyone when
  `can_change` is true, and otherwise only those who see the list.
- It also returns `others_add`: whether the maker lets the others on the list add people. `can_add` is the people `[{"id", "name"}]` this person
  may add that way, or `null` if they may not. Someone with `can_change` uses `lists/share` instead.
- `lists/add-people {"id", "people"}`, with a list of people's ids, adds them and takes nobody off. `403 not_your_list` if the maker does not allow it.
- `lists/share {"id", "with", "others_add"}` changes what is given of the two; `others_add` is `true` or `false`, and `"me"` turns it off. In it, `with` is `"me"`, `"everyone"` or a list of people's ids. Only its maker may, or an admin who sees it
  if the maker was removed; others get `403 not_your_list`. Send waiting edits first, or a list just made is not known yet. Then sync.

A list that is not shared with this person gets the same answers as one that does not exist: `404 no_list` here, `gone` for an edit.
When someone is added, all the items come again with a new `rev`: mark an item as changed by someone else only if it looks different.

`deleted_at` in a reply is when the removal reached the server; an item can be restored for 30 days from then. Text is trimmed, and
control characters and runs of spaces become one space; text with nothing left is `rejected`, so tidy it before saving. Text must be whole
characters: half of a surrogate pair makes the whole request fail with `400 bad_json`.

### How edits merge

Each field merges on its own. An edit wins if the same device wrote the current value, or the phone had already seen that value
(`base`), or it was made later. "Later" uses how long ago the phone says it was made, so a clock that is wrong does not matter as long
as it stays equally wrong. **Limit:** if the phone's clock is corrected between the edit and the send, the edit looks older or newer by
that much, and can lose to an older edit or win over a newer one. A client that can read the time since the phone started should use
that to correct `made_at` before sending; a browser cannot. **Limit:** a slow connection can add its own delay to an edit's age, so two
people changing the same field within a few seconds of each other may come out either way. Every phone still ends up showing the same thing.

`merge-cases.json` holds these rules as test cases. New lists are private, so share the test list with everyone first. A new client should pass them all (`tests/sync.mjs` shows how to run them).

## For an e-ink screen

- Check on opening, after an edit, and on pull or button. While open, every 15 to 30 seconds is plenty; the web app uses 3.
- Redraw only the rows returned. Most replies have none.
- Show waiting edits at once, on top of the stored rows (`Store.view()` in `public/static/core.js`, about 20 lines).
- Screen parts: [Mudita Mindful Design](https://github.com/mudita/MMD) (`com.mudita:MMD`, Apache 2.0), made for E Ink.

## Other calls

`devices`, `devices/sign-out {"id"}`.

`email` returns your own address: `{"email", "waiting", "can_send"}`. `waiting` is one whose link was not opened yet. `email/change {"email", "password"}` takes your
InkLists password and emails a link to the new address, `/#confirm=TOKEN`. `email/confirm {"token"}`, which needs no sign-in, then puts the address in use and
returns `{"name", "email"}`. Until then the earlier address stays. A link works once, for a day; `410 link_expired` after that. `email/remove` takes the address away. A change or removal
also ends password links already emailed. Errors: `403 wrong_password`, `422 bad_email`, `422 wrong_code`, `410 code_expired`,
`429 too_many_attempts`, `502 not_sent`.

`people/add {"name"}` invites someone new and returns `{"person": {"id", "name", "invite"}}`. For an admin, and for people an admin allowed it:
`can_invite` in `me` is true for both. Others get `403 admin_only`. Only an admin can bring back someone who was removed, with the lists
only they could see: anyone else who uses that name gets `409 was_removed`. Someone who is not an admin can send a name they invited
again, until that person has joined or an admin made them a newer link: the reply has a new link, and the earlier one stops working.
Otherwise it is `409 name_taken`.

For an admin only: `people` (each with `is_admin`, `can_invite`, `joined` and `has_email`, never the address; beside it `mail_failed`, `{"at", "why"}` when
InkLists could not send its last email, otherwise `null`), `people/can-invite {"id", "on": true}` (or `false`), `people/invite {"id"}`
(a new link, also for a forgotten password), `people/remove {"id"}`.
