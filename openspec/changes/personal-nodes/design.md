## Context

The web pilot proves that both displays can use one holder journal. Its local grant pairs one OIDC subject with one local user through an unrelated open project. Identity, project access and routing have different lifetimes. We can replace that pairwise identity check without changing how either device logs in.

The following commands describe the proposed interface. The example uses fictional names. An organisation is identified by its pinned key even when two installations use the same local name.

| Organisation | Node | Organisation owner assignment | Eligible local web account |
| --- | --- | --- | --- |
| Bluefin | laptop | owen@example.org | the single loopback account |
| Bluefin | mini | owen@example.org | one confirmed OIDC issuer and subject |
| Bluefin | server | none | ordinary authentication |
| Harbor | laptop | none | ordinary authentication |

### What is established at each step

| Step | Evidence | What it establishes |
| --- | --- | --- |
| Join | The device presents its name and public key. The keeper checks the fingerprint and signs an admission. | That key is admitted under that node name. |
| Assign | The keeper chooses the person and signs an entry naming the device key and owner. | The organisation trusts the device to represent that person for web chat. This is an administrative decision. |
| Confirm | The designated operator confirms from their existing local web session. | Which account on this device may use the assignment. |
| Use | The holder checks the signed request, active admission, owner generation and local permissions. | Whether this operation may run now. |

Admission and assignment can happen in one command. The new device supplies the code. The accepting operator supplies `--owner`. The org signature attests that decision. It does not independently establish who owns the hardware or controls the email address. A node may join without any person being named.

## D1. Assign an owner at the organisation

On the node keeping the organisation key, a named operator can use the existing admit flow or assign an already admitted machine, including the keeper itself.

```sh
aven org admit bluefin <node-code> --owner owen@example.org
aven org owner bluefin laptop owen@example.org
aven org owner bluefin mini owen@example.org
aven org owner bluefin server
aven org owner bluefin mini --clear
aven org remove bluefin mini
```

The two-argument owner command inspects. The last two commands are alternatives. Clearing leaves membership intact. Removal ends membership and its assignment together. Plain admit remains compatible and cannot change an existing owner. The keeper shows the node name, key fingerprint, old and new identity, affected local rights and the fact that remote grants may also match. Changes need an explicit confirmation. Unknown rights elsewhere must be reported as unknown.

Keep the permanent admission as it is. Keep optional assignments in a signed extension beside the current entry in the same pin. Each row contains an admitted node name, signing key, canonical organisation person name and the entry number that established that binding. Only the keeper writes rows. A single key has at most one owner per organisation. An identical request is a no-op. Clearing and later restoring a binding creates a new generation. An unrelated change preserves existing binding generations.

Use the same canonical email spelling as person rules. Here the address is an operator-assigned identifier. It proves no mailbox access. Every member that receives the signed entry can read the address. State that before confirmation. Keep the local OIDC subject, login tokens and chat identifiers on the device. Never put them into the organisation entry.

Use the existing signing and parsing modules. Specify deterministic ordering by key and a distinct version for entries with owner rows. Reject duplicate keys or names, removed keys, invalid person names, future generations, simultaneous provider fields and owner rows, and entries too large for admission and link transport. Check size before any write. Preserve the byte representation of legacy entries with no owner rows. A failed operation cannot leave a partial admission or owner binding. Recovery must preserve the latest entry number and signature.

The extension has its own signature domain, `coach-aven-owners/1`. Its signed payload includes the exact base entry signature and the sorted key, name, person and generation of each assignment. A change signs a newer base even if no member changed. Keep the existing admission code, token and entry format. The sealed introduction can carry the extension alongside the entry for a known member. A verified member can also receive it in an introduction reply. An older reader ignores this optional field and sees every membership revocation. A newer base alone invalidates prior owner evidence. A valid extension may fill in the same base after a legacy relay delivered it. Limit the extension to 64 rows and 16 KiB of row data.

## D2. Confirm one local web account

An assigned node's named web operator sees the proposed identity, organisation and node fingerprint under **Nodes**. On a member without the organisation key this panel offers only local confirmation and disconnect. It gives no admission controls. They confirm once from the intended web account. A CLI-only installation can inspect the assignment but cannot assert a web user. Local confirmation stores the organisation key and current stay, device key, binding generation, local web auth mode and either the single local account or the authenticated issuer and stable subject. The entry names the only possible owner. A browser cannot supply that owner.

For `WEB_AUTH=none` require the supported single-user loopback deployment with `local` explicitly named. For `link` require its authenticated local session. For `oidc` use the authenticated issuer and subject. Version one requires one specifically named operator at confirmation. A wildcard or multiple candidates cannot claim the assignment. Require a still-valid session of that operator on each request. A second operator cannot replace an existing binding by signing in. Disconnect locally before rebinding. A changed login mode, issuer, designated subject, organisation stay, device key or assignment generation invalidates confirmation. Sign-out ends the browser's use immediately. A later sign-in to the same account can use the still-current confirmation.

## D3. Decide who asked

Use a typed source on the server. It comes from the authenticated web handler. No generic API that accepts an actor name can construct a trusted owner request. A device can still be a shared Slack bot, scheduler and agent host.

| Request | Identity at the deciding node |
| --- | --- |
| Explicit valid organisation provider proof | Existing provider person and groups |
| Failed, expired or conflicting proof | Reject the attempted personal operation |
| Confirmed web user, matching active assignment, no organisation provider | Organisation person with no groups and the authenticated source node |
| Other web user or unassigned node | Existing local identity or existing node-only route, with no owner rights |
| Slack, Teams, WhatsApp, CLI, MCP, webhook, poller, routine, agent or delegated task | Existing surface or service identity, with no inherited device owner |

Version one supports assignments only in organisations without a provider. The viewing machine's own web OIDC login is independent of this restriction. Before configuring an organisation provider, clear assignments and review person rules. Disabling a provider restores no assignments. Neither path retries a failed personal operation as an ordinary node action.

### Moving to an organisation provider

Keep the device admissions. Require a fresh organisation sign-in under the configured provider and verify its proof for the person on each ask. Existing organisation rules still match verified email addresses, so review those rules before changing modes. Keep personal journal links and host grants scoped to their original source of identity. Even an identical email in a new proof cannot transfer them. Continuing an old private journal requires the local owner to confirm the new proven identity and the holder to authorise access again. A future flow for proving an assignment could require a sign-in on the named device and bind the result to that key and generation. Automatic conversion and that additional flow are outside this change.

A request identifies the organisation, holder, project, operation and conversation target inside the existing sealed link. Include a web-owner marker and binding generation. Derive the person from the receiver's current signed entry and the actual authenticated sender key. Ignore labels for attribution. Reject conflicting identities, session-originated asks, mismatched keys, stale generations and unexpected operations. Verify membership, current authority and target before returning data or performing work. Old peers get no private payloads until the capability is confirmed.

**Trust limit.** A compromised assigned device can assert its assigned owner without the human present. A receiver cannot observe the remote browser. It can constrain that claim to this organisation, key, person and set of operations. The origin enforces login separation. A shared server that cannot be trusted with that responsibility must stay unassigned. Operators of the organisation key can assign a new device to an existing identity. Holders must explicitly authorise each device that may run host commands.

## D4. Rules and continuity

- **Who** is the organisation person plus evidence of the sender and source. A local web account and a provider identity with the same spelling are distinct until explicitly linked.
- **What** is the holder's actual project, conversation, message or file. Resolve the project with the holder key and slug. The organisation key scopes the lookup. A local alias, project slug alone or browser conversation id cannot redirect an ask.
- **Rule** remains the holder's decision. A binding can satisfy an explicit person match for eligible web conversation operations. It cannot satisfy group, local operator, administration, proposal, risky approval or tool-call checks. A node-wide rule never suffices for private access. A personal node's human may independently hold local operator rights.
- **Ask** is checked at discovery, reads and delayed delivery, new turns, queued starts, interactive replies, cancellation and each file transfer step. A session still acts as its existing owner. Keep its actual speaker and the named source node separately. No owner evidence propagates into a tool invocation or a new autonomous turn.

Use the [continuity change](../cross-node-continuity/design.md) for private threads, local consent for prior history, the file protocol and the additional host execution check. Replace the pilot's `via` carrier with a direct ask about the real project. For a sandbox, an explicit person `open` rule can admit the person to the holder's web room. Private access also requires that person's private grant and a matching journal. For a host, use the holder's own organisation for navigation and the named operator's explicit grants for that device and project. A time-limited run-host grant for the same operator is mandatory for execution in either view. Organisation membership and generic `open` rules never allow host execution. This leaves the host driver configuration and the agent's own authority unchanged.

### The web view on both devices

The holder resolves an opaque address against the organisation key, holder key, project slug, Room or Private, and the thread root. Private also includes the organisation person. Keep a single authorised holder journal, queue and session binding per thread. Local and remote views use the same thread ids, messages and control decisions. Deduplicate retried posts and attachment commits. A new private conversation binds to the verified person at creation. Linking existing private history requires the local owner's consent. The local user can review history scope before giving remote access. No per-project identity file or Room sharing switch is needed.

Display authorised rooms under **Rooms** and private conversations under **Private** in the selected organisation. Show the remote holder next to the project. Discover and authorise each view separately. Avoid duplicate links when both a personal view and a pilot link exist. Keep ordinary node-only conversations accessible separately under their original addresses, with their original audience. Never merge them into the holder's web room. A grant for ordinary node chat alone cannot publish the holder's existing room. Show offline status for a previously authorised personal view, suspend reads and clear the in-memory view on disconnect. Reauthorise before using a cursor on reconnect.

## D5. Revocation and audit

The new signed entry travels through ordinary organisation propagation. A holder offline during removal can accept a stale assignment until it hears the newer entry, exactly as with membership today. Show the applied entry number. Never promise instantaneous global revocation. Let a named operator block a sending key locally for the organisation using `aven org owner <org> <node> --block` or `--unblock`. Persist that block across restarts and check it before any personal read, delivery or action until explicitly lifted.

On observing a removal or changed assignment, close affected reads, discard pending private files, block queued starts, invalidate saved references and stop returning history. Running work remains controllable on its holder. A device with another valid assignment for the original owner continues working. Never change the owner of existing transcripts or map an old local account's history to a new assignee. Reassignment on a single-user machine needs a new empty local identity or an explicit local recovery decision before private access resumes.

Audit assignment changes and decisions with organisation id, entry number, binding generation, source node and fingerprint, person, actor source, holder, target, verb and outcome. Exclude credentials, message text, attachments and login tokens.

## D6. Compatibility and rollout

1. Upgrade the keeper and both participants in a personal conversation. A member that only needs ordinary node chat can run an earlier release. A legacy writer can discard a local extension, in which case personal access fails closed until an updated peer supplies a matching extension.
2. With no assignments, preserve existing rules and provider sign-ins. Keep the time-limited pilot until an operator deliberately replaces it or it expires. Never import it as permanent consent. For a migrated route disable pilot fallback, including after clearing the owner.
3. Preview effective access on the holder, confirm devices and explicitly bind eligible existing journals. Never copy or merge journals or issue two turns to compare results.
4. To roll back, clear assignments, publish a newer compatible entry, verify adoption and drain in-flight requests before downgrading. Revocation cannot recall files already downloaded or undo commands. Keep membership and local histories.

## D7. Model and alternatives

The first rollout keeps the rule kernel unchanged. The adapter verifies the device before presenting the person to the named project rule. The separate stories in `openspec/model/personalNodes.qnt` check the origin and holder decisions, including the limits of trusting a compromised viewer. They do not model message delivery. The integrated model remains a follow-up.

Keep the membership guard `accepts` independent. Extend `covers` and `allowed` in the formal model with an authenticated owner source, current binding generation and a conversation-only operation guard. Check `nothingWithoutARule` for this new evidence. Preserve `onlyTheKeyAdmits`, `organisationsDoNotMix`, `rulesKeepToTheirPin`, `onceAndReallySent`, `sessionActsAsOwner`, `onlySpeakersCause` and `riskyWasApproved`. Keep `removalWaitsTest` and `removedNodeTest` and add personal-device stories beside `localIsLocalTest` and `shareIsPersonalTest`. Include a rogue assigned device in the model and demonstrate the limit in D3.

A global single-user flag cannot distinguish the Mini's Slack users. A permanent admission carrying an owner cannot be cleared independently. Pairwise identity files repeat the same trust decision for every project. An organisation provider remains the preferred future source for people using shared machines.
