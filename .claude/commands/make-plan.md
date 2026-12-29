Plan an InkLists change by reading the code, then have fresh reviewers attack the plan until it holds.

**Usage:** `/make-plan <the change, an issue number, or a list of review findings>`. With no words: go on with the plan in
`build/plans/` whose first line starts `Next: plan`.

Nothing is built and nothing is posted here. `/build-branch` comes next.

## 1. Write the plan

One file, `build/plans/<date>-<topic>.md` (`build/` is git-ignored, so a plan is never published). Its first line is always
`Next: plan | build | break-pr | merged`, so a session that was cut off knows where to go on. Resume, never restart.

Read the code before writing each part, and cite `file` and function (line numbers go stale):

- **The promise:** one sentence, as a person using the app would say it. "Also" usually means two changes.
- **Is the finding true?** A review finding or issue is a claim, not an order. Show the input that causes it, or drop it and say why.
- **Everywhere it must reach.** Search for the callers; do not trust a comment. For InkLists that is usually:
  - the merge rule in `src/Sync.php`, the phone's guess at it (`overlay` in `core.js`), `docs/merge-cases.json` and `docs/API.md`;
  - browser sign-in (cookie) and app sign-in (token);
  - first install, upgrade, a failed upgrade being undone, rollback, restore and removal in `deploy/`;
  - several tabs, a phone that was offline for a day or for 40 days, and a reply that was lost.
- **The test that fails first:** its file, its name and what it checks. Shell changes are tested in `tests/rehearsal.sh`.
- **Leftovers:** everything found and not fixed, each with `Loss, wrong result or security? yes/no, because …`.
  A `yes` cannot stay open: fix it, narrow the change, or ask the owner.

Over about 400 changed lines, offer to split it into pieces that each work on their own.

## 2. Rules a plan must keep

- An edit the phone said was saved is never lost. When unsure, keep the edit.
- A shipped migration is never edited. The API only gains fields.
- No build step, no new service, no new dependency without the owner's yes.
- Installing touches only the marked block in the Caddyfile, and other sites must answer as before.
- No real address, name, token or server detail in any file, test or commit message.
- The simplest fix that removes the cause. Do not weaken a check to make a test pass or run faster.

## 3. Have it attacked

Start fresh read-only reviewers side by side (subagents that have not seen this conversation). Give each one the plan and the repo,
and one job:

1. **Do nothing or do less:** is each fix worth it, and is there a smaller one?
2. **The code claims:** does each cited function do what the plan says? Was a caller missed?
3. **Break the design:** find an order of events where the plan loses an edit, locks someone out or leaves the server half changed.

A small change (under about 100 lines) needs only the last two. Each reviewer ends with `HOLDS` or `BREAKS`, and a scenario for every
break. Check each break against the code yourself, fix the plan, and send only the changes round again. The plan passes when a round
brings no new break that is true. **After four rounds, stop and ask the owner.**

## 4. End

Set the first line to `Next: build`. Tell the owner in at most six plain lines: the promise, the size, the test that will fail first,
what the reviewers changed, and any question that is theirs.
