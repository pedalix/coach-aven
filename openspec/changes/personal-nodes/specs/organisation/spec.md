## RENAMED Requirements

- FROM: `### Requirement: An organisation without a provider has nodes and no people`
- TO: `### Requirement: An organisation without a provider may recognise personal nodes`

## MODIFIED Requirements

### Requirement: An organisation's entry is one document signed with its key

An entry SHALL contain name (`[a-z0-9-]{1,32}`), key, number (integer from 1), at, removed node keys and optionally a provider (HTTPS issuer without user, query or fragment, clientId, operators group, optional groupsClaim default `groups` and signInHours 1–24 default 12). The key SHALL sign every field and separately sign any owner extension bound to that signature. Missing, unknown and invalid fields SHALL be refused in one sentence naming them.

#### Scenario: A complete entry

- **WHEN** `{"name": "bluefin", "key": "<Bluefin's public key>", "number": 2, "at": "<time>", "issuer": "https://id.bluefin.example", "clientId": "aven-nodes", "operators": "aven-operators", "removed": [], "sig": "<signature>"}` is read
- **THEN** it is accepted, with `groupsClaim` `groups` and `signInHours` 12

#### Scenario: An entry without a provider

- **WHEN** Harbor's entry holds none of the provider's fields
- **THEN** it is accepted, and names no provider

#### Scenario: Half a provider

- **WHEN** an entry carries `issuer` and `operators` without `clientId`, or `groupsClaim` without `issuer`
- **THEN** it is refused, and the sentence names `clientId`, or `issuer`

#### Scenario: A misspelt field

- **WHEN** an entry carries `"operator": "aven-operators"` instead of `operators`
- **THEN** it is refused, and the sentence names `operator` as unknown and `operators` as missing

#### Scenario: An issuer without TLS

- **WHEN** an entry's issuer is `http://id.bluefin.example`
- **THEN** it is refused, and the sentence names `issuer`

#### Scenario: A field changed after the signing

- **WHEN** somebody changes the `groupsClaim` of Bluefin's entry from `groups` to `roles`, or takes `stray`'s key out of its removed keys
- **THEN** the signature does not verify, and no node takes the entry

#### Scenario: A changed owner

- **WHEN** a node edits the version, owner, node key or assignment generation in the entry after signing
- **THEN** the extension fails verification and establishes no owner

#### Scenario: Incompatible identities

- **WHEN** an entry carries both owner assignments and a provider
- **THEN** the receiver rejects the assignments and applies a valid base entry independently

### Requirement: An organisation without a provider may recognise personal nodes

Where an organisation names no provider, `aven login <organisation>` and `/aven login <organisation>` SHALL be refused in one sentence saying so without writing anything. Its members still count as `nodes:<org>`. Only a verified personal node request for a web conversation SHALL establish the assigned person in that organisation. It SHALL establish no groups.

#### Scenario: Nobody signs in

- **WHEN** Sam types `/aven login harbor` in `server`'s chat, and Harbor's entry names no provider
- **THEN** he is refused in one sentence that says that Harbor's entry names no identity provider, and nothing is written

#### Scenario: Rules name its nodes

- **WHEN** `laptop` holds `nodes:harbor open project:harborsite`, and `server`, an unassigned member node of `harbor`, asks about `harborsite`
- **THEN** the node rule counts for this ask and no rule naming a person or group of `harbor` matches it

#### Scenario: The same person on two devices

- **WHEN** Owen confirms the web account on each of two devices assigned to him by Harbor
- **THEN** either device can identify Owen for eligible web asks and neither creates a Harbor sign-in

### Requirement: Member nodes and proven groups

A node SHALL accept another as a member only if its admission verifies under the pinned key, names the envelope sender and signing key, and the current entry has not removed that key. It SHALL refuse every ask from other nodes. Verify each ask anew. Only a valid provider proof on that ask SHALL establish groups. A verified personal node request may identify the assigned person for that web conversation alone.

#### Scenario: A new machine is a member node

- **WHEN** Owen joined `vm` to `bluefin` with its admission, `vm` presented it to `server` and `laptop`, and Owen then signed in on `vm`
- **THEN** both count `vm` as a member node of `bluefin` from its admission, and prove Owen's groups for each ask from `vm` that carries his proof

#### Scenario: Another node's admission

- **WHEN** `stray` presents `vm`'s admission in an envelope signed with `stray`'s own key
- **THEN** `server` does not count `stray` as a member node: the admission names another key

#### Scenario: Another node's name

- **WHEN** the hub gives `stray`, a member node of `bluefin`, the name `server`, and `vm` gets an envelope from `server` with the admission and the signature of `stray`
- **THEN** `vm` does not count it as `server`: the organisation admitted that key under the name `stray`

#### Scenario: An admission of another organisation of the same name

- **WHEN** `stray` presents to `server` an admission to Eve's organisation named `bluefin`
- **THEN** it does not verify under the key `server` pinned for `bluefin`, and `server` does not count `stray` as a member node

#### Scenario: A removed node keeps asking

- **WHEN** `server` holds an entry that names `stray`'s key as removed, and `stray` asks it in Sam's name with a valid proof of Sam
- **THEN** `server` refuses the ask, whatever proof it carries

#### Scenario: A proof from a node that is no member node

- **WHEN** `stray`, which holds no admission to `bluefin`, asks `server` in Sam's name with a valid proof of Sam
- **THEN** `server` refuses the ask

#### Scenario: After signing out

- **WHEN** Sam typed `/aven logout bluefin` on `server`, and a session of his there then asks `laptop`
- **THEN** the ask carries no proof of Sam, and `laptop` proves nothing about him, whatever it verified a minute before

#### Scenario: A phished sign-in proves one person

- **WHEN** Sam signed in on `stray`, a member node of `bluefin`, and `stray` then asks `server` once in Sam's name and once in Mira's
- **THEN** `server` proves Sam's groups for the first ask and nothing for the second

#### Scenario: A member in no group

- **WHEN** Owen's rule on `server` lets `bluefin:mira@bluefin.example` watch his session, and Mira asks from `laptop` with a proof that names no group
- **THEN** `server` proves Mira a member and lets her watch while that proof is valid, and refuses her once it ended

#### Scenario: A sign-in ends and the node stays a member

- **WHEN** every sign-in on `vm` in `bluefin` has ended
- **THEN** `server` still counts `vm` as a member node, and proves nobody of Bluefin on its asks until somebody signs in on `vm` again
