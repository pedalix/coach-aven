## MODIFIED Requirements

### Requirement: An organisation's name is not a word of the rules

Entry validation SHALL refuse the names `slack`, `teams`, `web`, `whatsapp`, `mcp`, `nodes`, `link`, `tool`,
`session`, `project`, `context` and `node`, the first words of a rule's text form, with a sentence that says so.

#### Scenario: A name the rules already use

- **WHEN** an entry is named `session`
- **THEN** it is refused, and the sentence says that `session` begins a rule's text form, where `session:<id>` names a session

#### Scenario: The WhatsApp chat's word

- **WHEN** an entry is named `whatsapp`
- **THEN** it is refused, and the sentence says that `whatsapp:<number>` names a person of the WhatsApp chat

#### Scenario: A linked installation's word

- **WHEN** an entry is named `link`
- **THEN** it is refused, and the sentence says that `link:<name>` names a linked installation
