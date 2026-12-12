## Why

Nothing ties a node to an organisation today. The web chat trusts one issuer per surface, people's MCP clients
are admitted by headers a gateway sets, and installations trust each other only through keys pinned pair by pair
in `hub.peers.json`. Every later block of `docs/architecture.md` asks the same question first: who is this, and
what are they to us.

This change answers it once. It is block 2, **Organisation**, of the seven in `docs/architecture.md` (1 Picture,
2 Organisation, 3 Rules, 4 Node, 5 Shared tools, 6 Changes from the chat, 7 Shared sessions), the **who** of the
kernel: how a node comes into an organisation and how other nodes know it is in, how a person signs in on a node,
and how any node verifies that sign-in. The two are apart (2026-12-11): a node is in by the organisation's key, and a
person's sign-in neither makes nor keeps it a member. Consumers: blocks 3 to 7, and the vision's first story, "a new
machine".

## What Changes

- **The organisation's key**: made by `aven org create` on one node, and it stays there. Its public half is the
  organisation's id, by which nodes name it between them, so two nodes are in one organisation exactly when they
  pinned the same key. No provider, hub or clock decides who is a member node.
- **The organisation's entry**: one document signed with that key, with a number that grows: `name`, `key`, the node
  keys it names as removed and, all or none, the provider's `issuer`, `clientId`, `operators` (the organisation's
  operators group), `groupsClaim` and `signInHours`. It refuses a name that begins a rule's text form (`session`,
  `node`, ...). The newest entry counts, so a provider can be named, or a node removed, under the same id, with no
  node admitted again and no rule written again. Entries travel with introductions.
- **Admissions**: the key's signature over one node's name and signing key, with no end. The newcomer shows its public
  code, an operator of the key's node answers with the admission, and the newcomer's own operator joins with it, at
  the command line or with the web chat's "Add organisation", with no network.
- **A node's contexts**: the key pinned in `orgs.json`, the node's own state. A pin is final. A node holds several
  contexts that stay apart; a project names at most one. Leaving, which only the node's own operator does (`aven org
  leave <organisation>`, refused on the key's node while others are admitted), deletes the sign-ins, then the pin.
  Neither writes a rule: block 3 derives what the organisation's operators may see from the context, and keeps a rule
  about an organisation to one stay in it.
- **The sign-in**, where the entry names a provider: authorization code with PKCE against the entry's issuer, with a
  `nonce` that commits to the organisation's id, the node's signing key and a random value, and always a fresh
  authentication. The code comes back at a loopback address or through the hub's sign-in page: the two addresses an
  organisation registers with its provider once, for every node. A refresh token renews it silently, for as long as
  the provider lets it live. Sign-ins stay in owner-only files. Without a provider an organisation has nodes and no
  people.
- **A chat person signs in on the node**: `/aven login <org>` and `/aven logout <org>`, so that their membership
  counts on that node. The sign-in is kept for the chat person who started it, whatever account it names: a person
  has another address in every organisation (2026-12-11; the first design kept it only when the provider proved the
  chat's e-mail). The one local person of a machine's own chat is the machine's user.
- **Verification**: pure functions. A proof is believed only when the entry's provider signed it for this
  organisation's client, it is bound to the key of the node that presents it, and it is younger than the
  entry's `signInHours`. It names one person (the verified e-mail) and their groups. A verified proof proves its
  person for the ask that carries it, from a member node: no node keeps facts about another node's people.
- **Removal**: of a node, by the next entry, which names its key as removed; of a person, by disabling the account at
  the provider, the wait being the sign-in's lifetime (R4).

Out of scope: the `aven` command and its terminal (block 4); listings, introductions and how admissions, entries and
proofs travel (block 4); rules and THE CHECK (block 3); one picture across organisations; the device grant; a
revocation list for persons; a second node keeping the key; making the web chat's own sign-in count as a node
sign-in.

## Capabilities

### New Capabilities

- `organisation`: who a node and a person are to an organisation: its key, its signed entry and its admissions, a
  node's contexts and pins, the sign-in bound to the node's key, its renewal, and how any node verifies its proof.

### Modified Capabilities

None. `orgs.json`, `org-keys/` and `signins/` are files the node keeps under the installation directory, which
`installation-directory` already covers: the command line and the bot write the first, the key's node the second,
and each sign-in is written where it was made and by the bot when it renews it. They are not configuration, and the
export does not carry them.

## Impact

- New: `src/org/entry.ts` (pure: the entry's fields), `src/org/admission.ts` (pure: the key, the entry's signature, the
  node's code and the admission), `src/org/proof.ts` (pure: the commitment, verification, the facts),
  `src/org/node.ts` (the files, the provider's keys, sign-in, renewal, and what each `aven org` verb does), each with
  its test.
- `src/chat/web/oidc.ts` moves to `src/oidc.ts`: one OIDC round trip for the web chat and the sign-in, now also
  for a public client. `src/chat/imports.test.ts` names the new path.
- `src/projects.ts` (the `organisation` field), `src/chat/core/commands.ts` (`login`, `logout`), the Home tab
  (`src/chat/slack/blocks.ts`) and the Teams and web cheat-sheets.
- The hub: the sign-in page in `hub/src/index.ts` and `hub/src/hub.ts`; one additive frame in
  `src/messaging/protocol.ts` and `src/messaging/hubclient.ts`.
- The web chat: "Add organisation" (an admission pasted, an organisation created, admit and remove), its sentences
  in `src/org/webjoin.ts`; no new route.
- Docs: `docs/hub.md`, `docs/runtime-config.md`, `docs/commands.md`, `docs/security.md`, `docs/rollout.md`.
- No new dependency: `openid-client` and `node:crypto` are already there.
- Rollout: bucket **2**, with no flag. As agent messaging is off unless configured, organisations are off unless
  the node holds one: without `orgs.json` the bot reads no new file, knows no new verb and draws the Home as today;
  a test proves it. Joining is the operator's act, and needs the node's rules on (`RULES=1`, `session-authority`):
  an organisation's people and nodes reach a node only through its rules. The hub is bucket **2** too: one route;
  an existing configuration parses and admits exactly as before.
