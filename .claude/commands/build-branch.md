Build a planned InkLists change on its own branch: the test that fails first, then the fix.

**Usage:** `/build-branch` builds the plan in `build/plans/` whose first line is `Next: build`.

Nothing is pushed, posted or installed on a real server here. `/break-pr` comes next.

## 1. Where it stands

`git status --short --branch` and `git log --oneline main..HEAD`. Start the branch from `main`: `git switch -c <topic> main`. Changes in the
folder that are not part of this plan: stop and ask. If the branch already has commits, go on from the first step not done.

## 2. The test that fails first

Write the tests the plan names and run them **before** the fix. Each must fail, for the reason the plan gives. Paste the failing lines
into the plan. A new rehearsal test
has to be committed (locally) before it can run: the rehearsal packs the last commit and refuses unsaved changes. A test that passes already means the finding or the test is wrong: go back to `/make-plan`.

| Changed | Test in | Run alone |
|---|---|---|
| Merging, syncing | `docs/merge-cases.json`, `tests/sync.mjs` | `node tests/sync.mjs` |
| Sign-in, people, copies, restore | `tests/login.mjs` | `node tests/login.mjs` |
| Screens, in Safari's engine at iPhone size | `tests/screens.mjs` | `node tests/screens.mjs` |
| Screens, in Edge at laptop size | `tests/laptop.mjs` | `node tests/laptop.mjs` |
| Completed items | `tests/completed.mjs` | `node tests/completed.mjs` |
| Who sees a list | `tests/sharing.mjs` | `node tests/sharing.mjs` |
| Installing, upgrading, the website address | `tests/rehearsal.sh`, `tests/rehearsal-2.sh` | `bash tests/rehearse.sh` |
| Collecting the copy | `tests/copy.mjs` | `node tests/copy.mjs` |

Reach the problem the way a person or a phone would. A test that sets up a state the app never gets into proves nothing.

## 3. The fix

Follow the rules in `/make-plan`, part 2, and reach every place the plan lists. A problem found on the way goes on the plan's Leftovers
at once. Stop and ask when the change needs a design the plan does not have, or grows past about 400 lines.

Commit locally as you go, one subject per commit. Keep the commit identity this repo is already set to.

## 4. All of it passes

Run both, side by side, in the background (about 1 and 2 minutes):

- `npm test`
- `bash tests/rehearse.sh`, when anything in `deploy/`, `bin/`, `migrations/`, `src/` or `public/` changed. It packs the last commit, so
  commit first. It makes and removes a throwaway WSL machine called `inklists-rehearsal`. Never touch another WSL machine, and never
  run `wsl --shutdown`: other work may be running in one.

Then prove that the new tests can fail: undo or damage each fix once, see its test go red, and put the fix back.

## 5. Hand over

First line of the plan: `Next: break-pr`. Tell the owner in at most five lines: the branch, the test that failed and now passes, the test
results, new Leftovers, and that `/break-pr` is next.
