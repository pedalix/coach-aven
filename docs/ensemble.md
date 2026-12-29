# A team in Web Chat

An operator sets an outcome and reviews the evidence. Claude Code and Codex peers can divide the work,
request another pair of eyes and continue after a question. Web Chat is the only door to this workspace.
The node that owns the project schedules the work and keeps the ledger. A second personal device can
operate the same board over the node link.

## Using the workspace

1. Open the project in Web Chat. Set a small goal with a verifiable result, scope and prohibitions.
   Select **Starting members**. Even one primary can recruit within the profile. A reader needs its
   designated primary. Choose an optional USD allowance and any individual local checks you wish to
   authorise once. All check permissions start unchecked.
2. **Board** shows the discussion. Each contribution names its author and provider. A session reply
   can repeat a submitted result. A reply is ordinary conversation and does not settle a commitment.
   The viewing node formats Markdown, including in history. Search and export use the original text.
   Select **All activity** for claims, deliveries, receipts, steps,
   continuations, check outcomes and usage. Search the loaded history or filter by participant.
   Direct mail reaches a member at a turn boundary. The group recipient excludes independent readers.
3. **Team** shows roles, commitments, queues and progress. Anyone can suggest a different plan in a
   message. A peer can recruit for a distinct commitment. A new independent reader must use the other
   provider family. The service withholds peer discussion and retained notes from that reader.
   An operator can still address the reader directly. Keep that input neutral.
4. **Review** shows questions and checks while work is in progress. Take a question, give an answer,
   or take an observation on yourself and record it later. **Approve once** authorises one script
   against the pinned input. A message never grants permission.
5. On completion, review one conclusion, its author, disagreements, gaps, next action and check receipts.
   The summary explains what happened in everyday language. Select a contributor under **Based on**
   to read their observation and supporting excerpt, or expand **Original evidence** to audit
   individual submissions. **Accept and finish** records
   the operator's decision. **Request changes** sends one correction to the first primary,
   preserving the previous evidence in history. **Save report** includes the details.
   **Close incomplete** or **Decline and close** ends the run without accepting it.
   To keep a finished report without a verdict, open **New run**. Inspect the previous goal
   and submit **Archive previous and start**. The report stays in **History** and both changes
   commit together. Merely opening the form has no effect. If a submission fails validation, or
   the previous report has changed, it stays open. A completed review can still be accepted
   after a profile change. It cannot dispatch more work or save a pin under the new rules.
6. **Pause** closes admission and lets live turns reach a boundary. With the team quiet, **Revise
   goal** starts a new version on confirmation. All commitments reopen with fresh sessions, working
   copies and queues. Previous submissions and requests stay in history. Resume explicitly.
7. **Stop** interrupts model turns and cancels unused approvals. A member hold survives a team restart.
   A check already dispatched runs to completion. When the outcome is uncertain, inspect the process
   and affected resource first. Record the observed outcome or confirm an idle member. Repeating an
   action blindly can duplicate an effect.

### How to read the conclusion

One submission is labelled unverified. When a team has finished and no request, claim or hold remains,
the holder can spend **one more turn** on a fresh evidence review. It prefers a member who submitted
an independent reading. Otherwise it labels the result as a team synthesis. The fresh session has a
separate account, no exchange group and a single board capability, `report`. The original provider
thread stays separate. The reviewer must cite each current submission and distinguish evidence from
assumptions. The assessment is a model judgement on submitted material. It cannot certify external
effects, run a privileged check or accept a result.

An interrupted or missing report never starts a retry loop. **Review evidence** can request a new
attempt if budget remains. An operator can also **Write a summary** from the evidence or close with
a partial report. Opening a legacy board alone never buys a new synthesis. A replacement submission,
a changed assignment or a new check invalidates the previous assessment.

### Time, cost and memory

- The configured duration is the initial wall-clock window, including waiting for the operator.
  Near the deadline the holder signals a handover on the board, in new prompts and in ongoing
  coordination tool replies. A member can request time with progress, the remaining task and a reason.
  At expiry, the holder blocks new work, interrupts active turns and presents the latest evidence,
  remaining commitments, requests and any uncertainty. No extra inference is needed. A member that
  never reached a checkpoint can leave only its assignment and the recorded activity.
- **Extend time** adds 1–10,080 minutes to the later of now and the current deadline. One extension
  covers outstanding time requests. It keeps existing stops, uncertainty, token, turn and USD budgets
  and cancels unused check approvals. It never repeats a dispatched operation. Finished work can be
  accepted after expiry. Returning expired work for changes requests extra time explicitly.
- **Usage and limits** separates the CLI's per-turn price, a dated estimate based on
  [standard text rates](https://developers.openai.com/api/docs/pricing) and missing coverage.
  The Codex journal records the model, uncached input, cache reads and output separately, including in
  ordinary projects. For a turn spanning multiple model calls, the total can only bound potential
  long-context pricing. The optional USD threshold uses the upper estimate and blocks new admission
  when a price is missing. Concurrent turns may overshoot. Subscription equivalents exclude subscription
  fees and infrastructure. Older records can use the configured model as an explicit assumption only
  if per-member journal keys, distinct turn ids, token totals and reported cost match the snapshot.
- **Project memory** holds up to twelve operator-pinned decisions of 800 characters each per project
  and owner. Pin a note during a run or opt in when accepting. Both providers receive the same notes,
  including source run, event, assignment version and revision, on future primary turns. Remove a note
  to stop future injection. Earlier contexts and the audit log remain. Pins cannot authorise work.
- **Learned project notes** flow through the [existing Brain](memory.md#web-team-projects).
  Claude Code and Codex share them on primary turns. Only the operator can pin a decision.
  Independent readers and the evidence reviewer stay outside that exchange. Each CLI's
  private transcript is backed up for native resume, separate from the notes.
  Open **Brain** to read the current shared copy, including the index. Selecting a topic
  retrieves just that version. A later edit requires returning to the list. When the index
  and use log agree with the file, the reader shows the change time and the member who
  last edited it. This view cannot fetch a transcript or open a checkout.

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
    "checks": ["browser"],
    "localChecks": ["browser"]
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
- Prepare an image with Linux `useradd`, `groupadd`, `getent`, `setpriv`, `findmnt`, GNU core utilities, Git, both CLIs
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
- Optional `localChecks` is a subset of `checks`. List only local, operator-reviewed, immutable scripts.
  Do not list external operations or scripts that touch protected data. The start form can grant one
  use per selected name on the pinned revision. Each permission binds the first eligible member
  request and uses the ordinary sixty-second launch gate. Checks serialize. Unused permissions expire
  on a pause, stop, extension, revision, uncertain check result or completion. Revoke them in Review.
- For Docker-in-Docker explicitly set `sandbox.dind` to true with a suitable image and runtime. Keep
  the outer Docker socket outside the project. Any protected test credential goes in a read-only
  file under `/root/aven-private/` accessible to a fixed script. Members request the check instead of
  receiving the credential. Verify private paths and socket permissions before allowing work.
  [Docker describes the powers of privileged containers](https://docs.docker.com/reference/cli/docker/container/run/#privileged).
  Treat the whole sandbox as one trust domain. For mutually untrusted actors, separate capabilities,
  differently scoped credentials or strict blind review, provision independent environments.
  A shared checkout policy and separate Unix accounts cannot guarantee adversarial isolation.

### Prepare an editable assignment

The holder may place `data/ensembles/<slug>.brief.json` beside its ledger. Keep it private.
Use the same slug, the full input SHA, and the project owner digest from `operatorKey(project)`
in `src/ensemble/model.ts`. Compute it on the holder from the loaded project. It is the SHA-256
of `JSON.stringify([project.ensemble.operator, project.organisation])`. For example, replace the
two placeholders below with those values.

```json
{
  "project": "field",
  "revision": "<40 lowercase hex digits>",
  "owner": "<64 lowercase hex digits>",
  "title": "Field survey",
  "goal": "Find the missing observations and describe how to reproduce them.",
  "starters": ["one"]
}
```

Reload the holder's project configuration after editing the file. The title and goal have
limits of 120 and 6,000 characters. Select existing members and include the assigned author
of any blind reader. A missing, malformed, mismatched or sensitive draft leaves a blank form.
The operator can edit the goal and team or restore the prepared selection. Only submission
starts a run. Advance permissions and a spending threshold are separate choices.
If the setup changes while the form is open, the operator can review the new defaults.
The Web tab retains an edited goal and spending threshold and clears advance permissions.
An updated report requires going back to review it before opening a new launch form.

### Explain a script to an operator

The holder can supply plain text labels in `data/ensembles/<slug>.checks.json` beside its ledger.
Use the prepared revision and an existing script name. For example, a check that requests a local page
can have the following description.

```json
{
  "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "checks": {
    "preview": {
      "title": "Local preview",
      "action": "Start the example site and request its home page.",
      "success": "The example home page responded.",
      "scope": "This checks the prepared version only. The new form still needs a test."
    }
  }
}
```

Reload the registry or restart the holder after editing. Only the title (up to 100 characters)
and the three descriptions (up to 280 characters each) are shown. Labels do not grant permission or
change the journal. **Review** distinguishes the requesting member, the script Aven actually ran,
its scope and the recorded outcome. A failed or uncertain check never receives the success text.
With missing labels or a different revision, the viewer just explains the recorded exit status.
Keep old descriptions for retired scripts if the input revision is unchanged. History can
still explain an earlier receipt. Only the current profile supplies checks for a new run.

## Passing local work between primary members

Agree on branches, ownership, test windows and integration by message. Use a named claim while a
shared resource is in use. Where the assignment allows local edits, each primary can commit in its
own checkout, then export a bundle into its private drop in the run's shared exchange.

```bash
git bundle create "$AVEN_EXCHANGE/$USER/change.bundle" HEAD "^$base"
chmod 640 "$AVEN_EXCHANGE/$USER/change.bundle"
git rev-parse HEAD
```

Here `base` is the pinned SHA. Post the relative bundle path, SHA, base and evidence. A peer can
inspect the received commit locally without giving the sender write access to the recipient's checkout.

```bash
git bundle verify "$AVEN_EXCHANGE/$sender/change.bundle"
git fetch "$AVEN_EXCHANGE/$sender/change.bundle" HEAD
test "$(git rev-parse FETCH_HEAD)" = "$expected" && git diff "$base" FETCH_HEAD
```

Treat the bundle as untrusted. Verify the SHA and review the diff before using it. Other versions,
blind readers and review sessions have no exchange group. The holder never runs Git hooks, merges
or trusted scripts from a member's working tree. Existing repository policy and credentials are
unchanged.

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
  continuation. `ask`, `more`, `wait` and `check` yield. A timer or mail can wake an eligible member.
  Two consecutive replies without a disposition require intervention. A mechanical observer on the
  holder compares the last six checkpoint observations after folding case and whitespace. It nudges
  once on repetition and holds a member that repeats again. It cannot judge the validity of a claim.
  Quota recovery uses an observed reset only when the failed turn had no observed execution.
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

Start with read-only, falsifiable claims. Freeze a revision, let the starting team recruit when it
finds a gap and verify the resulting recommendation against the brief. Track unsupported claims, missed
conditions, material disagreements, evidence quality and human corrections alongside cost and time.
The number of members that agree is not a quality metric. Run a small local branch handoff and
test the resulting commit in a suitable unprivileged environment before considering external work.
This workspace has no merge, production, unrestricted Docker or external reporting adapter.
