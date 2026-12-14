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
- A node's membership checked with the organisation's key alone: no provider, no hub and no clock take part.
- Nothing on the hub that decides: it hands one code to one connection, and is believed about nothing concerning an
  organisation.
- Today's behaviour, byte for byte, on an installation that holds no organisation.

**Non-Goals**

- The `aven` command, listings, introductions and how admissions, entries and proofs travel: block 4. This change
  gives it functions.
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
apart.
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
authentication's). Cognito sends it; Entra as the optional claim `auth_time`, which the docs' provider table names.
A provider that sends none gives a sign-in that is not renewed: it lasts the entry's `signInHours` and ends, as a
login to a web chat does. That became enough once a sign-in no longer keeps a node in the organisation (D15), and it
lets in providers that a chat already uses (Cloudflare Access, tried on 2026-12-11: no `auth_time`, no refresh
token). Its cost is in the Risks. *Rejected:* refusing such a provider (the first draft, when a node's membership
hung on the renewal); renewing without `auth_time` (nothing would tie the tokens together).
*Rejected:* `sid` (it names a browser session, which several
sign-ins share); DPoP (neither Cognito nor Entra binds refresh tokens that way).

**D4. Pins in `orgs.json`, the organisation's key in `org-keys/`, sign-ins in `signins/`: the node's own state.**
All sit in the installation directory, beside `state.json`. `orgs.json` is
`{"bluefin": {"key": "<public key>", "entry": {...}, "at": "<ISO>", "admission": "<token>"}}`: the pinned key, the
newest entry the node holds (D17), the start of the node's stay (`at`, which block 3 reads) and the node's own
admission. The command line writes it at create, join and leave; the bot writes it when the web chat joins or
creates, and when it keeps a newer entry, reading the file again just before; each write is a temporary file and a
rename, as `src/state.ts` does. The bot reads it at start, at `/aven reload`, when the command line says it
changed, and once a minute, for the word that did not reach it: a removal must not wait for the next start. `org-keys/<name>.json` (file 0600) exists only on the node that created the organisation: the private key
and the admissions made with it, which `admit` reads to give an admission again and to refuse a name admitted with
another key or a key admitted under another name, and `remove` reads to find a node's key. None of them is in the ops overlay and `deploy.sh export`
carries none: a pin holds an admission for this node's key, which is true of no other box, so a node rebuilt from its
ops repository joins again; and backing up the organisation's key is its operator's matter (D15). A sign-in's file
keeps its end and the `signInHours` that end was counted with; whoever reads it counts the end by the entry in force, as
the other nodes do.
Each sign-in is one file, `signins/<org>/<digest>.json` (directory 0700, file 0600, written by temporary file and
rename as `src/state.ts` does), the digest taken over where it was made and for whom: the command line and the
proven e-mail, or a chat identity. One file per sign-in means the command line and the bot never write the same
file. *Rejected:* pins beside `hub.peers.json`, carried by the export (the first draft: a restored box would hold a
pin it never joined with); pins in `state.json` (the bot rewrites it, and joining must work with the bot stopped);
one secrets file (two writers); the node's key file (an hourly rewrite must never put the node's identity at risk);
the organisation's private key in `orgs.json` (every node has that file, one node has the key).

**D5. The code comes back at one of two addresses that every node shares: loopback, or the hub's sign-in page. No
device grant.** Loopback is `http://localhost:<port>/signin`, listening only while a sign-in waits; the port is fixed
and documented, because providers such as Cognito match a callback address exactly. The hub's page is
`https://<hub>/signin`, with `state = <installation>.<random>`. It names that installation and asks the person to go
on; only then does the object send `{"t": "signin", "state", "code" | "error"}` on the live connection of that
installation. It keeps nothing, and answers every confirmed request with one page, with `Referrer-Policy:
no-referrer`, whatever happened. A code is worthless without the PKCE verifier, which never leaves the node; the
client is public and has no secret. An older bot ignores the new frame. The organisation registers both addresses
with its provider once, and no node that joins later adds one: that is what the hub's address is for.

The question on the page is the one guard of a sign-in that crosses machines. A loopback address cannot be
forwarded: it leads to the follower's own machine. The hub's address can, and since the node compares no addresses
(D9), whoever follows it is told which node they are signing in on before any code moves. The Worker answers the
question itself and hands on only a request that carries the page's own confirmation field, so a provider that posts
its answer (`response_mode=form_post`) meets the same question, and a request nobody confirmed wakes no object.

*Rejected:* the device grant: RFC 8628 has no nonce, providers do not document carrying one, Cognito has none; a
third path that works on some providers only. *Rejected:* a page that shows the code to paste: one more step for
every person. *Considered on 2026-12-11 and withdrawn the same day:* the node's own web chat as the return address
(`<base>/signin`, behind the chat's session). It ties the answer to the session of the person who started, so a
forwarded address completes nothing; but the provider would list an address for every installation that joins, and
a node with only Slack or Teams would have none. One provider set-up per organisation, for good, weighs more.

**D6. A person is the verified e-mail; groups come from the entry's claim.** The web chat's rule
(`identityOf`): an absent `email_verified` counts (Entra sends none), `false` does not. Lower-cased; the same name as
`user:<e-mail>` in `messaging.accept` and in `WEB_OPERATORS`. The subject stays in the proof. Groups
are an array of strings; an overage (`_claim_names.groups`, or `hasgroups`) is refused. Providers at first:
Cognito, Entra, Okta, Keycloak and Auth0, each once its groups claim is set up (the docs say how). Not Google: no
groups claim, and it wants a client secret even for an installed app. *Rejected:* the subject as the name
(unreadable in a rule, and pairwise per application on Entra); a claim chosen per entry (an option no story
needs).

**D7. Verification with `node:crypto`; keys from the entry's issuer only.** `verifyProof(proof, {entry, keys,
presenterKey, now})` is pure. RS256 and ES256 through `crypto.verify`; `none` and HMAC refused; the key type must
match the algorithm; a key id is required. Discovery is read at `<issuer>/.well-known/openid-configuration` and its
`issuer` must be exactly the entry's (OIDC Discovery 4.3). Keys are kept by id, read again hourly, and at most
once per five minutes on an unknown id; while the provider cannot be reached, the last keys serve for up to a day.
An `iat` up to five minutes ahead is accepted. A verified proof says who its person is, in which groups, and nothing
about its node, which is a member node by its admission (D15): that is read from the proof the ask at hand carries
and kept nowhere, so a person who signed out, or whose node stopped sending their proof, is nobody at once. The
verifier may remember that these exact bytes verified, by their digest, until they end.
*Rejected:* facts about people kept until the proof ends (the first draft: a second table to keep true, and a
sign-out that other nodes learn of only when the proof runs out). *Rejected:* `openid-client` or `jose` for this:
the verifier checks proofs it never asked for, which is not a client's job, and `node:crypto` already does the
node's other signatures.

**D8. One OIDC round trip.** `src/chat/web/oidc.ts` moves to `src/oidc.ts` and gains a public client, a nonce, a
redirect and scopes given by the caller, and returns the ID token and the refresh token besides the identity. The
web chat calls it as before. *Rejected:* a second module that imports `openid-client`.

**D9. A chat person signs in with the verb of the command line, and the sign-in is theirs because they started
it.** `/aven login <org>` answers privately with the provider's address, whose code returns through the hub's page
(D5; a node on no hub gives none and says so). The state is tied to the chat identity, lives ten minutes and works
once. The node keeps the proof under that identity, whatever account it names, and tells the person alone who they
are in the organisation now, and until when. A later sign-in of the same chat person takes the earlier one's place.
Block 3's check asks for that identity's facts.

The node compares no addresses. A person has another account in every organisation they work for (an agency's
developer in a client's organisation, the operator of a personal node behind another provider), and the chat's own
name for them is a third thing: a Slack user, a Teams member, an address at the web chat's provider. What ties them
together on one node is the act: this chat person started this sign-in, and that account completed it. So nothing
is read from a chat's profile: no new Slack method, no Teams roster field.

The price is a forwarded address. Whoever completes a sign-in that Sam started gives Sam their membership on that
node until the sign-in ends: R2, on an honest node. Three things stand against it, and none of them is a proof: the
hub's page names the node and asks before a code moves (D5); every sign-in is a fresh authentication (D2a), where
the provider enforces it; and Sam's chat and the node's log name the account he now holds.

*Rejected:* the word "link", which is block 4's name for the channel between nodes. *Rejected on 2026-12-11:*
keeping a sign-in only when the provider proved the e-mail the chat reports (the first design). It stopped a
forwarded address outright, and it refused every person whose address in the organisation is another one than in the
chat, which is the ordinary case for the people this is built for; it also needed `users.info` in Slack and an
untried roster field in Teams. *Rejected:* a code shown after the sign-in and typed back into the chat: one more step
for every person, and it stops only a follower who would not also read the code out.

**D10. Create, admit, join, leave, change the entry, and a project's organisation.** All are acts of a node's own
operator: at its command line, on the node's machine, with or without a running bot (a bot that runs is told to read
the organisations again), or in its web chat (D14); `admit`, `remove` and `provider` only where the organisation's key
is kept (D15). Create: make the key, write the key file, sign the first entry, admit the node itself, and pin as join
does. Join: verify the admission, show the entry and the organisation's id, and write the pin last, with the time and
the admission; no network takes part (D16). The pin is the commit point: a stop before it leaves no context. Joining
again under the pinned key takes the entry when it is newer, and the admission when the one held names a name or key the
node has no more, and keeps the rest; under another key it is refused.
Leave, which only the node's own operator starts, with `aven org leave <organisation>`: delete the sign-ins, then the
pin; a stop between the two leaves a context nobody is signed in to, and leaving again completes. Where the key is
kept, leave is refused while another node is admitted and not removed, since nobody could then admit or remove; with
nobody else admitted it asks once more, says that the organisation ends, and deletes the key file before the pin.
`aven logout <organisation>` deletes the sign-ins made on the machine itself, at its command line and in its own chat
(D13), every account of them; the node stays, and a chat person's sign-in is theirs. Neither join nor leave writes a
rule. What the organisation's operators may see is a rule block 3 derives from the context, and a written rule that
names the organisation counts only while the node holds it and was written during the present stay (the pin's `at`),
so the table takes the others back, on the journal, when it next reads the contexts. Invariant 10
(`rulesKeepToTheirPin`) holds over the rules that count at every moment, and a later join of the same name starts
clean, whether or not the bot ran in between. In the chat, `/aven logout <org>` is the chat person's own sign-in only.
A project that names an organisation the node has not joined loads: without a pin nothing of that organisation is
believed, so refusing would only force an order on joining and editing. The surface block 4 calls: `create(name)`,
`admit(org, code)`, `join(admission)`, `leave(org)`, `remove(org, node)`, `setProvider(org, provider | none)`,
`takeEntry(org, entry)`, `codeOf()`, `signIn(org, redirect)`, `signOut(org, for)`, `proofFor(org, person)`,
`signInsOf(org)`, and `readContexts()` on the bot's side. *Rejected:* a join that needs the running bot (a fresh
machine has no bot yet, so the command line stays), and a join or a leave that writes or takes back rules as it goes
(block 2 would need block 3's journal).

**D11. No flag: off unless the node holds an organisation.** Agent messaging is off unless configured, and this is
the same: without `orgs.json` the bot reads no sign-in, offers no verb, draws no Home line and writes no fact; the
one thing a node with `RULES=1` shows before its first join is "Add organisation", to its operators (D14). What
turns it on is the operator's act of joining or creating, which needs `RULES=1`: an organisation's people and nodes
reach a node only through its rules, and rules need the node's operators named. `join` and `create` refuse without
it, and a node whose rules are turned off later counts no organisation until they are on again, deleting nothing:
that is the way to switch everything off for a while. Moving `orgs.json` aside is leaving. The hub's part needs no
flag either: the sign-in page hands a frame that an older bot ignores. *Rejected:* a flag `ORGANISATIONS`: a second
switch beside the act of joining, and a ledger row to retire for something no installation gets unasked.

**D12. An organisation's name, and its id, which is its key.** A name is `[a-z0-9-]{1,32}` and none of the first words
of block 3's rule text (`slack`, `teams`, `web`, `mcp`, `nodes`, `tool`, `session`, `project`, `context`, `node`), so
`<org>:<e-mail>` never reads as another form. The id is the organisation's public key, unpadded base64url, 43
characters; nothing is hashed. Block 4 files listings under it and puts it in every envelope in place of the name, and
D1 commits every sign-in to it. What a node pins is that key under the name, so two nodes are in one organisation
exactly when they pinned the same key, and the entry may change under it (D17): naming a provider, changing its
fields or removing a node leaves the id, every other admission and every rule as they are. *Rejected:* a hash of the
whole entry (an earlier draft): nodes are admitted first and people sign in later, so naming the provider would have
made another organisation, with every node admitted and every rule written again; the name alone, which anybody may
choose.

**D13. The machine's own chat is the machine's user.** Under `WEB_AUTH=link`, and `none` on its loopback listener,
the chat signs in one local person and tells nobody apart. That person is the machine's user, the same one who types
at its command line: a sign-in made at the command line and one made in that chat are kept in the same place, and
the chat's sessions act, toward other nodes, as that person when exactly one is signed in, the same answer the
command line gives without `--as`. With several, the chat's sessions act for nobody of the organisation, and the
chat says why. This is what makes the vision's first story work in the chat `aven start` opens. It is the node's own
word about its own chat, the same trust as `Local`. *Rejected:* a chat identity of its own for the local person (a
second sign-in of the same person on the same machine, to prove what the machine's user already proved).

**D14. The node's web chat adds an organisation: "Add organisation".** For one of the web chat's named operators
(`WEB_OPERATORS`; under `link` the one local person), on a node with `RULES=1` (D11). The navigation's "Add
organisation" offers two things. Paste an admission: the dialog shows this node's code (D16), to give to the
organisation's operator, and takes the admission that comes back; the chat shows what the command line shows (the
entry's fields and the organisation's id), and on confirmation it is `join` as at the command line: the pin written
last, the contexts read again as after the command line's notice, and one line in the chat for the person who joined.
Or create an organisation by name. On a node that keeps an organisation's key, the chat also admits (paste a code, get
the admission to copy) and removes a node. No hub and no provider take part: a node on no hub joins, and meets the
other nodes once it is on one.

- **Everybody signs in beside it.** Where the entry names a provider and the viewer holds no sign-in in force there,
  the navigation offers "Sign in" (`web-chat-driver`): D9's verb, against the entry the node holds. That is also how a
  sign-in the provider stopped renewing is replaced, on a node in a container too.
- **In code:** `create`, `admit`, `join` and `remove` in `src/org/node.ts`, called as the command line calls them;
  the dialogs' sentences in one module with no HTTP in it (`src/org/webjoin.ts`); view models in `src/chat/web/`, and
  no route.
- **Not in the chat:** leaving (`aven org leave <organisation>` needs no browser, in a container either); naming a
  provider (`aven org provider`); a node's first contact with a hub, which is its configuration (`docs/hub.md`). **Not
  in Slack or Teams:** none of `org`. An operator who asks there is told the two places. A chat person's own sign-in
  (D9) works in all three.

*Rejected:* naming a provider in the chat: five fields and their validation, for what the command line does once per
organisation.

**D15. An organisation is its key.** One Ed25519 key pair, and two things signed with it; nothing else decides who is
in. `aven org create` makes the key on the node that creates the organisation; its private half stays in that node's
`org-keys/<name>.json` (D4), and that node's operators admit nodes and change the entry. Nobody else holds it.

- **The entry** says what the organisation is now: `{name, key, number, at, issuer?, clientId?, operators?,
  groupsClaim?, signInHours?, removed: [...], sig}`. Signed bytes: the line `coach-aven-org/1`, then key, name, number,
  at, issuer, clientId, operators, groupsClaim, signInHours (defaults filled in; the five empty without a provider),
  then the removed keys in order, one per line. No value may hold a control character, as today. At most 256 removed
  keys.
- **An admission** says that one node is in: the line `coach-aven-admission/1`, then the organisation's key, the node's
  name, the node's key and the time (ISO), one per line. The token is the unpadded base64url of the JSON
  `{entry, name, key, at, sig}`, with the signed entry in it. It has no end date and no renewal.

A node counts another as a member node when that node presented an admission that verifies under the pinned key and
names both the name the envelope came from and the key that signed it, and the newest entry it holds does not name
that key as removed. Comparing the name too means that the organisation, not the hub, says which key a node's name has
inside it. No provider, no hub and no clock take part. Signatures are Ed25519 through `node:crypto`, as the envelopes'
are (`src/messaging/seal.ts`); the key, the entry's signature and the admission, with their verifiers, are one pure
module, `src/org/admission.ts`. Losing the key file freezes the organisation: the members go on, and nobody can admit,
remove or change the entry. Backing it up, with `orgs.json`, is the operator's matter, and the design does not copy the
key between nodes. Put back on a new machine, the two files are enough: that machine removes its old key, admits its new
one and joins, as any node whose key changed. *Rejected:* the entry in the key file too, so that one file is the whole
backup: two copies of the newest entry that could differ, and a verb to restore from one.

A key keeps the name it was first admitted under. An admission does not end, so a key admitted under a second name stands
under both: where the first name has gone to another machine since, one name would be two keys, and `remove` by name would
take out either. A machine that takes another name takes a new key with it. That is also what lets the model call a node
by one name.

A person is separate and optional. The entry may name a provider; where it does, a person signs in on a node as D1,
D2, D2a, D5, D9 and D13 say, and a rule that names a person or a group needs that proof on the ask, which counts only
from a member node. A sign-in does not make or keep a node a member, and its end takes nothing from the node. An
organisation without a provider has nodes and no people: rules name them with `nodes:<org>`.

*Rejected:* the provider as the root of membership (the first draft: a node was a member only while a person's
sign-in lived on it). It made every organisation need a provider with renewable sign-ins, made a server drop out when
a person's sign-in ended, and made adding a node need a browser and the provider. *Rejected:* the hub's directory as
where a newcomer reads the entry: an admission carries the entry, signed, so the hub is believed about nothing
concerning an organisation.

**D16. A node joins with its admission; the newcomer shows its code.** Three steps, none of which needs a network.
On the node that wants in, its operator reads the node's code, `<node name>.<signing key, unpadded base64url>`: not
a secret, the same for as long as the node keeps its name and key. On the node that keeps the key, its operator runs
`aven org admit <organisation> <code>`, or pastes the code into the web chat there, sees the name and the key it is
about to admit, and gets the admission: one pasteable token. Back on the first node, `aven org join <admission>`, or
the web chat: the node verifies both signatures with the entry's key, checks that the admission names its own name and
key, shows the entry and the organisation's id, and pins the key once its operator confirms. Nothing secret travels:
the code is public, and an admission is useless to any other node because it names one key. There is no time window,
no one-time secret and no state to expire. What the two operators compare, the key at `admit` and the id at `join`, is
what stands against somebody who changes the code or the admission on its way (Risks).

Prior art: Happy (`github.com/slopus/happy`), read on 2026-12-11. An account is a key (`happy-server`
`sources/app/api/routes/authRoutes.ts`, `/v1/auth`); a new terminal shows its own public key and a signed-in device
answers for that key (`/v1/auth/request`, `/v1/auth/response`). The first scheme sent the terminal the account's
secret itself (`happy-cli/src/ui/auth.ts`, the 32-byte "legacy" answer); the current one sends only the account's
public key, and the terminal makes a key of its own (`dataKey`, `machineKey`). We take the shape (the newcomer shows
its key, a holder answers for it) and the later lesson (the secret does not leave).

*Rejected:* the organisation's private key handed to every member: no node could then be removed, since it would
admit itself again. *Rejected:* a one-time invitation secret: a bearer secret in transit, and its time limit cannot
be verified by a node that was not there.

**D17. Every change is the next entry, and the newest counts.** Where the key is kept, `aven org remove
<organisation> <node>` names that node's key as removed, admitting a removed key again takes it off, and `aven org
provider <organisation>` names the provider's fields or, with `--none`, none. Each signs the next entry, one number up.
A node keeps, for each organisation, the valid entry with the highest number, and ignores one with a lower or equal
number, another key, another name or a signature that does not verify. Sign-ins, renewals and verification use the
entry it keeps; when a newer one names another issuer or client, or none, the node deletes its sign-ins made under the
old one, and people sign in again.

Entries travel with introductions (block 4): an introduction and its answer carry the sender's admission and the
newest entry it holds. After it signed a new entry, the node that keeps the key introduces itself to every node listed
with it, each time the hub shows that node online, until it answered; and a refusal `not a member` carries the entry,
so a removed node learns of it. Such a node tells its operators once, withdraws its listing and asks nothing more
there; its context stays until its own operator leaves. Admitted again, it has no listing by which anybody would
introduce the new entry to it, so its operator joins again with the admission, which carries that entry (D10).

*Rejected:* the removed keys in a signed list of their own beside an entry that never changes (an earlier draft): two
signed things where one does, and an entry that could not name a provider later. *Rejected:* an admission with an end
date: renewal and a clock again, the costs D15 removes.

## New words

- **entry**: the organisation's own document, signed with its key and numbered: its name and key, its provider's five
  values where it has one (the issuer, the client id, the operators group, the groups claim and the sign-in's hours),
  and the node keys it names as removed. The newest counts. Not block 3's record of asks.
- **organisation's key**: the Ed25519 key pair made where the organisation is created. Its private half stays there;
  its public half is the organisation's id.
- **admission**: the organisation's signature over one node's name and signing key, the node's way in, with no end.
  Not the hub's `admit` of a connection.
- **node's code**: `<node name>.<signing key>`, what a node shows to be admitted. Public.
- **sign-in** and its **proof**: a sign-in stays on its node, with the refresh token that renews it. Its proof is
  what the node shows another node, inside an envelope: the provider's ID tokens and the random value that binds
  them to the node's key. No kernel word fits: a proof is the evidence behind a `who`, not a `who`.

Reused, not new: context, pin (as `hub.peers.json` pins keys today), member (a person) and member node (a node whose
admission counts).

## Model

`openspec/model/aven.qnt`, the parts of block 2, and the requirements of `specs/organisation/spec.md`. The unit
tests of tasks 2, 5, 6 and 7 carry the stories' names.

| Model (guard, invariant, story) | Requirement(s) |
|---|---|
| `join`: the node's own operator (`joinNeedsTheOperatorTest`) | A node joins an organisation by its admission; A node's operator adds an organisation in its web chat |
| `join`: no other key under a name the node holds (`rejoinTest`); `hear` takes only what the pinned key signed (`pinnedOnceTest`) | A pin is final; The newest entry counts |
| `join` writes the see rule | block 3: Holding an organisation lets its operators see its context |
| `validSignIns`: `provider == providerOf` (a sign-in by any provider) | A proof is believed only when bound, signed by the entry's provider and in time; The provider's keys come from the entry's issuer |
| `validSignIns`: `node == n` (not bound to a node) | A sign-in is bound to the node's key; A sign-in is its own authentication; A proof is believed only when ... |
| `validSignIns`: `now < until` (never ends; `removalWaitsTest`) | A proof is believed only when ...; A node renews its sign-ins before they end |
| `signIn`: the account is enabled (`removalNoNewSignInTest`) | A node renews its sign-ins before they end |
| `provenGroups`: `person == p` (one person with another's sign-in) | A proof names one person and their groups; Member nodes and proven groups |
| `proves`: a sign-in in force, whatever its groups (`shareNeedsHerSignInTest`) | Member nodes and proven groups |
| `accepts`, `hasCtx`, `pinOf`; `newMachineTest`, first two steps | Member nodes and proven groups; A project names at most one organisation |
| `signIn` by anybody (`chatSignInTest`; `phishedSignInTest`, R2) | A chat person signs in on the node from the chat; A sign-in belongs to the chat person who started it (somebody else follows the address); The machine's own chat is the machine's user; A node renews ... (a rogue node renews too); Member nodes and proven groups |
| `leave`: the node's own operator (`leaveNeedsTheOperatorTest`) | Leaving ends the context |
| The model's `leave` drops every rule naming the organisation, as who or as the context it is about, then the pin (`leaveTakesItsRulesTest`, `leaveTakesTheContextsRulesTest`) | Leaving ends the context (the pin, and no rule written); block 3: A rule about an organisation lasts one stay in it (its table takes such rules back when it reads the contexts) |
| Invariant 10 `rulesKeepToTheirPin` | block 3: A rule about an organisation lasts one stay in it; its `allow` refuses an organisation the node does not hold (`ruleNeedsItsOrganisationTest`) |
| `pinOf`, the key pinned at the join | An organisation's id is its key |
| `disable` (R4) | A proof is believed only when ...; A node renews its sign-ins before they end |
| Invariant 3 `onlyTheKeyAdmits` | Only the node that keeps the key admits a node; An organisation's entry is one document signed with its key; A pin is final; Member nodes and proven groups |
| Invariant 5 `removalIsBounded` | A proof is believed only when ... (counted from the newest token); A node renews ... |
| Invariant 6 `organisationsDoNotMix`, the facts' part | Contexts on one node stay apart |

The web chat's join is the model's `join` by the node's own operator: D14 adds no guard, only a second place where
that operator acts.

The organisation's key in the model (task 10.1, done 2026-12-12 with Quint 0.35.0): `create`, `admit`, `remove` and
`setProvider` are the acts of an operator on the node that keeps the key, and the last two sign the next entry;
`join` takes an admission and an entry, both signed, and pins the key; `hear` is a node reading an entry that somebody
hands it, and `moveKey` the key file lost or taken (R6). Nothing of the hub's directory is left in it.

| Model (guard, invariant, story) | Requirement(s) |
|---|---|
| `create`: an operator, under a name the node does not hold (`createNeedsTheOperatorTest`, `createUnderAHeldNameTest`) | An organisation's key is made on the node that creates it and stays there |
| `admit`, `remove`: where the key is kept, by an operator (`onlyTheKeyAdmitsTest`, `admitNeedsTheOperatorTest`, `removeNeedsTheKeyTest`, `keeperIsNotRemovedTest`, `admittedAgainTest`) | Only the node that keeps the key admits a node; Only the node that keeps the key changes the entry |
| `join`: the admission is signed, for this node, with the entry's key (`admissionNobodySignedTest`, `admissionIsForOneNodeTest`, `admissionOfAnotherKeyTest`, `joinWithAChangedEntryTest`) | A node joins an organisation by its admission |
| `hear`: signed, with the key pinned, a higher number (`forgedEntryTest`, `pinnedOnceTest`, `olderEntryTest`) | An organisation's entry is one document signed with its key; The newest entry counts |
| `setProvider` (`providerNeedsTheKeyTest`, `providerNamedLaterTest`, `providerChangesTest`, `noProviderNoPeopleTest`) | Only the node that keeps the key changes the entry; An organisation without a provider has nodes and no people |
| `accepts`: admitted and not removed by the entry held (`removedNodeTest`, R4) | Member nodes and proven groups |
| `leave`, where the key is kept (`keeperLeavesLastTest`, `keeperLeavesTest`) | Leaving ends the context |
| `wrongAdmissionTest` (R1), `lostKeyTest`, `takenKeyTest` (R6) | accepted risks, below |

Coarser in the model: a person is one name everywhere, where D9 and D13 tie a chat's person to a proven one; a
sign-in is one value, where D2a tells a first token from a renewed one.

## Risks / Trade-offs

- **R1, gone for member nodes.** The hub is believed about nothing concerning an organisation, and the admission, not
  the hub, says which key a member node's name has (D15).
- **The code and the admission go by whatever channel the two operators use.** Whoever can change the code on its way
  gets their own key admitted; the real node's join then fails, which shows it. Whoever can change the admission can
  give a newcomer an organisation of their own under the same name, whose entry may send a person's browser to a
  look-alike sign-in page, which can take a password: beyond the model. → `admit` shows the name and the key it
  admits, `join` shows the organisation's id before it asks, and the two operators compare.
- **R2, as wide as the provider lets it be.** A rogue node holding a person's sign-in renews it for as long as the
  provider lets the refresh token live (days or months, per provider), not only for the sign-in's hours. → The
  organisation bounds it at its provider: refresh-token lifetime, sign-in frequency, revoking the person's sessions.
  CoachAven adds no second clock; the docs say so. A token taken from another node's proof does not feed R2: its
  `auth_time` differs (D2a), unless the provider ignored `prompt=login` and both sign-ins fell within the same five
  minutes.
- **A forwarded sign-in address is R2 on an honest node.** Whoever completes a sign-in that somebody else started in
  a chat gives the starter their membership on that node, for as long as it renews (D9). → The hub's page names the
  node and asks before a code moves; a loopback address cannot be forwarded; the starter's chat and the log name the
  account. Not stopped: a person who goes on anyway, in two clicks where the provider has single sign-on and does
  not enforce `prompt=login`.
- **The hub is in the path of a sign-in that does not return at loopback.** It sees the code and the state, cannot
  redeem the code (PKCE), and can drop it. → An organisation that will not have that registers the loopback address
  alone, and its people sign in at their nodes' command lines.
- **A provider without `auth_time`, or whose refreshed tokens lack it,** gives a sign-in that ends after the
  sign-in's hours without renewing. Without it a node also cannot tell that the provider authenticated the person
  anew: one that ignored `prompt=login` and reused its session gives a token all the same, so a forwarded address
  needs no password. → The hub's page still names the node and asks, and such a sign-in is never renewed (R2). The
  docs' provider table says what each provider sends.
- **R4 rests on the provider, for a person.** A person's removal is bounded only if the provider refuses a refresh for
  a disabled account. Cognito documents that disabling a user revokes its refresh tokens; the canary confirms it for
  its provider.
- **Disabling a person removes no node.** It ends that person's sign-ins as before and takes no node out. → An
  operator of the node that keeps the key removes a node (D17).
- **A new entry reaches a member that was offline late.** A member refuses a removed node, and verifies people with a
  new provider, only once it holds the new entry: at once for those online when it is signed, otherwise from its next
  introduction with any member that has it. A hub that drops envelopes delays this and nothing else.
- **One node keeps the key.** If its key file is lost or its operator is gone, the organisation is frozen: the members
  go on, and nobody admits, removes or changes the entry. → Backing the file up is the operator's matter; the design
  does not copy the key between nodes (Open Questions).
- **A provider key rotation** fails renewed proofs whose first token it signed: their nodes sign in again. Google
  rotates about every 14 days (OpenPubkey's FAQ), others more rarely. → The notice to the node's operators says why.
- **A node key rotation** (`orch hub keygen --rotate`) ends every proof of that node, and changes its code, so its
  admission no longer names its key. → Documented beside the rotation: the old key removed, the new code admitted, and
  the node joining with the new admission, which takes the place of the one it held; other nodes let the name's old key go once every organisation they counted it in has removed it (block 4).
- **Another issuer or client signs everybody out** (D17). → The docs say so; the admissions and the rules stay.
- **A rebuilt box joins again.** Pins, sign-ins, the node's key and the organisation's key are not in the export (D4).
  → As after a node key rotation: per organisation the old key removed and the new code admitted where the key is
  kept, then one `aven org join`; the runbook for moving an installation says so.
- **Two writers of `orgs.json`.** The command line and the bot both write it (D4). → Each write replaces the whole
  file by rename, and the bot reads it again just before; an entry lost in a race comes back with the next
  introduction.
- **The sign-in page can be flooded.** → The Worker answers the question alone, and only a confirmed request wakes
  the object; nodes drop states they did not issue; rate limits in front of the route are the hub operator's.
- **Clocks now matter to the minute.** → The bot's existing warning (`hub.clock.skew`, 30 s) names the problem.
- **Provider set-ups are read, not tried.** Which redirect addresses a public client may register differs per
  provider (Entra's rules for an `https` address on a public client were not checked). → The canary proves one
  provider; the docs name only what was tried.
- **A lapse can go unseen on a node without an alert channel.** → One log line, and `aven status` shows every
  sign-in with its end.

## Migration Plan

1. Merge: nothing changes. No installation holds an organisation, so there is nothing to migrate: no pin, sign-in or
   entry exists on any box. The code that goes has had no use: the hub's directory (`HUB_CONFIG.orgs`,
   `GET /orgs/<name>`) was never deployed; the node's lookup by name, `--entry <file>`, the pin's `from` and `by` and
   joining through a sign-in are in the released image, and no node ever joined with them (section 10 of the tasks).
2. Deploy the hub with the sign-in page; an existing configuration parses and admits as before.
3. Canary, on a node with `RULES=1`, fictional names only: `aven org create`; a second node, in a container, joins
   from its web chat with an admission made on the first; then `aven org provider` with a test provider (a Cognito
   pool), the id, the admissions and the rules staying as they were; a person signs in on each, through the hub's page
   where there is no browser, and a person who follows another's address meets the page's question; a chat person
   whose address in the organisation is another one signs in; each node verifies the other's admission and proofs; a
   renewal past half the lifetime; the test account disabled, its sign-in lapsing within `signInHours` while its node
   stays a member; a third node removed, refused at once by a member online and by one that was offline from its next
   introduction, then admitted again and joining again; a leave refused where the key is kept, a leave elsewhere, and
   the last node's. Each step's log line read by hand.
4. Rollback: unset `RULES` and restart: the node counts no organisation, nothing is deleted, and setting it again
   restores every context with its rules. Leaving for good is `aven org leave <organisation>`.

Ledger row: bot bucket 2, off unless the node holds an organisation, joining needs `RULES=1`; hub bucket 2.

## Open Questions

1. Is the verified e-mail the right name for a person in an organisation whose provider sends no `email` (some
   Entra tenants), or should those entries name `preferred_username`?
2. A second node that keeps the key, so that the organisation is not frozen when the one node or its operator is gone.
   Not built: the key does not leave its node (D15).
