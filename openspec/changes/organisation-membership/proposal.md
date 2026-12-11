## Why

Nothing ties a node to an organisation today. The web chat trusts one issuer per surface, people's MCP clients
are admitted by headers a gateway sets, and installations trust each other only through keys pinned pair by pair
in `hub.peers.json`. Every later block of `docs/architecture.md` asks the same question first: who is this, and
what are they to us.

This change answers it once. It is block 2, **Organisation**, of the seven in `docs/architecture.md` (1 Picture,
2 Organisation, 3 Rules, 4 Node, 5 Shared tools, 6 Changes from the chat, 7 Shared sessions), the **who** of the
kernel: how a node comes to know an organisation, how a person signs in on a node, and how any node verifies that
sign-in. Consumers: blocks 3 to 7, and the vision's first story, "a new machine".

## What Changes

- **The organisation's entry**: `name`, `issuer`, `clientId`, `operators` (the organisation's operators group), and two
  fields with defaults, `groupsClaim` and `signInHours`. One validation, whether the entry comes from a hub or
  from a file; it refuses a name that begins a rule's text form (`session`, `node`, ...). The organisation's id
  is a hash of its whole entry: nodes name the organisation by it between them, so two nodes are in one
  organisation exactly when they pinned the same entry.
- **The hub's directory**: `GET /orgs/<name>` answers the entry the hub's operator wrote into `HUB_CONFIG`. No
  listing, no write request, no first-come claim. A node trusts it once, when it first joins.
- **A node's contexts**: a node joins on its own machine, with or without a running bot; it shows the entry, a
  person signs in, and only then is the entry pinned in `orgs.json`, the node's own state. A pin is final: the
  directory is never asked again for that name. A node holds several contexts that stay apart; a project names at
  most one. Leaving, which only the node's own operator does (block 4's `aven logout <organisation>`), deletes
  the sign-ins, then the pin. Neither writes a rule: block 3 derives what the organisation's operators may see
  from the context, and keeps a rule about an organisation to one stay in it.
- **The sign-in**: authorization code with PKCE against the pinned issuer, with a `nonce` that commits to the
  organisation's id, the node's signing key and a random value, and always a fresh authentication. The code comes
  back at an address of the node's own: a loopback address, or its web chat's sign-in address (2026-12-11: the
  hub's sign-in page of the first design is dropped; a node's operator joins, and signs the node in again, in its
  web chat too). A refresh token renews it silently, for as long
  as the provider lets it live. Sign-ins stay in owner-only files.
- **A chat person signs in on the node**: `/aven login <org>` and `/aven logout <org>`, so that their membership
  counts on that node. The sign-in is kept only when the e-mail it proves is the one the chat reports for that
  person; where the chat reports none, the verb is refused. The one local person of a machine's own chat counts
  as whoever signed the node in at its command line.
- **Verification**: pure functions. A proof is believed only when the pinned provider signed it for this
  organisation's client, it is bound to the key of the node that presents it, and it is younger than the
  entry's `signInHours`. It names one person (the verified e-mail) and their groups. A verified proof makes its
  node a member node until it ends, and proves its person for the ask that carries it: no node keeps facts about
  another node's people.
- **Removal**: disabling the account at the provider. No revocation list and no new mechanism: the wait is the
  sign-in's lifetime (R4).

Out of scope: the `aven` command and its terminal (block 4); listings, introductions and how proofs travel
(block 4); rules and THE CHECK (block 3); an organisation without a provider of its own; one picture across
organisations; self-registration at a hub; the device grant; a revocation list; making the web chat's own
sign-in count as a node sign-in.

## Capabilities

### New Capabilities

- `organisation`: who a person is to a node: the organisation's entry, the hub's directory, a node's contexts and
  pins, the sign-in bound to the node's key, its renewal, and how any node verifies its proof.

### Modified Capabilities

None. `orgs.json` and `signins/` are files the node keeps under the installation directory, which
`installation-directory` already covers: the command line writes the first, and each sign-in is written where it
was made and by the bot when it renews it. They are not configuration, and the export does not carry them.

## Impact

- New: `src/org/entry.ts` (pure, no `node:` import, shared with the hub), `src/org/proof.ts` (pure: the
  commitment, verification, the facts), `src/org/node.ts` (the files, the provider's keys, sign-in, renewal),
  each with its test.
- `src/chat/web/oidc.ts` moves to `src/oidc.ts`: one OIDC round trip for the web chat and the sign-in, now also
  for a public client. `src/chat/imports.test.ts` names the new path.
- `src/projects.ts` (the `organisation` field), `src/chat/core/commands.ts` (`login`, `logout`), the Home tab
  (`src/chat/slack/blocks.ts`) and the Teams and web cheat-sheets.
- `src/chat/driver.ts` gains `emailOf(person)`: the web session's e-mail; Slack's `users.info`, a Web API method the
  driver does not call today (`users:read.email` is already in the default scopes); the `email` of the Teams
  roster member, a field the driver does not read today.
- The hub: `hub/src/index.ts`, `hub/src/config.ts` (the directory; no page and no new frame).
- The web chat: one page (`/signin`, `src/chat/web/server.ts`), two view models, and the sign-ins it waits for
  in `src/org/webjoin.ts`.
- Docs: `docs/hub.md`, `docs/runtime-config.md`, `docs/commands.md`, `docs/security.md`, `docs/rollout.md`.
- No new dependency: `openid-client` and `node:crypto` are already there.
- Rollout: bucket **2**, with no flag. As agent messaging is off unless configured, organisations are off unless
  the node holds one: without `orgs.json` the bot reads no new file, knows no new verb and draws the Home as today;
  a test proves it. Joining is the operator's act, and needs the node's rules on (`RULES=1`, `session-authority`):
  an organisation's people reach a node only through its rules. The hub is bucket **2** too: one optional key in
  `HUB_CONFIG` and two routes; an existing configuration parses and admits exactly as before.
