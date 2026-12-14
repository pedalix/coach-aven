> **Closed 2026-12-14.** Built. 8.3, the canary, was not ticked: six organisations were created and their nodes joined and met on 2026-12-12 and 2026-12-13. No organisation names a provider yet, so a person's sign-in at a provider has run in tests only.

## 1. The entry

- [x] 1.1 `src/org/entry.ts`: the entry type and `parseOrgEntry` (exactly the six fields, the two defaults, the
      ten words of the rules' text form refused as names, one sentence that names a missing, unknown or bad field),
      with no `node:` import so that the hub can use it → `src/org/entry.test.ts` over the requirements' scenarios,
      and a case in `src/messaging/imports.test.ts` that `entry.ts` imports nothing from `node:`
- [x] 1.2 `orgId(entry)` beside it: the hash of the whole entry, defaults filled in, unpadded base64url, through the
      global `crypto.subtle`, which Node and the Worker both have → tests: a fixed vector; changing any one of the
      six fields changes the id; a default left out and the same default written give one id; an entry from a
      directory and the same entry from a file give one [provides: who.entry]

## 2. The proof and its verification (pure)

- [x] 2.1 `src/org/proof.ts`: `commitment(orgId, signingKey, salt)` and the proof's shape
      `{v, org, salt, first, newest?}` with its parser → `src/org/proof.test.ts`: a fixed vector; changing any one
      input changes the nonce
- [x] 2.2 `verifyProof(proof, {entry, keys, presenterKey, now})`: the exact issuer, the audience and `azp`, one
      subject and one `auth_time` in both tokens, the first token's `auth_time` at most five minutes before its
      `iat`, RS256 and ES256 through `node:crypto`, `none` and HMAC refused, the nonce recomputed, the age from the
      newest `iat`, five minutes of skew → tests with keys made in the test, one per refusal (a token without
      `auth_time`, an old `auth_time`, the token of a later sign-in behind an earlier first token), and story tests
      `forgeryTest`, `removalWaitsTest`, `phishedSignInTest` (another node presents the proof) and `lyingHubTest`
      (a proof of another provider refused where the real one is pinned)
- [x] 2.3 The person and the groups: the verified e-mail lower-cased, `email_verified: false` and a missing e-mail
      refused, the entry's groups claim as an array, an overage refused with its sentence, a missing claim as no
      groups → tests with claims shaped like Cognito's, Entra's and Okta's, fictional values only
- [x] 2.4 What a verified proof says: its node a member node until the proof ends; its person a member, in the
      proof's groups and whatever those are, for the ask that carried it and no longer; nothing in an organisation
      without a pin; two contexts with one issuer kept apart → story tests `newMachineTest` (its first two steps),
      `chatSignInTest` (a person on the node itself) and `shareNeedsHerSignInTest`; an ask without a proof finds
      no person, though one was verified a moment before
- [x] 2.5 `src/org/keys.ts`: discovery under the pinned issuer with the exact-issuer check, keys by id read again
      hourly and at most once per five minutes on an unknown id, the last keys for up to a day while the provider
      cannot be reached, `fetch` and the clock injected → `src/org/keys.test.ts`: a rotation, twenty made-up key ids
      in a minute causing one read, a discovery document for another issuer, an outage [provides: who.verify]

## 3. One OIDC round trip

- [x] 3.1 Move `src/chat/web/oidc.ts` to `src/oidc.ts`; the web chat imports it from there and
      `src/chat/imports.test.ts` names the new path → the web chat's tests pass unchanged
- [x] 3.2 `src/oidc.ts`: a public client without a secret, a nonce, redirect and scopes given by the caller, the ID
      token and the refresh token returned, and a refresh call → `src/oidc.test.ts` against a fake provider; the
      web chat's calls and its recorded behaviour unchanged

## 4. The hub

- [x] 4.1 `hub/src/config.ts`: the optional `orgs` key, each value through `parseOrgEntry`, a bad entry making
      the configuration invalid → `hub/test/hub.test.ts`: every existing configuration in the tests parses as
      before; a bad entry fails `/health`
- [x] 4.2 `hub/src/index.ts`: `GET /orgs/<name>` answered by the Worker from the configuration without waking the
      object, 404 with one body otherwise and for `/orgs/` → tests for a known name, an unknown one, and an
      installation that holds the same name
- [x] 4.3 `/signin`: the question, answered by the Worker alone (the installation the state names, escaped, and one
      form with the page's own confirmation field); a confirmed request passed to the object: `{t: "signin", state,
      code | error}` on that installation's live connection, no code stored or logged, one page with
      `Referrer-Policy: no-referrer` for every confirmed request → tests: a connected node, a node not connected and
      a malformed state get the same page; a request without the confirmation field, a provider's posted answer
      among them, gets the question and wakes no object; no log line carries the code
- [x] 4.4 `src/messaging/protocol.ts` and `src/messaging/hubclient.ts`: parse the frame and hand it to the waiting
      sign-in; drop a state the node did not issue → `src/messaging/protocol.test.ts`,
      `src/messaging/hubclient.test.ts`; a bot with no sign-in waiting ignores the frame
- [x] 4.5 `docs/hub.md`: the directory (the `orgs` key, the read, who writes it, what a newcomer trusts it for and
      what not), the sign-in page, and that nothing new is kept at rest → the documented `HUB_CONFIG` example
      parses in `hub/test/hub.test.ts`

## 5. The sign-in

- [x] 5.1 `src/org/node.ts`: begin (PKCE verifier, state, salt, nonce, `prompt=login` and `max_age=0`, the address
      with `offline_access` only where discovery lists it) and complete (the exchange, then `verifyProof` with the
      node's own key) → `src/org/node.test.ts` with a fake provider; a token with another nonce, and one whose
      `auth_time` is an hour old or missing, leave nothing behind and say why
- [x] 5.2 The loopback listener on the documented fixed port, open only while a sign-in waits, ten minutes, one use →
      tests: a second request and a late one are refused
- [x] 5.3 Sign-in files `signins/<org>/<digest>.json` in the installation directory (the digest over the command
      line and the proven e-mail, or over a chat identity): directory 0700, file 0600, temporary file and rename;
      logs carry a fingerprint, never a token → tests: the modes; two people at the command line keep two files; a
      marker token absent from every log line; `deploy.sh runtime-files` names neither `signins/` nor `orgs.json`,
      and `infra/deploy/ops.example/.gitignore` names both
- [x] 5.4 Renewal at half the lifetime, for as long as the provider answers, keeping the first and the newest token,
      with no clock of its own; a renewed token kept only with the first's `auth_time`; a refused refresh ends
      renewing; an unreachable provider retried with a growing delay; for a command-line sign-in, `alertOps` when
      an hour is left and at the lapse (a log line where no alert channel is set), and `signInsOf(org)` with each
      sign-in's end, for block 4's `aven status` → tests with a fake clock and provider, a sign-in renewed for as
      long as the fake provider answers (R2), and story test `removalNoNewSignInTest`
- [x] 5.5 A sign-in for a chat identity (the state tied to it, ten minutes, one use; the proof kept under its digest
      whatever account it names, a later one in place of an earlier; the sentence that tells the person who they
      are, and until when) and `signOut(org, for)`, which deletes the file and its refresh token → tests in
      `src/org/node.test.ts`: Sam signs in under another address than his chat's; Mira completing Sam's address is
      kept for Sam and named in his sentence and in the log line; a second sign-in takes the first's place; a late
      code and a repeated one change nothing [provides: who.sign-in]
- [x] 5.6 `proofFor(org, person?)`: the proof an envelope carries, of the person it names when they are signed in
      on this node, otherwise of any sign-in in force there → tests: Sam's ask carries Sam's proof; a routine's ask
      carries some proof and names nobody; after Sam's `signOut` his asks carry none of his
- [x] 5.7 `docs/security.md`: `orgs.json` and the sign-in files in the *Retention* table; among the accepted risks,
      R2 with renewal and how an organisation bounds it at its provider, and R4 resting on the provider's refusal
      of a refresh → read against `src/org/node.ts`

## 6. Contexts

- [x] 6.1 `orgs.json` in the installation directory: written only by the command line, at join and at leave; read
      by the bot at start, at `/aven reload` and through `readContexts()`, which block 4's command line asks for
      after either; with `RULES` off the bot counts none and says so once → tests in `src/org/node.test.ts`: no
      file means no context, and then nothing new is read, offered or drawn; a bad file fails the load and names
      it; `join` refuses while `RULES` is off, before a browser opens; rules off later, then on again
- [x] 6.2 `join(source, redirect)`, with no bot running: a directory or a file, the entry's six fields and its id
      shown with where it came from, a held organisation refused with its pinned issuer named, then the sign-in
      file and the pin with its time, in that order; no rule written → story tests `pinnedOnceTest`, `rejoinTest`,
      `directLoginTest` and `lyingHubTest`'s first step (a newcomer is shown, and pins, what the directory says)
- [x] 6.3 `leave(org)`, with no bot running, for the node's own operator only: the sign-ins, then the pin; a rerun
      after a stop completes; a later join pins a new time → tests in `src/org/node.test.ts` and story test
      `leaveNeedsTheOperatorTest` (the rules' side of leaving is `session-authority`'s, with
      `leaveTakesItsRulesTest`)
- [x] 6.4 `src/projects.ts`: the `organisation` field (one valid name, a list refused); a project of an organisation
      not joined named once in the boot log; a configuration without the field loads exactly as today →
      `src/projects.test.ts` [provides: who.context]
- [x] 6.5 `docs/runtime-config.md`: `orgs.json` and `signins/` (the node's own state: not in the ops overlay, not
      exported, so a rebuilt box joins again), the project field, and the provider's side as one table (a
      dedicated public client, the two redirect addresses, the groups claim and `auth_time` for Cognito, Entra,
      Okta, Keycloak and Auth0, and why Google is not among them) → the documented entry parses in
      `src/org/entry.test.ts`

## 7. The chat

- 7.1 (`emailOf(person)` on the chat drivers) was dropped on 2026-12-11 with D9's e-mail match: nothing is read
      from a chat's profile
- [x] 7.2 `src/org/chat.ts` (pure: the grammar of `login <org>` and `logout <org>` and their answers) wired in
      `src/chat/core/commands.ts`, only on a node that holds an organisation: the address to the person alone, the
      sentence that tells them who they are once the code came back, the sentence for a node that has not joined
      (one of its operators joins, at its command line or in its web chat), for a node on no hub (a sign-in from
      a chat needs one) and for an organisation whose entry names no provider (nobody signs in there), `logout`
      deleting only the person's own sign-in → `src/org/chat.test.ts`, story tests
      `joinNeedsTheOperatorTest` (Slack and Teams join nothing) and `leaveNeedsTheOperatorTest` (nor does any chat
      leave); on a node that holds none both verbs are unknown, as today
- [x] 7.3 The machine's own chat: where the driver says its chat has one local person, that person's asks carry the
      proof of the one command-line sign-in, and of none when nobody or several signed in there → tests in
      `src/org/node.test.ts`: one, none, two
- [x] 7.4 The Home tab (`homeBlocks`, `src/chat/slack/blocks.ts`): the two verbs and the node's organisations, only
      on a node that holds one → `src/chat/slack/blocks.test.ts`; the recorded snapshots unchanged on a node that
      holds none
- [x] 7.5 `src/chat/teams/teamshome.ts` and `src/chat/web/webhome.ts`: the same two verbs →
      `src/chat/teams/teamshome.test.ts` and `src/chat/web/webhome.test.ts`, which fail when a Slack Home verb is
      missing
- [x] 7.6 `docs/commands.md`: both verbs, with a fictional example → the example's grammar parses in
      `src/org/chat.test.ts`

## 8. Rollout

- [x] 8.1 `docs/rollout.md`: the ledger row (bot bucket 2, off unless the node holds an organisation, joining
      needs `RULES=1`; hub bucket 2; to watch: renewals, lapses, refused proofs by reason)
- [x] 8.2 A test that a start and a reload without `orgs.json` read no new file and leave every recorded snapshot as
      it was; `npm run typecheck`, `npm test`, `cd hub && npm test` and `openspec validate organisation-membership
      --strict` pass
- [ ] 8.3 Canary of design.md (Migration Plan, step 3) with a test organisation: `aven org create`; a second node, in
      a container, joining from its web chat on a phone; then a test provider named with `aven org provider`, the
      id, the admissions and the rules staying as they were; a sign-in at each, a chat sign-in, and a person who
      follows another's address meeting the hub page's question; each node verifying the other's admission and
      proofs; a renewal (the refreshed token carries the first's `auth_time`); a disabled account lapsing within
      `signInHours` while its node stays a member; a node removed, refused by an online member at once and by an
      offline one from its next introduction, then admitted and joining again; `aven org leave` refused where the
      key is kept; `aven status` and the navigation agreeing → findings fixed before the next stage
      [needs: ask.cli (node-login 1.5), ask.peers (node-login 4.4)]

## 9. Signing in from the web chat (2026-12-11, D13, D14)

- [x] 9.1 `src/org/node.ts`: a sign-in made in a chat with one local person kept where the command line's is, and
      `where('cli')` reading "on this machine" → `src/org/node.test.ts`: *Signing in from the local chat*; `signIn`
      over `loopback()` unchanged
- [x] 9.2 `src/chat/web/server.ts` and `src/chat/web/app.ts`: "Sign in" for the viewer, as a dialog submission
      (`/dialog`), only where the entry names a provider and the viewer holds no sign-in in force there →
      `src/chat/web/server.test.ts`: *Rules are off* (every recorded page is byte-identical); no "Sign in" in an
      organisation without a provider
- [x] 9.3 `/aven login <org>` asked in Slack or Teams by an operator of a node that has not joined answers with
      the two places (7.2's sentence) → `src/org/chat.test.ts`, story test `joinNeedsTheOperatorTest`

## 10. The organisation's key (replaces joining by a sign-in)

Decided on 2026-12-11 and 2026-12-12 (D12, D15 to D17). It replaces the results of 1.1 and 1.2 (the entry's six
fields and its hashed id), 4.1, 4.2 and 4.5 (the hub's directory), 5.6 (a proof of any sign-in for an ask that names
nobody), and 6.1, 6.2, 6.3 and 6.5 (joining by a sign-in, the entry file, the pin's `from` and `by`, leaving by `aven
logout`).

- [x] 10.1 The model first, `openspec/model/aven.qnt` and `stories.qnt`: `join` takes an admission made with the
      organisation's key, pins that key and loses `direct`, `hub.directory` and `hubRedirect`; the provider read
      from the newest entry a node holds; `accepts` counts a node from its admission until the entry the counting
      node holds names its key as removed; `create`, `admit`, `remove` and `provider` by the operator of the node
      that keeps the key; `leave` refused there while another node is admitted → the stories and the random runs of
      `openspec/model/README.md` pass; `directLoginTest` and `lyingHubTest`'s directory step removed;
      `newMachineTest` makes `vm` a member node with nobody signed in; stories for a new entry reaching an online
      member at once and an offline one at its next introduction, and for a provider named after the joins
- [x] 10.2 `src/org/entry.ts`: the fields `key`, `number`, `at`, `removed` (at most 256) and `sig`, the provider's all
      or none, one sentence naming the field, control characters refused as today; `orgId` and its hash removed, the
      id being `key` → `src/org/entry.test.ts`: *A complete entry*, *An entry without a provider*, *Half a provider*,
      *A misspelt field*, *An issuer without TLS*
- [x] 10.3 `src/org/admission.ts`, pure: the organisation's key; the entry's signed bytes, signature and verifier, and
      the choice of the newer of two entries; the node's code (print and parse); the admission's signed bytes, its
      token `{entry, name, key, at, sig}` and its verifier, for a sender's name and key under a pinned key and the
      entry held; Ed25519 through `node:crypto` → `src/org/admission.test.ts` with keys made in the test: fixed
      vectors; changing any one field of an entry breaks its signature (*A field changed after the signing*); *An
      older entry after a newer one*, *An entry the organisation did not sign*, an entry under another name; *Another
      node's admission*, *Another node's name*, *A signature made with another key*, *An admission of another
      organisation of the same name*, a key the entry names as removed [provides: who.admission]
- [x] 10.4 Node state: `orgs.json` per organisation `{key, entry, at, admission}`, without `from` and `by`;
      `org-keys/<name>.json`, file 0600, only on the node that created the organisation (the private key and the
      admissions made with it); every write a temporary file and a rename, the bot reading `orgs.json` again just
      before it keeps a newer entry → tests in `src/org/node.test.ts`: the modes; a stop before the pin leaves no
      context; `deploy.sh runtime-files` names neither `org-keys/` nor `orgs.json`, and
      `infra/deploy/ops.example/.gitignore` names `org-keys/`
- [x] 10.5 `src/org/node.ts`: `create(name)`, `admit(org, code)`, `join(admission)`, `remove(org, node)`,
      `setProvider(org, provider | none)`, `codeOf()`, and `leave(org)`, refused where the key is kept while another
      node is admitted and not removed, else the key file deleted with the pin; `join(source, redirect)` and joining
      through a sign-in removed → tests by the scenarios' names: *A new machine*, *A name already admitted with
      another key*, *Re-admitting a removed node*, *An admission changed on its way*, *Another key under a held name*,
      *Joining again after a removal*, *One removal too many*, *The node that keeps the key, while others are
      admitted*, *The last node leaves*, *The key file is lost*, and story tests `pinnedOnceTest` and `rejoinTest`
- [x] 10.6 `takeEntry(org, entry)`, for the entry an introduction or a refusal carries: kept when it is valid and
      newer; sign-ins made under another issuer or client deleted; sign-ins, renewals and `verifyProof` reading the
      entry held → tests in `src/org/node.test.ts`: *The provider changes*; a new `operators` or `signInHours` alone
      deletes no sign-in
- [x] 10.7 `proofFor(org, person)`: the proof of the person an ask names, or none; the proof of any sign-in for an
      ask that names nobody removed → tests in `src/org/node.test.ts`: a routine's ask carries no proof; Sam's ask
      carries Sam's
- [x] 10.8 The command line's functions behind `aven org create|admit|join|leave|remove|provider`, `aven login` and
      `aven logout`, whose verbs, sentences and tests in `src/aven.test.ts` are `node-login`'s: `signOut` of the
      sign-ins made on the machine itself, every account of them, a chat person's kept → `src/org/node.test.ts`:
      *Signing out is not leaving*, *Rules off* (`join` and `create` write nothing)
- [x] 10.9 The web chat's "Add organisation", for operators only, as dialog submissions (`/dialog`) in
      `src/chat/web/server.ts` and `src/chat/web/app.ts`: this node's code and an admission to paste, the entry and
      the organisation's id shown, `join` on confirmation; create by name; where a key is kept, admit (a code in,
      the name and key shown, the admission to copy) and remove; the node's part (the installation directory, the
      signing key, `isOperator`, the notice that makes the bot read its contexts again) handed to the server only
      under `RULES=1`; the sentences in `src/org/webjoin.ts`, with no HTTP in it → `src/org/webjoin.test.ts` and
      `src/chat/web/server.test.ts` by the scenarios' names: *A server without a browser*, *Creating an
      organisation in the chat*, *Admitting and removing in the chat*, *Nobody but an operator* (no button, the
      hand-made request refused with its sentence), *Rules are off*, *A node on no hub*
- [x] 10.10 `src/chat/views.ts` and `src/chat/web/webviews.ts`: the dialogs (paste an admission, create, admit,
      remove), the confirmation (the entry's fields and the organisation's id) and the result line → golden entries
      in `src/fixtures/chat/web/views.json`; `src/chat/web/webhome.ts` names "Add organisation" for operators
- [x] 10.11 After a join, a creation or a removal made in the web chat, the bot reads its contexts again without a
      restart, as after the command line's notice (`src/plane.ts`) → `src/plane.test.ts`: the listing follows a join
      from the chat; a removal in the chat makes the node introduce itself with the new entry
      [needs: ask.peers (node-login 4.4)]
- [x] 10.12 The directory goes: `orgs` out of `hub/src/config.ts`, `GET /orgs/<name>` out of `hub/src/index.ts`,
      the hub's import of `src/org/entry.ts` with them; on the node, the lookup by name, `--entry <file>` and the
      pin's `from` and `by` → `hub/test/hub.test.ts`: every existing configuration in the tests parses as before;
      `cd hub && npm test` and `npm test` pass
- [x] 10.13 What `aven status` reads from block 2's files, the bot running or not: per organisation its id, whether
      this node keeps its key, when it was admitted, the people signed in here where the entry names a provider;
      where the key is kept, every node admitted and every key removed; and this node's code → tests in
      `src/org/node.test.ts`: a node that keeps the key, a member node, an organisation without a provider
- [x] 10.14 A first token without `auth_time` (D2a): `src/org/proof.ts` accepts it alone and refuses a renewed token
      behind it; `src/org/node.ts` asks for no renewal and says so at the sign-in; `aven status` shows its end without
      the notice that a renewal failed → `src/org/proof.test.ts` and `src/org/node.test.ts`: *A provider that sends no
      `auth_time`*, a newest token with or without `auth_time` behind a first one without; the fake provider gains a
      switch for it
- [x] 10.15 Docs: `docs/runtime-config.md` (`orgs.json` and `org-keys/`, the node's own state, not exported, the
      key's backup the operator's matter; naming a provider with `aven org provider`, and the provider's side),
      `docs/hub.md` (no directory; the hub believed about nothing concerning an organisation), `docs/security.md`
      (*Retention*: `org-keys/`; among the accepted risks, the code and the admission compared by the two operators,
      a new entry that reaches an offline member late, one node keeping the key, disabling a person removing no
      node), `docs/web.md` and `docs/quickstart.md` ("Going on: join an organisation" with an admission), and the
      Home-tab lists (`homeBlocks`, `src/chat/teams/teamshome.ts`, `src/chat/web/webhome.ts`: where they name
      joining, the command line's `aven org join` and the web chat's "Add organisation") → `src/doclinks.test.ts`;
      the documented entries parse in `src/org/entry.test.ts`
- [x] 10.16 A node's own key or name changes, and the key is restored: `admit` refuses a key under a second name; `join`
      takes a new admission as well as a newer entry; `remove` takes an old key of the node that keeps the
      organisation's, never its present one; a key file without its pin is said so by every verb; `aven status` and the
      log name an admission that is not this node's any more → `src/org/orgs.test.ts`: *A node whose key changed comes
      back*, *Restoring the key*, *A key keeps its name*; `src/plane.test.ts`: *A node that does not know yet*
- [x] 10.17 A sign-in's end is counted by the entry in force (`src/org/node.ts`), and the bot looks at `orgs.json` once a
      minute (`src/plane.ts`) → `src/org/node.test.ts`: *The organisation shortens its sign-ins*; `src/plane.test.ts`:
      *A bot that missed the word*

## Workflow follow-up

- Archive the change into `openspec/specs/organisation/` after the merge.
- A follow-up, its own change when asked for: contexts and sign-ins in block 1's inventory.
