## Why

One person uses a laptop with a local web login and a Mini with an existing OIDC login. Both machines belong to one organisation. A shared server belongs to it too. Today, without an organisation identity provider, an admission identifies only a node. The web pilot separately configures one person, two keys and one project on both machines. Every new project repeats that work.

Let an organisation say which devices represent a person. Keep the shared server a node in its own right. A project holder still decides what a person can do.

## What Changes

- An operator on the machine holding the organisation key can assign the same owner to several admitted node keys. A node without an assignment stays shared. Each organisation makes its own choice.
- The owner confirms one web account on each personal device. Local web authentication stays as configured. No organisation provider, second login service or single-user flag is required.
- The holder recognises an owner on eligible interactive web requests, scoped to one organisation. Other users, chat surfaces, agents and scheduled work keep their identities.
- In the web chat, open the same authorised Room and Private conversations across devices. The holder keeps the journals, sessions and files. Host execution still needs the holder's explicit permission. Reuse the [continuity change](../cross-node-continuity/design.md) for private threads, file transfer and host grants.
- Remove or change ownership independently of membership. Keep the actual speaker, origin and authority decision in the record.

## Capabilities

### New Capabilities

- `personal-nodes` — ownership, account confirmation, attribution and revocation without an organisation provider.

### Modified Capabilities

- `organisation` — signed owner assignments and their relationship to admissions and provider sign-ins.
- `node` — carry the source of a web request on the existing link.
- `rules` — recognise that source for narrowly scoped person rules.
- `node-chat` — distinguish a verified owner request from a node-only request.
- `web-chat-driver` — keep Rooms and Private in their organisation across devices, with separate access checks for each.

## Impact

This changes who a node can prove in blocks 2 and 3 of the control plane and how web conversations use that proof in block 7. It amends the provider-only assumption in the architecture and model. The hub, existing admission tokens and installations with no assignments keep their behaviour.

**New access.** An authorised machine can exercise an owner's applicable conversation rights, including existing history. Compromise of that machine can expose those rights. Operators review the identity, key, eligible grants and disclosure to member nodes before enabling it. No current grant is extended automatically.

**Rollout.** Upgrade the keeper and participating devices. Other nodes can keep reading membership updates while ignoring the separately signed owner extension. Clear assignments and publish a newer entry before downgrading the keeper. No histories are deleted. No new flag.

Out of scope are organisation SSO, group sync, changing Slack or Teams login, peer-to-peer SSH, sharing private chats with colleagues and transferring ownership of previous conversations.
