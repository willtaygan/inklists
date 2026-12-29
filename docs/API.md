# InkLists API, version 1

For the Android e-ink app, and anything else that is not the web app. Base address: `https://lists.example.com/api/v1/`.
Every call is a `POST` with a JSON body and `Content-Type: application/json`. Every reply has `ok`; when it is `false`, `error` is a
fixed code and `message` is plain English that can be shown. New fields may appear in replies: ignore ones you do not know.

## Signing in

`login` with `{"name", "password", "kind": "app", "device": "Mudita Kompakt"}` returns `{"token", "person"}`. Keep the token in the
phone's secure storage and send it as `Authorization: Bearer <token>`. It lasts until it is signed out, or 400 days unused.

`invite/accept` with `{"invite", "password", "kind": "app", "device"}` does the same for a first sign-in. The invite is the part
after `#invite=` in the link. `invite/check` with `{"invite"}` returns whose it is. `logout` ends this device's token.

`401 signed_out` on any call means the token is finished: take the lists off the phone and ask for the password. Keep unsent edits
only for the same person.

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
 "lists": [{"id", "name", "archived", "created_at", "rev"}],
 "items": [{"id", "list", "text", "done", "done_at", "deleted", "deleted_at", "created_at", "changed_by", "rev"}],
 "me": {"id", "name", "is_admin"}, "app": 1}
```

In one local transaction: if `reset`, forget all stored rows; store every row returned (whole rows, replace by `id`); drop the edits
just sent, **whatever their status**; save `epoch` and `cursor`. If the call fails or times out, change nothing and send the same
edits, with the same ids, again later.

### An edit

```json
{"id": "a new UUID", "type": "item", "target": "item id", "set": {"done": true}, "made_at": 1798502160000, "base": 41}
```

- `made_at`: the phone's clock when the person did it. `base`: the stored `cursor` at that moment.
- `set`: for an item any of `text` (1 to 500 characters), `done`, `deleted`; for a list `name` (1 to 80), `archived`.
- New list or item: add `"create": true` and choose the id yourself (a UUID); an item also needs `"list"`.
- "Clear ticked": one edit per ticked item, `"set": {"deleted": true}, "only_if_done": true`.
- Undo: the opposite `set`, plus `"undoes": "<id of the edit being undone>"`.

`status` is `applied`; `newer_kept` (someone's later edit stands); `skipped` (a clear or undo that no longer fits); `exists`; `gone`
(removed over 30 days ago); or `rejected` with an `error`. None needs a retry, because the rows returned show the outcome.

`deleted_at` in a reply is when the removal reached the server; an item can be restored for 30 days from then. Text must be whole
characters: half of a surrogate pair makes the whole request fail with `400 bad_json`.

### How edits merge

Each field merges on its own. An edit wins if the same device wrote the current value, or the phone had already seen that value
(`base`), or it was made later. "Later" uses how long ago the phone says it was made, so wrong clocks do not matter.
**Limit:** a slow connection can add its own delay to an edit's age, so two people changing the same field within a few seconds of
each other may come out either way. Every phone still ends up showing the same thing.

`merge-cases.json` holds these rules as test cases. A new client should pass them all (`tests/sync.mjs` shows how to run them).

## For an e-ink screen

- Check on opening, after an edit, and on pull or button. While open, every 15 to 30 seconds is plenty; the web app uses 3.
- Redraw only the rows returned. Most replies have none.
- Show waiting edits at once, on top of the stored rows (`Store.view()` in `public/static/core.js`, about 20 lines).
- Screen parts: [Mudita Mindful Design](https://github.com/mudita/MMD) (`com.mudita:MMD`, Apache 2.0), made for E Ink.

## Other calls

`devices`, `devices/sign-out {"id"}`. For the admin only: `people`, `people/add {"name"}` (returns an invite),
`people/invite {"id"}` (also for a forgotten password), `people/remove {"id"}`.
