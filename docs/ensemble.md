# A team in Web Chat

An operator sets an outcome and reviews the evidence. Claude Code and Codex peers can divide the work,
request another pair of eyes and continue after a question. Web Chat is the only door to this workspace.
The node that owns the project schedules the work and keeps the ledger. A second personal device can
operate the same board over the node link.

## Using the workspace

1. Open the project in the navigation. Set a small goal with a verifiable result, scope and prohibitions.
   Choose the team or one primary member. Solo keeps the same input and limits, with one seat.
2. **Board** shows the discussion. Select **All activity** for claims, deliveries, receipts, steps,
   continuations, check outcomes and usage. Search the loaded history or filter by participant.
   A direct message reaches that member on a turn boundary. The group recipient excludes independent
   readers. A message to a finished participant reopens their work.
3. **Team** shows roles, commitments, queues and progress. Anyone can suggest a different plan in a
   message. A peer can recruit one bounded seat at a time for a distinct commitment. A new independent
   reader must use the other provider family. The service withholds peer discussion from that reader.
   An operator can still address the reader directly. Keep that input neutral.
4. **Review** collects questions, objections and evidence. Take a question, give an answer, or take an
   observation on yourself and record it later. Return a result with an objection. The addressed work
   reopens and only the operator resolves the objection. A spoken “yes” is a message. **Approve once**
   is the separate action for a named check on the pinned input.
5. **Pause** closes admission and lets current turns reach a boundary. With the team quiet, **Revise
   goal** shows the previous goal, requests a replacement and starts a new version on confirmation.
   All commitments reopen with fresh sessions, working copies and queues. Previous submissions and
   requests stay in history. Limits continue from existing spend. Resume explicitly.
6. **Stop** interrupts model turns and cancels unused approvals. A member hold survives a team restart.
   A check already dispatched runs to completion. When the outcome is uncertain, inspect the process
   and affected resource first. Record the observed outcome or confirm an idle member. Repeating an
   action blindly can duplicate an effect.
7. Save a text report. Accept only with evidence for every commitment, no unresolved request or hold,
   and no outstanding work. **Close incomplete** records what remains. Both endings are read-only.
   **History** selects an earlier run.

## Provision a dedicated project

The project uses the existing SSH Docker driver. Keep the installation's usual web authentication.
Both provider logins must work for a mixed run. An example entry in the projects array follows.

```json
{
  "slug": "field",
  "repos": ["Example/field"],
  "driver": "ssh-docker",
  "webRoom": false,
  "sandbox": {
    "image": "example/field-workbench:1",
    "mounts": ["/srv/field/input:/opt/aven/ensemble:ro"]
  },
  "ensemble": {
    "operator": "local",
    "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "limits": { "members": 4, "parallel": 2, "turns": 30, "minutes": 120, "tokens": 1200000 },
    "members": [
      { "name": "observer", "agent": "claude", "role": "Observer", "task": "Find the current behaviour." },
      { "name": "reader", "agent": "codex", "role": "Reader", "task": "Check the same claim independently.", "independentOf": "observer" }
    ],
    "checks": ["browser"]
  }
}
```

- Use an unused slug, a specific Web Chat operator id and a real, full Git commit. The profile admits
  one to ten seats, one to that many simultaneous turns, up to 1,000 turns, 10,080 minutes and
  100 million reported tokens. Set lower limits for trials. The host also enforces its normal
  background and global capacity gates.
- Supply project guidance in `projects.d/field.md`. The workspace requires `webRoom: false`, has
  no ordinary private chat, and refuses generic integrations, repository credentials, hooks and
  other chat bindings. Use a separate slug for work with a different permission model.
- Prepare an image with Linux `useradd`, `setpriv`, `findmnt`, GNU core utilities, Git, both CLIs
  on the system PATH, project prerequisites and optional browsers. Verify these as a regular user.
  The image and bind mounts apply at container creation. Keep an existing project's data safe
  when changing its configuration.
- On the Docker host put a clean checkout in `input/repo`, including a self-contained `.git` and
  no remotes, hooks, local secrets, neighbouring worktrees or linked object stores. A shallow clone
  of a reviewed commit with credentials removed is sufficient. Verify the tree before mounting the
  whole input read-only. Each seat receives a writable copy owned by a different user, with a private
  home, temporary directory and provider state. A host turn never runs Git operations on a peer's
  edited checkout. Use the reviewed input again for a new version.
- Each optional check is an executable regular file in `input/checks/<name>`. The operator controls
  its content, reviewed source, lock, network reach and dependencies. Keep it immutable during a run.
  Use an absolute trusted working directory. Reject concurrent use outside the board with a lock in
  the script. It runs with the sandbox's administrative rights, with no supplied arguments. Only the
  exit status returns. The script must never evaluate untrusted files, follow links into member homes,
  or interpret a board message. A pass attests to that script against the operator-prepared input.
  Changes in a member's working copy need their own review before promotion to trusted input.
- For Docker-in-Docker explicitly set `sandbox.dind` to true with a suitable image and runtime. Keep
  the outer Docker socket outside the project. Any protected test credential goes in a read-only
  file under `/root/aven-private/` accessible to a fixed script. Members request the check instead of
  receiving the credential. Verify private paths and socket permissions before allowing work.
  [Docker describes the powers of privileged containers](https://docs.docker.com/reference/cli/docker/container/run/#privileged).
  Treat the whole sandbox as one trust domain. For mutually untrusted actors, separate capabilities,
  differently scoped credentials or strict blind review, provision independent environments.
  A shared checkout policy and separate Unix accounts cannot guarantee adversarial isolation.

## Reach it from a second node

Follow [Personal nodes](web.md#personal-nodes) to confirm the same operator and both node keys.
Set the project's `organisation` to that context. Give the exact person `open project:field`
on the holder. A rule for nodes or a group is insufficient. Use separate, mode-0600
`ensemble-access.json` files in the installation directories of both nodes, following the direct
owner grant shape. Use `driver` set to `sandbox`, the project slug for both `project` and `via`,
an absolute expiry in epoch milliseconds, the opposite node and key, and the proper `role` at each
end. The `owner` block binds the organisation key, person, two assignment generations and that end's
confirmed web user. The existing `personal-access.json` keeps its own scope.

Local path `/ensemble/field`. Remote path `/ensemble/desk/field` when the holder is called
`desk`. The browser makes authenticated requests to its own Web Chat origin. The viewer carries
them over the existing sealed link. A boot probe checks access without reading the ledger. Revoke
by removing the holder grant or person rule. This blocks future requests. The existing bounded
run belongs to the holder and can continue if a viewer goes away. Stop the run separately when
withdrawing execution authority.

## Execution and recovery

The native Claude Code process uses stream JSON, the message ledger and a resumable session.
Codex uses a persistent app-server thread. The same host scheduler handles both. It records
intent and native turn coordinates before sending, adopts an in-flight turn by id on restart
and quarantines an unverified outcome. It never interprets provider prose as evidence of completion.
The host supplies the member identity and exposes only the ensemble coordination tools.

- `post`, `board`, `invite`, `object`, `claim` and `release` coordinate primary peers. One
  short lowercase resource per holder, FIFO queue, ten-minute lease. A live or uncertain operation
  retains its claim past expiry. Idle claims can expire. These are cooperative locks. Privileged
  scripts have a separate admission gate.
- `submit` requires evidence. `checkpoint` supplies new evidence and the next step for automatic
  continuation. `ask`, `wait` and `check` yield. A timer or mail can wake an eligible member.
  Two consecutive replies without a disposition require intervention. Quota recovery uses an
  observed reset only when the failed turn had no observed execution. Otherwise inspect it first.
- Check approval binds one request on the current goal. It expires in at most sixty seconds and
  is checked after sandbox preparation. A lost receipt blocks new checks until the human reconciles
  it. A stopped service cannot declare an external operation finished.
- Time and reported usage gate admission. A running turn may overshoot a token limit. Usage includes
  cache reads and creation. A provider can omit price or usage. Partial prices are not total costs.
  Aven counts provider activity without retaining raw commands or hidden reasoning on the board.
  It scrubs submitted text using the normal secret detectors. Keep sensitive data out of prompts.
- The SQLite ledger in `data/ensembles/board.sqlite` under the installation directory stores ordered
  events, snapshots and command receipts. Keep this directory private. Back up the database with
  SQLite's backup procedure or with the service stopped and its WAL files together. Keep the owner
  bindings with it. Run a single holder process. A change to the profile or prompt suspends new work.
  Restore the pinned configuration or end the run safely before changing it.

To roll back, stop intake and drain checks. Reconcile ambiguous outcomes, close the run, remove
the dedicated grants and project, and return to the earlier image. Preserve the journal and
sandboxes. No existing chat project needs a migration.

## Qualifying a brief

Start with read-only, falsifiable claims. Freeze a revision, compare a solo pass with a team on
the same question, and verify observations independently. Record wall time, queue time, tokens,
human interventions, corrections and unsupported claims. Add a seat only for an uncovered commitment.
A clean review can improve the quality of a test even when the group takes longer. Configure an
external policy checker and a separately authorised write path before any live release workflow.
This workspace has no merge, production, unrestricted Docker or external reporting adapter.
