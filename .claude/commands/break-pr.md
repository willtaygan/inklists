Try to break a finished InkLists change before anyone else sees it, fix what breaks, and open the pull request on the owner's yes.

**Usage:**
- `/break-pr`: the change is built and its own tests pass.
- `/break-pr all`: attack the whole repository instead of one change (before a release).
- `/break-pr after-opening`: answer a round of review on the open pull request.

**Only the owner says yes to:** pushing, opening, replying, merging, a release, and anything run on a real server. One yes covers one
action.

## 1. The machine checks

Commit, then run `npm test` and `bash tests/rehearse.sh` side by side. Every failure is real until its cause is known; "passes when run
alone" is not a cause. Search the files and the commit messages for real addresses, names, tokens and server details.

## 2. The attack

Start fresh read-only reviewers side by side (subagents that did not build this and are not told what you expect). Each gets the diff
(`git diff main...HEAD`; with `all` there is no diff: say that the whole repository is under review), the repo and one area. They may run programs in a temporary folder, and change nothing here. Leave out an area
that the change cannot reach.

1. **Lost edits.** Phones offline for a minute, a day and 40 days; a reply lost after the server saved; two tabs; a restore in the middle;
   wrong clocks; the phone's storage closing or full. Is there an order of events in which a saved edit disappears without a word?
2. **Getting in.** Sign-in, invites, cookies, tokens, limits, a removed person, a lost phone, another website using a signed-in browser.
   What can a stranger learn, block or change? What can a family member do that only the admin should?
3. **The server.** Stop each script in `deploy/` after every line: full disk, dropped connection, Caddy or PHP refusing to reload, the
   same command run twice. What is left behind, and do the other sites still work?
4. **Claims.** Every promise in `README.md`, `docs/API.md` and the comments, traced to the code that keeps it.

Each finding needs the exact input or order of events, what happens and what should happen. "Could be cleaner" is not a finding.

## 3. Sort

For each finding, in this order. The first that fits decides:

1. **Not real:** follow it from where a person or phone starts. If it cannot happen, note why in the plan.
2. **Lost edit, wrong result, crash or security:** fix it with a test that failed first, or narrow the change so it cannot happen.
   "Rare" is something to tell the owner, not a reason to leave it.
3. **Worse than on `main`:** fix it or take that part out.
4. **A wrong claim:** correct the words, or the code if that is as easy.
5. **Anything else:** one line on the plan's Leftovers.

Unsure which: ask the owner, with your pick.

## 4. Again, or stop

If a fix changed code, go back to step 1 and send only the new changes to fresh reviewers. If only words changed, check those words. **At
most three rounds.** If the third still changes code, the design is wrong: stop, and bring the owner a smaller change.

## 5. Open

Show the owner the pull request text: what changes for a person using it, how it was tested, and what it does not cover, with every loss,
wrong result or security gap that remains named plainly. Ask to push the branch;
on their yes, push. Then ask to open the pull request; on their yes, open it. First line of the plan: `Next: PR open`.

## After opening

Read all three places reviewers write: review threads, review summaries and the conversation. Sort as in step 3, by what the finding is
and not by the severity a bot gave it. Fix with a test, rerun step 1, attack the fix once, then show the owner the new commits and a
draft reply for each finding. Nothing is pushed or posted before their yes. Security problems are not discussed in public: they go
through the repository's Security tab.

A fix that keeps drawing findings about itself is a sign to stop patching and simplify.
