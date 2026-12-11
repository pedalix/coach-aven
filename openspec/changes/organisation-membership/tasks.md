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
      installation that holds the same name [provides: who.directory]
- 4.3 and 4.4 (the hub's `/signin` page and its frame) were dropped on 2026-12-11, before any of it was built:
      the code comes back at the node's own addresses (D5), and a node without a browser joins in its web chat
      (section 9)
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
- [ ] 5.5 A sign-in for a chat identity, given the e-mail the chat reports for it (the state tied to it, ten minutes,
      one use; the proof kept under its digest only when its e-mail equals the reported one, lower-cased, otherwise
      nothing kept and one sentence that names no address; no e-mail, no address) and `signOut(org, for)`, which
      deletes the file and its refresh token → tests in `src/org/node.test.ts`: Mira completing Sam's address
      leaves nothing; a difference of case matches [provides: who.sign-in]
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

- [ ] 7.1 `emailOf(person)` on `ChatDriver` (`src/chat/driver.ts`): the web session's e-mail under `WEB_AUTH=oidc`;
      under `link` and `none` none, and the driver says that its chat has one local person; Slack's `users.info`
      `profile.email` (a Web API method the driver does not call today: added to `SlackApi`, the twin and the
      recorded calls; `users:read.email` is already in `DEFAULT_BOT_SCOPES`), `missing_scope` answered as none
      with a sentence that names the scope and the reinstall; the `email` of the Teams roster member (a field the
      driver does not read today, not tried on a tenant) → tests with each driver's twin; called only on a node
      that holds an organisation, so the recorded snapshots stay as they are
- [ ] 7.2 `src/org/chat.ts` (pure: the grammar of `login <org>` and `logout <org>` and their answers) wired in
      `src/chat/core/commands.ts`, only on a node that holds an organisation: the address to the person alone,
      refused without an e-mail with its sentence, the sentence for a node that has not joined, a node without a
      web chat (no address for the code) and a chat with one local person told that the node's operator signs the
      node in, `logout` deleting only the
      person's own sign-in → `src/org/chat.test.ts`, story tests `joinNeedsTheOperatorTest` (the chat joins
      nothing) and `leaveNeedsTheOperatorTest` (nor leaves); on a node that holds none both verbs are unknown, as
      today
- [x] 7.3 The machine's own chat: where the driver says its chat has one local person, that person's asks carry the
      proof of the one command-line sign-in, and of none when nobody or several signed in there → tests in
      `src/org/node.test.ts`: one, none, two
- [ ] 7.4 The Home tab (`homeBlocks`, `src/chat/slack/blocks.ts`): the two verbs and the node's organisations, only
      on a node that holds one → `src/chat/slack/blocks.test.ts`; the recorded snapshots unchanged on a node that
      holds none
- [ ] 7.5 `src/chat/teams/teamshome.ts` and `src/chat/web/webhome.ts`: the same two verbs →
      `src/chat/teams/teamshome.test.ts` and `src/chat/web/webhome.test.ts`, which fail when a Slack Home verb is
      missing
- [ ] 7.6 `docs/commands.md`: both verbs, with a fictional example → the example's grammar parses in
      `src/org/chat.test.ts`

## 8. Rollout

- [x] 8.1 `docs/rollout.md`: the ledger row (bot bucket 2, off unless the node holds an organisation, joining
      needs `RULES=1`; hub bucket 2; to watch: renewals, lapses, refused proofs by reason)
- [ ] 8.2 A test that a start and a reload without `orgs.json` read no new file and leave every recorded snapshot as
      it was; `npm run typecheck`, `npm test`, `cd hub && npm test` and `openspec validate organisation-membership
      --strict` pass
- [ ] 8.3 Canary on one node with a test organisation on a test provider: a join, a chat sign-in, a
      second node verifying both, a renewal (the refreshed token carries the first's `auth_time`), a disabled
      account lapsing within `signInHours`, `aven logout` → findings fixed before the next stage
      [needs: ask.cli (node-login 1.5), ask.peers (node-login 4.4)]

## 9. The web chat joins and signs the node in (2026-12-11, D14)

- [ ] 9.1 `src/org/node.ts`: a `Source` form for an entry already shown (`{ entry, from }`), and a `Redirect`
      whose `receive` resolves when its owner hands it the answer for its state; `where('cli')` reads "by the
      node's operator" → `src/org/node.test.ts`: a join from a shown entry pins exactly that entry when the
      directory serves another one meanwhile; an answer for another state keeps the sign-in waiting; ten minutes
      end it; `join` and `signIn` over `loopback()` unchanged
- [ ] 9.2 `src/org/webjoin.ts`, with no HTTP in it: the sign-ins one web chat waits for (who started, which
      organisation, until when), `offer(person, name)` → the entry to show and the return address, `confirm` →
      the provider's address, `again(person, org)` for a held organisation, `answer(person, query)` → what
      happened, in one sentence → `src/org/webjoin.test.ts` with the fake provider (`src/fixtures/org/`), by the scenarios'
      names: *A server without a browser*, *The entry confirmed is the entry pinned*, *A forwarded address*
      (another person; nobody), *Too late* (the clock; a new instance, as after a restart), *The same answer
      twice*, *A sign-in that could not be renewed*, *Not a second join*, *The operator's address in the
      organisation is another one*, *A node on no hub*
- [ ] 9.3 `src/chat/web/server.ts`: `GET /signin` behind the session gate, handing the query and the session's
      person to 9.2 and going on to Home with its sentence; the two starts as dialog submissions (`/dialog`), for
      operators only; `src/chat/web/app.ts` hands the server the node's part (the installation directory, the
      hub's address, the signing key, `isOperator`, the notice that makes the bot read its contexts again) only
      under `RULES=1` → `src/chat/web/server.test.ts`: without a session the query is not read; *Nobody but an
      operator* (no button, the hand-made request refused with its sentence); *Rules are off* (`/signin` answers
      as an unknown page, and every recorded page is byte-identical)
- [ ] 9.4 `src/chat/views.ts` and `src/chat/web/webviews.ts`: the dialog "Add organisation", the confirmation
      (fields, id, source, the address to list at the provider) and the result line → golden entries in
      `src/fixtures/chat/web/views.json`; `src/chat/web/webhome.ts` names the button for operators
- [ ] 9.5 After a join or a sign-in made in the chat the bot reads its contexts again and lists itself at its next
      frame, as after the command line's notice (`src/plane.ts`) → `src/plane.test.ts`: the listing follows a
      join from the chat without a restart
- [ ] 9.6 `/aven login <org>` asked in Slack or Teams by an operator of a node that has not joined answers with
      the two places (7.2's sentence) → `src/org/chat.test.ts`, story test `joinNeedsTheOperatorTest`
- [ ] 9.7 `docs/hub.md` and `docs/runtime-config.md` (*The provider's side*: the loopback address once, each web
      chat's `<base>/signin`; no sign-in page), `docs/web.md` (the two buttons and who sees them),
      `docs/quickstart.md` ("Going on: join an organisation": in the chat) → `src/doclinks.test.ts`
- [ ] 9.8 Canary on a container node with a test organisation: a join from its web chat on a phone; the
      provider's address forwarded to a second person completes nothing; the sign-in file removed, then "Sign in
      again"; `aven status` and the navigation agree

## Workflow follow-up

- Archive the change into `openspec/specs/organisation/` after the merge.
- A follow-up, its own change when asked for: contexts and sign-ins in block 1's inventory.
