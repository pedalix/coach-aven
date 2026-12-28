## Context

Three different records matter. The web journal (src/chat/journal.ts) supplies messages, edits and positions. The chat binding and turn engine identify the running session and queue. The session-journal transcript restores Claude context in a replacement sandbox. A transcript alone cannot reconstruct a pending button, authorize a reader or attach a second client.

## Decisions

### D1. Keep execution on Laptop

Laptop owns the project, working directory, credentials, history and process. Mini renders a view over the existing sealed link. HostDriver still uses Laptop's HOST_SSH. Per-project SSH would put another controller in charge of the same workspace and require Mini to hold machine access. Copying transcripts to Mini would expose raw tool data and permit divergent resumes.

### D2. Bind a person and a device

From Laptop's local operator settings, select a verified provider subject linked to that operator's local web account, an admitted node key in a common organisation, a project and expiry. Show the machine-user warning and history scope before confirmation. Require fresh proof of both identities for linking. Never match by email, display name or Speaker supplied by Mini. Refuse unlinked local accounts until linked. Rejoining under a different key needs a new grant.

Represent this as a holder-side rule with conjunctive restrictions. Who is the verified owner from that node. What is the private project access or a session under it. Each ask carries authenticated provenance. Require run-host for host access, or ordinary open plus explicit private access for sandbox. Keep host projects outside organisation inventory. Resolve only grants for this caller through a separate private listing. No generic host open, delegation, configuration edits or risky tool approvals. Restrict grant changes to the local owner, a named operator for host. Record decisions with person, node, project, operation and outcome, excluding content.

Preserve nothingWithoutARule, rulesComeFromOwners and sessionActsAsOwner. Extend the guard and stories beside grantRevokedTest, leaveTakesItsRulesTest and sharedSessionTest before implementing. Remote ownership alone never passes. A compromised trusted Mini can act within the grant while it has proof. Bound that exposure by expiry and local revocation.

### D3. Two ways to view one private thread

Keep ordinary node-chat say/read/press and its per-node journals isolated. Add versioned private list/start/read/send/press asks over the same link. Resolve an opaque reference on Laptop to the existing local private web conversation and thread root. Verify owner and project before lookup results leave Laptop. Never accept a client-selected local chat key. Route through the same local engine with explicit remote provenance, including queued turns and restart replay. Never impersonate a local operator. Filter before pagination, including edits and file references. Mini keeps a per-login view in memory. Reauthorize waiting reads at delivery and clear the view on loss of access.

Persist a request ID scoped to owner, originating key, project and operation with the accepted mutation. Retries return its prior result after authorization. Reject reuse with different content. Serialize mutations on Laptop, consume a pending control once and reconcile optimistic UI by event ID. On uncertain recovery show pending status until reconciled. Use a holder-issued cursor, refresh from a scoped snapshot on gaps. Reuse the existing resume path only on Laptop. Never silently replace a lost session.

### D4. Files travel separately

Negotiate file support before showing controls. Reuse web upload limits and type checks, enforce the stricter peer limit, rate limits and aggregate staging quotas. Stage by principal, origin, project and conversation or pending start ID. Send bounded chunks below the encoded link limit with offset, total length and integrity check. Retry identical chunks only. Commit after complete verification and authorization, bind to one accepted message and use Laptop's normal inbox. Return opaque file references for authorized downloads from the holder's web store. No raw paths, local file URLs or bytes in journal events. Clean staging on abort, expiry and restart. Keep committed files under existing retention. Hub relays sealed traffic only.

## Delivery and rollback

Land the authority and private start path first, then files, then history and reconnect. Advertise only complete capabilities. A peer missing private support cannot fall back to ordinary chat for private requests. Revoke grants and disable file exchange to roll back. Preserve local threads and their original bindings.

## Pilot implementation and remaining differences

The two-machine web pilot uses one matched pair of expiring configuration files. See
[private access](../../../docs/web.md#private-access-between-two-machines). For installations without
an organisation identity provider, an explicitly trusted viewer node attests its own OIDC operator.
The holder verifies the node and the configured identity on every ask. This trust mode is weaker than
independent verification of the user's proof. It must remain an explicit choice.

The pilot sends a distinct private payload over an existing authorized project route. Its link record
names the carrier project. A separate holder log names the host turn. The grant is checked on top of
the route and does not change the generic rules table. A private web conversation has a single DM
binding per project. Public room threads are outside this binding. Both browsers read the same
holder journal. The viewer fetches incremental updates every two seconds and starts from the beginning
on reconnect. It hides command and private control replies. The pilot skips replay of queued private
requests after restart because their authorization callback cannot be recovered.

Further work includes the grant management UI, formal model checks, independent proof support,
multiple private sessions per project, durable recovery of queued requests, and end-to-end testing
of simultaneous actions and machine restarts. The change remains open.

## Organisation navigation

The web switcher uses the holder's own organisation for its local host projects and the grant's
organisation for the viewer's private link. Both can therefore appear alongside the same local
projects. A project with no own organisation keeps the node fallback. Grouping a host in this
navigation must leave the authority and the published room catalogue unchanged. The viewer's
stable address includes both peer and project. A sidebar activity request uses the grant check
and returns just a timestamp. Read positions remain local to each browser.
