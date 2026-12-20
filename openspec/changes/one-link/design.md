# Design — one link

## D1. The link table

One question answers "is this installation linked, and by which keys": the pins of `hub.peers.json` and the member
nodes of held organisations (the table of nodes in `state.json`), pins first, as `openingKeys`, `sealBox` and the
hub's allow list already read them (`src/messaging/peers.ts`). A pinned peer that is also a member node is one link.
A key the hub lists and nobody pinned or admitted is no link.

## D2. Asks over a pair

The link's receiving order (`src/messaging/link.ts`) drops a `do` that names no organisation, and `prepare` refuses to
send one. A `do` with no organisation from a pinned peer is now admitted: the kernel's `Proven` carries `org: ''` and
the peer, as `rules.ts` already reads it (`f.peer`). Sending one to a pinned peer is allowed the same way. Everything
else of the order stays: the seal, the signer's key, the deadline, the record.

## D3. Who a pair's ask is

A rule that covers an ask from a linked installation with no organisation names it `link:<name>`: everyone that
installation speaks for. As `nodes:<org>`, it is that installation's word about its people; a rule naming a person
of an organisation still needs a sign-in's proof. `link:` joins the rules' first words (so no organisation may be
named `link`).

## D4. Agent tasks over any link

`messaging.accept` is read for a member node's task as for a pinned peer's: the sender's installation must be linked,
and the accept list must name it. Tasks keep their durable outbox; asks keep their deadline.

## D5. Pairing

`aven link` prints a code: the installation's name, its signing and box keys, base64url, and a six-group fingerprint
of the signing key. `aven link <code>` checks the code, shows the name and fingerprint, asks for a yes, and writes the
entry into `hub.peers.json` (the same format an operator writes by hand today); the running bot reloads its pins
through the control channel. `aven unlink <name>` removes the entry; open tasks end `failed: peer removed`, as today.
The pins stay configuration: `npm run ops -- <slug> import` brings them into the ops repo.

Rejected: one paste instead of two, by trusting the key the hub lists for a name — the hub vouches for nobody
(a settled decision).

## D6. The web

The rail lists, after the organisations, one entry per linked installation that opens something to this one and is in
no held organisation: its name, its projects. A conversation there is node-chat's, keyed by the pinned signing key
(today `keyOf` reads only the table of nodes).

## D7. What needs `RULES=1`

The deciding installation of a conversation, a call or a change needs `RULES=1`, as today. The asking side's link runs
without the plane where it only sends agent tasks; it needs the plane to ask anything else, as today.
