# Contributing

Thanks for looking. This is a small project run by one person for real installations, and what is
merged reaches all of them the same day. So the bar is: **a test proves what must not change.**

## Small fixes

A typo, a docs fix, or a bug fix with a test that proves it: open the PR directly. It needs no
OpenSpec change — say what it fixes, label it `fix` or `docs`, and make the checks below pass. AI-assisted PRs are welcome on the same terms: you
answer for what you submit.

## Before a PR

- `npm run typecheck` and `npm test` pass; `bash scripts/public-guard.sh` is clean (CI adds a private deny-list; use invented names and `.example` domains in tests and docs).
- Pure logic (parsing, matching, formatting) lives in its own module with a `*.test.ts`
  beside it — not inside the Slack handlers.
- Any new command, button or changed interaction is reflected in the App Home tab
  (`homeBlocks` in `src/chat/slack/blocks.ts`) in the same change.
- Changes to the base system prompt re-snapshot `src/fixtures/prompt/*.txt` on purpose.

## How changes ship

- Anything larger than a small fix plans first: an OpenSpec change under
  `openspec/changes/<name>/` (proposal → spec delta → design → tasks). `openspec list` shows what
  is in flight; open a Discussion first if you are not sure a change is wanted.
- One PR carries the change, the code, the tests, the documents, and the change archived into the
  specs. Before writing it, agree on the idea in an issue or a Discussion.
- The PR says what changes for the people of a running installation. A flag only where the change
  could get in their way while they work, off by default (`docs/rollout.md`).
- PR titles become the release notes; label `feature` / `fix` / `ci` / `docs`.
- The maintainer merges and deploys it everywhere in one go, their own installations first.

## Keep installations out of the repo

Hosts, customer names, people, mailboxes, tenant ids belong in your private ops repo
(`infra/README.md`), never here. CI runs `scripts/public-guard.sh` and gitleaks; test
data uses `*.example` addresses and `T0000FAKE01`-style ids.

## Support and conduct

Questions go to Discussions, bugs to issues: [`SUPPORT.md`](SUPPORT.md). Everyone here follows
the [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md). Questions about running it for your team:
[coachaven.com](https://coachaven.com).
