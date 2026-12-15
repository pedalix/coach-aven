---
name: ship
description: Deploy CoachAven installations, answer "is it live / where does it run", or preview a worktree's change before merge. Use when the user says ship / deploy / выкати / release / tag / promote to staging or prod / roll back, asks whether a PR or commit is live on an installation, or wants to see a change before merging. Sessions never deploy any other way (no direct deploy.sh … deploy, remote-script deploy or npm run release).
---

> Mechanics: `infra/deploy/README.md` → *Several installations*; the change is OpenSpec `ship-dispatcher`. Installation
> names, stages and hosts are in the operator's overlays (`infra/<slug>/deploy.env`), never in this repo.

# Ship, where, preview

Installations move through **one command**, `npm run ship -- <slug>…`, run in the checkout that
holds the overlays (the main checkout; from a worktree it tells you where). It deploys in `STAGE` order under one lock:
the lowest stage gets the newest green `main`, every later stage what the stage below runs, a release stage gets a tag
`ship` creates. Never deploy around it.

## "Is it live?" — `where`

```bash
npm run where            # each installation: version, commit, how far behind main
npm run where -- 142     # ✓/✗ per installation for PR #142 (or a commit)
```

Answer from this output, not from memory of what a session deployed.

## Shipping

The user's go for a change ("да", "мержи", "выкатывай", "ship") covers the merge and every installation
(`docs/rollout.md`). Do not ask again per installation, for the tag or for the release.

1. **Before the go.** For a change larger than a fix, ONE fresh, independent, read-only review of the branch: a new
   Agent (not you, not a fork that saw the work), told to find correctness bugs and real regressions with a concrete
   failure scenario each, precision over recall, no style notes, no edits, no GitHub comments. Fix what it finds; no
   second round, and none at the release. Then say in a few lines what the change gives, what was checked, and whether
   it holds something that needs its own go: new access for people or nodes, deleted data, no simple way back.
2. **Merge, wait for `main`'s image, ship everywhere:** `npm run ship -- <every slug with a STAGE>`. One line to the user
   per stage reached. What can only be proved live is tried on the lowest stages first (`ship` those slugs, try it, then
   ship the rest), under the same go.
3. **After.** `npm run where`, and each bot's log for errors. No dates to write down.

`npm run ship -- --plan <slugs…>` changes nothing and shows the range and the pull requests: run it when the range may
hold somebody else's merged work, and name that work to the user before shipping it to production.

A failure stops `ship` at that installation and names the version it still runs and the rollback command
(`npm run ship -- <slug> --version <earlier>`). Report it as it is; roll back only on the user's word.

## From a sandbox: the tools `fleet` and `release`

A session inside a sandbox has no overlays, so `npm run ship` and `npm run where` do not work there. Where the project
has the tools `fleet` and `release` (`infra/deploy/README.md` → *The same commands as tools*), the same steps are
their functions:

- `where` and `plan` in place of `npm run where` and `ship --plan`;
- `fleet`'s `ship` for the canary installations, then `progress` with `wait: 90`, again and again, until it says
  `ended`, with the exit status. The call answers as soon as the ship ends; while it runs, its answer says how long so
  far, and the `status` and `logs` of the installation it is on prove nothing then. Do not wait by a version you
  worked out yourself (a release's version is in `plan`'s and `progress`'s lines), and do not end the turn while the
  ship runs;
- `release`'s `ship` for a release stage, and for any ship that names a release version (`v1.2.3`): the call waits
  for a person's *Approve* in the conversation, so say what ships and why before you call it;
- `status` and `logs` (with `since` and `grep`) after a ship, and to look into a failure;
- `check_names` on a commit's and a pull request's text before it leaves the sandbox: what these tools show names
  real installations, and none of that belongs in the repository.

A ship of the installation the conversation itself runs in restarts its bot under the turn: the ship goes on, and
`progress` in the next turn says how it ended.

## Preview before merge

When the user wants to see a change before it merges: `npm run preview` in the change's worktree → give the URL
(`http://127.0.0.1:879x`). It is the quickstart's installation on the scratch project from
`~/.config/coach-aven/preview.env`, sharing nothing with any installation. Stop it when done: `npm run preview -- stop`
(`--clean` drops `.preview/`). Start one only when asked — its turns spend the credit.
