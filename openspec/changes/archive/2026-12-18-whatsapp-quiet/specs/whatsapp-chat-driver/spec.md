## REMOVED Requirements

### Requirement: The working message is edited, the answer is new

**Reason**: on WhatsApp the working message is machinery a person does not want to read.
**Migration**: none; the requirement "A turn shows typing, then the answer" replaces it.

## ADDED Requirements

### Requirement: A turn shows typing, then the answer

A turn SHALL send no working message: while it works, the chat SHALL show WhatsApp's "typing…" and 👀 on the person's
message. Its answer SHALL be a new message, with 👀 taken off and no ✅; `/cancel` and `/steps` SHALL still reach it.

#### Scenario: A turn with many steps

- **WHEN** a turn's status changes ten times, then it answers
- **THEN** the chat shows "typing…" meanwhile, then the answer, and nothing else

#### Scenario: A long turn

- **WHEN** a turn works past the soft deadline
- **THEN** no background notice is sent; "typing…" goes on until the answer

#### Scenario: A restart in the middle

- **WHEN** the bot restarts while a turn works, and the recovered turn answers
- **THEN** the answer is sent to the chat

### Requirement: The account's phone stays quiet

While connected, the surface SHALL show the bot as online, so that WhatsApp sends the account's phone no notifications.

#### Scenario: A message to the bot

- **WHEN** someone writes to the bot while it is connected
- **THEN** the bot answers, and the phone that holds the bot's number does not ring
