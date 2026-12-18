# whatsapp-chat-driver Specification

## Purpose

Lets people reach a project's coding agent from a 1:1 WhatsApp chat with the installation's business number, over the Cloud API, with only the numbers the installation allows.

## Requirements

### Requirement: The WhatsApp surface runs on its settings

An installation SHALL run the WhatsApp surface as `orch whatsapp` or with `whatsapp` in `CHAT_SURFACES`, given
`WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` and a non-empty
`WHATSAPP_ALLOWED`. A partial set SHALL stop the boot, naming what is missing.

#### Scenario: A token without the rest

- **WHEN** only `WHATSAPP_TOKEN` is set
- **THEN** the boot stops, naming `WHATSAPP_PHONE_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` and `WHATSAPP_ALLOWED`

#### Scenario: An operator who may not write

- **WHEN** `WHATSAPP_OPERATORS` names a number `WHATSAPP_ALLOWED` does not
- **THEN** the boot stops, naming that number

### Requirement: Only signed webhooks are read

The surface SHALL answer Meta's subscription handshake only for its verify token, and SHALL read a webhook POST only
when its `X-Hub-Signature-256` is the HMAC-SHA256 of the raw body under the app secret; any other POST SHALL get 401
and reach nothing.

#### Scenario: A forged batch

- **WHEN** a POST arrives at `/api/whatsapp` with no signature, or one under another secret
- **THEN** it gets 401 and no message of it reaches the core

#### Scenario: The handshake

- **WHEN** Meta sends `hub.mode=subscribe` with the configured verify token and a challenge
- **THEN** the surface answers 200 with the challenge; with another token, 403

### Requirement: Only allowed numbers reach the core

A message, command or tap from a number not in `WHATSAPP_ALLOWED` SHALL reach no gate, picker or handler and SHALL get
no reply; the journal SHALL say so once per number and run.

#### Scenario: A stranger writes

- **WHEN** a number not in `WHATSAPP_ALLOWED` writes "hello" twice
- **THEN** no turn starts, nothing is sent to it, and one journal line names the number

### Requirement: A message acts once

Each inbound message SHALL act at most once, however often Meta delivers the batch that holds it.

#### Scenario: A redelivered batch

- **WHEN** Meta delivers the same message id twice
- **THEN** one turn starts

### Requirement: Every chat is a direct conversation

A message from an allowed number SHALL be a direct conversation of that number, choosing its project as a direct
message does on Slack: the only project, the slug first, or a picker.

#### Scenario: Two projects, no slug

- **WHEN** an installation with `shop` and `blog` gets "why is the login slow?"
- **THEN** the person gets a picker of `shop` and `blog`, and the question runs once one is picked

#### Scenario: The slug first

- **WHEN** the message is "shop why is the login slow?"
- **THEN** a turn of `shop` starts on "why is the login slow?"

### Requirement: The working message is late and answers are new messages

A turn's status SHALL NOT be sent at first. A turn still working after `WHATSAPP_STATUS_DELAY_MS` SHALL send one
working message with Show steps and Cancel. An answer, a cancel notice or a decided card SHALL be a new message;
status ticks SHALL send nothing.

#### Scenario: A quick turn

- **WHEN** a turn answers in five seconds
- **THEN** the chat shows 👀 on the person's message, the answer, then ✅ — no working message

#### Scenario: A long turn

- **WHEN** a turn is still working after twenty seconds and its status ticks ten more times
- **THEN** one working message is sent, with 🧭 Show steps and ✖ Cancel, and the answer follows as a new message

### Requirement: Controls are buttons or one list

A message's controls SHALL be reply buttons while they are three at most, else one list of at most ten rows; each
SHALL carry the core's control family and value, and a tap SHALL run that family's handler.

#### Scenario: Four projects to pick from

- **WHEN** the picker offers four projects
- **THEN** they come as a list, and tapping `shop` runs the picker's handler with `shop`

#### Scenario: A multi-choice question

- **WHEN** the agent asks a question with twelve options, several to pick
- **THEN** the list starts with Submit, and each pick sends the question again with its picks marked ✅

### Requirement: Dialogs become messages

Show steps and Full ticket SHALL send their content as a message. The 👎 reason form SHALL NOT be offered: the verdict
SHALL be recorded and the tap acknowledged with a reaction.

#### Scenario: A thumbs-down

- **WHEN** a person taps 👎 Missed under an answer
- **THEN** the verdict is recorded, the tap gets 🙏, and no form is sent

### Requirement: Files come in, not out

A photo, document or sticker SHALL reach the turn as an attachment with its caption as the text. A voice note or
video SHALL be named in the prompt and not fetched. The surface SHALL declare no outbound files.

#### Scenario: A screenshot with a caption

- **WHEN** a person sends a photo captioned "this error"
- **THEN** the turn runs on "this error" with the photo attached

### Requirement: The Home teaches WhatsApp's own verbs

The WhatsApp Home SHALL teach every command the Slack Home teaches as `/<verb>`, or name it among those the surface
lacks with the reason, and SHALL use none of Slack's channel words.

#### Scenario: A verb added to Slack

- **WHEN** a new `/aven <verb>` is added to the Slack Home and not to the WhatsApp one
- **THEN** the WhatsApp Home's test fails, naming the verb
