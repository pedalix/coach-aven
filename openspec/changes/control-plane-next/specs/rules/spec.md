## ADDED Requirements

### Requirement: The chat's gates ask the one check

Who starts a conversation, replies in one, reads along or runs an operator command SHALL be decided by the check:
`open` on the project for a new conversation, `write` on the session for a reply or a button, `see` on the project
to read along, `change` or `see` on the node for an operator command. Every reply and denial text SHALL stay as it
is. A message that starts a turn SHALL leave its line in the record.

#### Scenario: A node's operator and somebody's session

- **WHEN** `slack:* write project:shop` was revoked and Mira, an operator of `shop`'s node, replies in Sam's thread
- **THEN** no turn starts as his session's (`operatorNeedsTheRuleTest`); once she runs `/aven allow @Mira write
  session:thread:1733832000.1234`, it is taken, `rules` shows it to Sam under her name, and her next reply starts
  a turn (`operatorWritesTheRuleTest`)

#### Scenario: A message is an ask

- **WHEN** Sam replies in his own thread
- **THEN** the record has one line: `write`, the session, Sam, `done`, by the owner

#### Scenario: A derived rule of the chat revoked

- **WHEN** the home workspace is open, Mira, an operator, runs `/aven revoke slack:* write project:shop`, and Sam
  then replies in Owen's thread in `shop`'s channel
- **THEN** no turn starts, and Sam gets today's denial text

### Requirement: A person signed in on the node is covered by their organisation's rules there

A rule that names an organisation's member or group SHALL cover a person asking on the node itself while a
sign-in of theirs in that organisation is valid there, made from the chat or at the machine's own chat, as it
covers that person's ask from another node.

#### Scenario: A member asks on the node

- **WHEN** `laptop` holds `bluefin:group:support see project:caldora`, and Nora of that group, signed in to
  `bluefin` from `laptop`'s chat, runs `/aven rules project:caldora` there
- **THEN** she is shown `caldora`'s rules, by that rule

## REMOVED Requirements

### Requirement: The chat's gates decide who drives the chat

**Reason**: the gates and the accept lists ask the check, so a node has one decider.

**Migration**: none for an installation whose journal holds no `revoke` of a derived `open`, `write` or `see`
rule; one that does sees those revokes take effect in its chat on the release that carries this change.
