## Context

See `proposal.md` for why. Read in this worktree on 2026-12-10:

- **The node's key.** `orch hub keygen` writes an Ed25519 signing key and an X25519 encryption key to
  `HUB_KEY_PATH`, mode 0600 (`src/messaging/keygen.ts`). Every envelope a bot sends is signed with that key
  (`src/messaging/seal.ts`), so a receiver knows which key spoke.
- **The hub.** One Worker and one Durable Object. The Worker serves `/connect` and `/health` and nothing else
  (`hub/src/index.ts`). `HUB_CONFIG` is parsed strictly: an unknown key at any level admits nobody and fails
  `/health` (`hub/src/config.ts`). Names are claimed first come, or reserved by the configuration (`admit`,
  `hub/src/hub.ts`). There is no lookup and no list (`docs/hub.md`). Frames are additive: parsers ignore kinds and
  fields they do not know (`src/messaging/protocol.ts`).
- **Pins today.** Peers' public keys, pair by pair, in `hub.peers.json` beside `projects.config.json`
  (`src/messaging/peers.ts`), read at boot and at `/aven reload`, carried by `deploy.sh export` as an optional
  runtime file (`infra/deploy/deploy.sh`; `src/chat/teams/deploy.test.ts` checks the list).
- **OIDC today.** The web chat signs people in with authorization code and PKCE through `openid-client`, confined to
  `src/chat/web/oidc.ts` (`src/chat/imports.test.ts`). `identityOf` drops an e-mail marked unverified. No provider
  token is kept.
- **People.** A person is an identity per chat surface only; a node's operators are per surface (`src/operators.ts`).
  Notices to them go through `alertOps` (`src/chat/slack/blocks.ts`): a log line, and a post where the installation
  set an alert channel.
- **The identity study** (primary sources, read 2026-12-10). OpenPubkey binds a key through the `nonce`; it is Go
  only, and its commitment hashes Go's JSON of a map. RFC 8628 has no nonce; a nonce through the device grant is
  shown only in Keycloak's source and in opkssh's guide for Authelia, and Cognito has no device grant. Groups:
  Entra `groups` (object ids; over 200, the claim moves to `_claim_names`), Cognito `cognito:groups`, Okta `groups`
  once configured, Auth0 a namespaced claim set by an Action, Google none. No provider tells an offline verifier that an account was disabled. A rotated
  provider key fails the tokens it signed.

## Goals / Non-Goals

**Goals**

- One small proof format and one pure verifier, used for the proofs of a node's own sign-ins and of every other node's.
- Nothing on the hub that decides: it stores entries its operator wrote and hands one code to one connection.
- Today's behaviour, byte for byte, on an installation that holds no organisation.

**Non-Goals**

- The `aven` command, listings, introductions and how proofs travel: block 4. This change gives it functions.
- Rules and the check: block 3. This change gives it facts and the node's contexts, and writes no rule.
- Making the web chat's own sign-in count as a node sign-in. Possible when its client is the organisation's; a
  later change if asked.

## Decisions

**D1. A proof is the provider's own ID token, bound by its nonce.** The node draws 32 random bytes `salt` and sends
`nonce = base64url(SHA-256("coach-aven-signin/1\n" + org + "\n" + signingKey + "\n" + salt))`, where `org` is the
organisation's id (D12), `signingKey` is the node's Ed25519 public half as `orch hub keygen` writes it, and base64url
is unpadded. The proof on the wire is `{"v": 1, "org", "salt", "first", "newest"?}`, the tokens in compact form. It
carries no signature of its own: a proof always arrives in an envelope that the presenting node signed with that
very key, and block 4 hands the verifier that key. The id in the commitment keeps two contexts with one provider
apart, and a proof made under one entry worthless under another.
*Rejected:* OpenPubkey's token. No TypeScript verifier exists; its commitment would have to reproduce Go's JSON
byte for byte; its second signature repeats what the envelope proves; its GQ variant protects published tokens,
and these travel sealed under a client id that nothing else accepts. Taken from it (Apache-2.0,
`openpubkey/openpubkey` at `92677b5`): the nonce commitment, and the age counted from `iat`.

**D2. Renewal keeps the first token and the newest.** A refreshed ID token normally has no nonce, so the first token
keeps the binding, and the newest, with the same issuer, subject and audience, shows that the account was enabled
when it was issued. A proof lasts `signInHours` from the newest token's `iat`; the token's own `exp`, often an hour,
is the provider's view of an app session and is not read. The node renews at half the lifetime and asks for
`openid email`, plus `offline_access` where the discovery document lists it (Entra needs it for a refresh token; a
provider that does not list it is not asked for it). *Rejected:* a browser sign-in every 12 hours, which a server cannot
do; trusting a refreshed token's nonce, which providers treat differently.

**D2a. A sign-in is its own authentication, and `auth_time` ties its tokens together.** Issuer, subject and audience
are the same for every sign-in of one person, so they alone would let a node put the token of the person's later
sign-in elsewhere behind its own first token, and keep a sign-in alive that the provider had ended. So the request
carries `prompt=login` and `max_age=0` (OpenID Connect Core 3.1.2.1: with `max_age` the ID token must carry
`auth_time`), the first token's `auth_time` must be at most five minutes before its `iat`, and a renewed token
counts only with the same `auth_time` (Core 12.2: a refreshed token's `auth_time` is the original
authentication's). A provider that sends none gives no sign-in: Cognito sends it; Entra as the optional claim
`auth_time`, which the docs' provider table names. *Rejected:* `sid` (it names a browser session, which several
sign-ins share); DPoP (neither Cognito nor Entra binds refresh tokens that way).

**D3. The directory is written by the hub's operator, in `HUB_CONFIG`.** A new key `orgs: {"<name>": <entry>}`,
parsed by `parseOrgEntry` (`src/org/entry.ts`, which the hub imports as it imports `protocol.ts`), served by the
Worker at `GET /orgs/<name>` without waking the object. Organisation names are a namespace of their own. With no
write request there is no first-come claim, no squatting, no per-address limit, no reserved organisation name and
no verifier in the Worker. What a node trusts the hub for: the entry a newcomer is shown, once. Not for anything
after the pin, not for who a person is (the provider signs that), not for which nodes are member nodes (their proofs
say that). R1 shrinks: only whoever controls the hub's configuration can point a name elsewhere, never a
first-comer. *Rejected:* self-registration with a sign-in of the organisation's operators at the issuer of its
entry: it adds a write path, a token verifier in the Worker and a rule for the first registration of a name; an
entry written by hand is honest about what a newcomer already trusts the hub for.

**D4. Pins in `orgs.json`, sign-ins in `signins/`, both the node's own state.** Both sit in the installation
directory, beside `state.json`: `orgs.json` is
`{"bluefin": {"entry": {...}, "from": "https://hub.example" | "file", "at": "<ISO>", "by": "owen@bluefin.example"}}`,
written only by the command line, at join and at leave, and read by the bot at start, at `/aven reload` and when the
command line says it changed. `at` is the start of the node's stay, which block 3 reads. Neither is in the ops
overlay and `deploy.sh export` carries neither: a pin says that this node's operator was shown this entry and a
person signed in on this key, which is true of no other box, so a node rebuilt from its ops repository joins again.
Each sign-in is one file, `signins/<org>/<digest>.json` (directory 0700, file 0600, written by temporary file and
rename as `src/state.ts` does), the digest taken over where it was made and for whom: the command line and the
proven e-mail, or a chat identity. One file per sign-in means the command line and the bot never write the same
file. *Rejected:* pins beside `hub.peers.json`, carried by the export (the first draft: a restored box would hold an
organisation in which nobody ever signed in on its key); pins in `state.json` (the bot rewrites it, and joining
must work with the bot stopped); one secrets file (two writers); the key file (an hourly rewrite must never put the
node's identity at risk).

**D5. The code comes back at a loopback address or through the hub's sign-in page; no device grant.** Loopback is
`http://localhost:<port>/signin`, listening only while a sign-in waits; the port is fixed and documented, because
providers such as Cognito match a callback address exactly. The hub's page is `https://<hub>/signin`, with
`state = <installation>.<random>`. The object sends `{"t": "signin", "state", "code" | "error"}` on the live
connection of that installation, keeps nothing, and answers one page with `Referrer-Policy: no-referrer`, whatever
happened. A code is worthless without the PKCE verifier, which never leaves the node; the client is public and has
no secret. An older bot ignores the new frame. The organisation registers both addresses with its provider.
*Rejected:* the device grant: RFC 8628 has no nonce, providers do not document carrying one, Cognito has none; a
third path that works on some providers only. *Rejected:* a page that shows the code to paste: one more step for
every person.

**D6. A person is the verified e-mail; groups come from the entry's claim.** The web chat's rule
(`identityOf`): an absent `email_verified` counts (Entra sends none), `false` does not. Lower-cased; the same name as
`user:<e-mail>` in `messaging.accept` and in `WEB_OPERATORS`. The subject stays in the proof. Groups
are an array of strings; an overage (`_claim_names.groups`, or `hasgroups`) is refused. Providers at first:
Cognito, Entra, Okta, Keycloak and Auth0, each once its groups claim is set up (the docs say how). Not Google: no
groups claim, and it wants a client secret even for an installed app. *Rejected:* the subject as the name
(unreadable in a rule, and pairwise per application on Entra); a claim chosen per entry (an option no story
needs).

**D7. Verification with `node:crypto`; keys from the pinned issuer only.** `verifyProof(proof, {entry, keys,
presenterKey, now})` is pure. RS256 and ES256 through `crypto.verify`; `none` and HMAC refused; the key type must
match the algorithm; a key id is required. Discovery is read at `<issuer>/.well-known/openid-configuration` and its
`issuer` must be exactly the entry's (OIDC Discovery 4.3). Keys are kept by id, read again hourly, and at most
once per five minutes on an unknown id; while the provider cannot be reached, the last keys serve for up to a day.
An `iat` up to five minutes ahead is accepted. A verified proof says two things. That its node is a member node until
the proof ends: block 4 keeps that, per node. And who its person is, in which groups: that is read from the proof
the ask at hand carries and kept nowhere, so a person who signed out, or whose node stopped sending their proof, is
nobody at once. The verifier may remember that these exact bytes verified, by their digest, until they end.
*Rejected:* facts about people kept until the proof ends (the first draft: a second table to keep true, and a
sign-out that other nodes learn of only when the proof runs out). *Rejected:* `openid-client` or `jose` for this:
the verifier checks proofs it never asked for, which is not a client's job, and `node:crypto` already does the
node's other signatures.

**D8. One OIDC round trip.** `src/chat/web/oidc.ts` moves to `src/oidc.ts` and gains a public client, a nonce, a
redirect and scopes given by the caller, and returns the ID token and the refresh token besides the identity. The
web chat calls it as before. *Rejected:* a second module that imports `openid-client`.

**D9. A chat person signs in with the verb of the command line, and only as themselves.** `/aven login <org>`
answers privately with the hub page's sign-in address; the state is tied to the chat identity, lives ten minutes and
works once. The node keeps the proof under that identity only when the proof's e-mail equals, lower-cased, the
e-mail the chat reports for it; otherwise it keeps nothing, and the page and the chat say so without naming either
address. Without that match, a forwarded address hands the forwarder another person's proof, in one click where the
provider has single sign-on. Where the chat reports no e-mail, the verb gives no address. Block 3's check asks for
that identity's facts. What each surface reports today (read 2026-12-10):

- **Web**: under `WEB_AUTH=oidc`, the session's e-mail from the chat's own provider, an unverified one already
  dropped (`identityOf`, `src/chat/web/oidc.ts`; `Session.email`, `src/chat/web/auth.ts`). Under `link` and `none`
  the chat has one local person and reports no e-mail: D13.
- **Slack**: nothing yet. `users:read.email` has been in `DEFAULT_BOT_SCOPES` (`src/config.ts`) and
  `slack-app-manifest.json` since the first commit, but the bot never calls `users.info`: a Web API method new to
  the driver, its twin and the recorded calls. The new code reads `profile.email` there. An app installed with a
  narrower `SLACK_SCOPES` answers `missing_scope` and needs the scope and a reinstall; until then the verb says so.
- **Teams**: nothing yet. The driver's roster lookup (`conversations.members(…).getById`, `memberName` in
  `src/chat/teams/app.ts`) reads only `name`; its `TeamsChannelAccount` also has an optional `email`
  (`@microsoft/teams.api`, `models/account.d.ts`), which the new code reads. Not tried on a tenant.

One driver method, `emailOf(person)`, answers for all three. *Rejected:* the word "link", which is block 4's name for
the channel between nodes; an e-mail the person types, which anyone can type.

**D10. Join, leave, and a project's organisation.** Both are the command line's, on the node's machine, and need
no running bot. Join: show the entry, verify the sign-in's proof, write its file, and write the pin last, with the
time. The pin is the commit point: a stop before it leaves no context. Leave, which only the node's own operator
starts, with block 4's `aven logout <organisation>`: delete the sign-ins, then the pin; a stop between the two
leaves a context nobody is signed in to, and leaving again completes. Neither writes a rule. What the organisation's
operators may see is a rule block 3 derives from the context, and a written rule that names the organisation counts
only while the node holds it and was written during the present stay (the pin's `at`), so the table takes the
others back, on the journal, when it next reads the contexts. Invariant 10 (`rulesKeepToTheirPin`) holds over the
rules that count at every moment, and a later join of the same name starts clean, whether or not the bot ran in
between. In the chat, `/aven logout <org>` is the chat person's own sign-in only. A project that names an
organisation the node has not joined loads: without a pin nothing of that organisation is believed, so refusing
would only force an order on joining and editing. The surface block 4 calls: `join(source, redirect)`,
`signIn(org, redirect)`, `signOut(org, for)`, `leave(org)`, `proofFor(org, person?)`, `signInsOf(org)`,
`orgId(entry)`, and `readContexts()` on the bot's side. *Rejected:* joining and leaving through the running bot,
writing and taking back rules as they go (the first draft: a fresh machine has no bot yet, and block 2 would need
block 3's journal).

**D11. No flag: off unless the node holds an organisation.** Agent messaging is off unless configured, and this
is the same: without `orgs.json` the bot reads no sign-in, offers no verb, draws no Home line and writes no fact.
What turns it on is the operator's act of joining, which needs `RULES=1`: an organisation's people reach a node
only through its rules, and rules need the node's operators named. `join` refuses without it, before a browser
opens, and a node whose rules are turned off later counts no organisation until they are on again, deleting
nothing: that is the way to switch everything off for a while. Moving `orgs.json` aside is leaving.
The hub's part needs no flag either: `orgs` is optional, `/orgs/<name>` answers 404 without it, and the page hands
frames that an older bot ignores. *Rejected:* a flag `ORGANISATIONS`: a second switch beside the act of joining,
and a ledger row to retire for something no installation gets unasked.

**D12. An organisation's name and id.** A name is `[a-z0-9-]{1,32}` and none of the first words of block 3's rule
text (`slack`, `teams`, `web`, `mcp`, `nodes`, `tool`, `session`, `project`, `context`, `node`), so `<org>:<e-mail>`
never reads as another form. The id is the unpadded base64url SHA-256 of the line `coach-aven-org/1` and the
entry's six values, defaults filled in, one per line. Block 4 files listings under it and puts it in every envelope
in place of the name, and D1 commits every sign-in to it. So the pin is the organisation: two nodes are in one
organisation exactly when they were shown the same entry, and a directory that changes one field, the operators
group or the groups claim included, makes a node that meets nobody instead of one that reads another claim for
Bluefin's people. An organisation that changes its entry founds a new one, and its nodes move by leaving and
joining. *Rejected:* a hash of name, issuer and client id (the first draft: it left the three fields that decide
who operates and for how long to whoever served the entry); the name alone.

**D13. The machine's own chat is the machine's user.** Under `WEB_AUTH=link`, and `none` on its loopback listener,
the chat signs in one local person and tells nobody apart. That person counts, toward other nodes, as the person
who signed the node in at its command line when exactly one did, the same answer the command line gives without
`--as`; with none or several the chat's sessions act for nobody of the organisation, and `/aven login` says to sign
in at the command line. This is what makes the vision's first story work in the chat `aven start` opens. It is the
node's own word about its own chat, the same trust as `Local`. *Rejected:* a browser sign-in from the local chat
too (a second sign-in of the same person on the same machine, to prove what the machine's operator already said).

## New words

- **entry**: an organisation's six values (its name, its provider's issuer, the client id, the operators group,
  the groups claim and the sign-in's hours), as the hub's directory holds them or a file gives them. Not block 3's
  record of asks.
- **sign-in** and its **proof**: a sign-in stays on its node, with the refresh token that renews it. Its proof is
  what the node shows another node, inside an envelope: the provider's ID tokens and the random value that binds
  them to the node's key. No kernel word fits: a proof is the evidence behind a `who`, not a `who`.

Reused, not new: directory, context, pin (as `hub.peers.json` pins keys today), member (a person) and member node.

## Model

`openspec/model/aven.qnt`, the parts of block 2, and the requirements of `specs/organisation/spec.md`. The unit
tests of tasks 2, 5, 6 and 7 carry the stories' names.

| Model (guard, invariant, story) | Requirement(s) |
|---|---|
| `join`: the node's own operator (`joinNeedsTheOperatorTest`) | A node joins an organisation on its own machine |
| `join`: `not(hasCtx)` (`rejoinTest`); `signIn` reads `pinOf` (`pinnedOnceTest`) | A pin is final |
| `join` with `direct` (`directLoginTest`) | An organisation can be connected directly |
| `join` writes the see rule | block 3: Holding an organisation lets its operators see its context |
| `validSignIns`: `provider == pinOf` (a sign-in by any provider) | A proof is believed only when bound, signed by the pinned provider and in time; The provider's keys come from the pinned issuer |
| `validSignIns`: `node == n` (not bound to a node) | A sign-in is bound to the node's key; A sign-in is its own authentication; A proof is believed only when ... |
| `validSignIns`: `now < until` (never ends; `removalWaitsTest`) | A proof is believed only when ...; A node renews its sign-ins before they end |
| `join`, `signIn`: the account is enabled (`removalNoNewSignInTest`) | A node renews its sign-ins before they end |
| `provenGroups`: `person == p` (one person with another's sign-in) | A proof names one person and their groups; Member nodes and proven groups |
| `proves`: a sign-in in force, whatever its groups (`shareNeedsHerSignInTest`) | Member nodes and proven groups |
| `accepts`, `hasCtx`, `pinOf`; `newMachineTest`, first two steps | Member nodes and proven groups; A project names at most one organisation |
| `signIn` by anybody (`chatSignInTest`; `phishedSignInTest`, R2) | A chat person signs in on the node from the chat; A chat sign-in proves the chat person's own e-mail; The machine's own chat is the machine's user; A node renews ... (a rogue node renews too); Member nodes and proven groups |
| `leave`: the node's own operator (`leaveNeedsTheOperatorTest`) | Leaving ends the context |
| The model's `leave` drops every rule naming the organisation, as who or as the context it is about, then the pin (`leaveTakesItsRulesTest`, `leaveTakesTheContextsRulesTest`) | Leaving ends the context (the pin, and no rule written); block 3: A rule about an organisation lasts one stay in it (its table takes such rules back when it reads the contexts) |
| Invariant 10 `rulesKeepToTheirPin` | block 3: A rule about an organisation lasts one stay in it; its `allow` refuses an organisation the node does not hold (`ruleNeedsItsOrganisationTest`) |
| `Org`, one value per organisation | An organisation's id comes from its entry |
| `hubRedirect` (`lyingHubTest`, R1) | The hub's directory serves the entries its operator wrote; A node joins ... (the entry is shown first); An organisation can be connected directly |
| `disable` (R4) | A proof is believed only when ...; A node renews its sign-ins before they end |
| Invariant 3 `hubAdmitsNobody` | A proof is believed only when ...; The provider's keys ...; A pin is final |
| Invariant 5 `removalIsBounded` | A proof is believed only when ... (counted from the newest token); A node renews ... |
| Invariant 6 `organisationsDoNotMix`, the facts' part | Contexts on one node stay apart |

Coarser in the model: a person is one name everywhere, where D9 and D13 tie a chat's person to a proven one; a
sign-in is one value, where D2a tells a first token from a renewed one; an organisation is one value, where D12
makes it the whole entry.

## Risks / Trade-offs

- **R1, reduced.** Only whoever controls the hub's configuration can mislead a newcomer. A lying entry also sends
  the person's browser to a look-alike sign-in page, which can take a password: beyond the model. → The entry and
  its issuer's host are shown before the browser opens; the direct form avoids the directory.
- **R2, as wide as the provider lets it be.** A rogue node holding a person's sign-in renews it for as long as the
  provider lets the refresh token live (days or months, per provider), not only for the sign-in's hours. → The
  organisation bounds it at its provider: refresh-token lifetime, sign-in frequency, revoking the person's
  sessions. CoachAven adds no second clock; the docs say so. A forwarded chat sign-in address does not feed R2: the
  e-mail must match (D9). Nor does a token taken from another node's proof: its `auth_time` differs (D2a), unless
  the provider ignored `prompt=login` and both sign-ins fell within the same five minutes.
- **A provider without `auth_time`, or whose refreshed tokens lack it,** gives no sign-in, or one that ends after
  the sign-in's hours without renewing. → The docs' provider table says what each needs; the canary proves one.
- **R4 rests on the provider.** Removal is bounded only if the provider refuses a refresh for a disabled account.
  Cognito documents that disabling a user revokes its refresh tokens; the canary confirms it for its provider.
- **A provider key rotation** fails renewed proofs whose first token it signed: their nodes sign in again. Google
  rotates about every 14 days (OpenPubkey's FAQ), others more rarely. → The notice to the node's operators says why.
- **A node key rotation** (`orch hub keygen --rotate`) ends every proof of that node. → Documented beside the rotation.
- **A changed entry is another organisation** (D12): newcomers join the new one and meet none of the old nodes until
  those leave and join, writing their rules about it again. → The docs say that an entry is changed only with that
  plan, and `aven status` shows the id, so two nodes that do not meet can be compared.
- **A rebuilt box joins again.** Pins and sign-ins are not in the export (D4). → One `aven login` per organisation;
  the runbook for moving an installation says so.
- **No deny.** A node is out of the organisation only when nobody of it is signed in there. → To take a node out,
  revoke the sessions of whoever signed in on it, at the provider.
- **The sign-in page can be flooded**, and each request wakes the object. → Nodes drop states they did not issue;
  rate limits in front of the route are the hub operator's.
- **Clocks now matter to the minute.** → The bot's existing warning (`hub.clock.skew`, 30 s) names the problem.
- **`HUB_CONFIG` grows with entries**, and Cloudflare limits a secret's size (not measured here).
- **Provider set-ups are read, not tried.** Which redirect addresses a public client may register differs per
  provider (Entra's rules for an `https` address on a public client were not checked). → The canary proves one
  provider; the docs name only what was tried.
- **A chat sign-in trusts the chat's e-mail.** The match is only as good as the e-mail the chat reports: Slack's
  profile, the Teams roster, the web chat's provider. → It is the node's own chat, the same trust as `Local`; a
  surface that reports none refuses the verb.
- **A lapse can go unseen on a node without an alert channel.** → One log line, and `aven status` shows every
  sign-in with its end.

## Migration Plan

1. Merge: nothing changes. The hub parses every existing configuration as before; `/orgs/<name>` answers 404.
2. Deploy the hub with an entry for a test organisation on a test provider (a Cognito pool), fictional names only.
3. Canary, on a node with `RULES=1`: join through block 4's `aven login`; a chat person signs in; a second node
   verifies both; a renewal past half the lifetime; the test account disabled, then its sign-in lapsing within
   `signInHours`; a leave. Each step's log line read by hand.
4. Rollback: unset `RULES` and restart: the node counts no organisation, nothing is deleted, and setting it again
   restores every context with its rules. Leaving for good is `aven logout <organisation>`. The hub's `orgs` key
   can stay.

Ledger row: bot bucket 2, off unless the node holds an organisation, joining needs `RULES=1`; hub bucket 2.

## Open Questions

1. Is the verified e-mail the right name for a person in an organisation whose provider sends no `email` (some
   Entra tenants), or should those entries name `preferred_username`? The chat match (D9) would then compare
   against a Teams roster's `userPrincipalName`.
