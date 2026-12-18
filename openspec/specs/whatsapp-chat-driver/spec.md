# whatsapp-chat-driver Specification

## Purpose

Lets people reach a project's agent from WhatsApp: each chat — a person's 1:1 chat with the bot or a group — bound to one project, through a WhatsApp account the installation links as a device.

## Requirements

### Requirement: The surface links its own account

With `WHATSAPP_NUMBER` set, the WhatsApp surface SHALL link that account as a linked device, keeping its session in
the data directory; an unlinked account SHALL get a pairing code in the journal and the operator alert. Any other
`WHATSAPP_*` without `WHATSAPP_NUMBER` SHALL stop the boot.

#### Scenario: The first start

- **WHEN** the surface starts with no session
- **THEN** the journal shows a pairing code for the number, and the other surfaces run meanwhile

#### Scenario: Removed from the phone

- **WHEN** the bot is removed from the phone's linked devices
- **THEN** the surface stops, clears its session and alerts the operators; the next start shows a new pairing code

### Requirement: A project binds its chats

A project's `whatsapp` list SHALL bind chats to it: a number is that person's 1:1 chat with the bot, a group id that
group. The registry SHALL refuse a malformed entry and a chat bound to two projects.

#### Scenario: Two people, one group

- **WHEN** `shop` lists Mira's number, `support` Owen's, and `design` the team's group
- **THEN** Mira's chat reaches `shop` with its prompt, Owen's `support`, and the group `design`

#### Scenario: One chat, two projects

- **WHEN** two projects list the same number
- **THEN** the registry does not load, naming the number and both projects

### Requirement: Only the people the lists name are read

The surface SHALL read only the numbers the projects' `whatsapp` lists name and `WHATSAPP_OPERATORS`. Anyone else's
message SHALL reach nothing and get no answer; the journal SHALL name the number once per run.

#### Scenario: A stranger writes

- **WHEN** a number no list names writes to the bot twice
- **THEN** no turn starts, nothing is sent back, and one journal line names the number

### Requirement: A group is one conversation, called by mention or reply

In a bound group, a known person's mention of the bot SHALL start or continue the group's one conversation, and a
reply to the bot's message SHALL continue it; other messages SHALL NOT be read.

#### Scenario: Working together

- **WHEN** Mira mentions the bot with "let's sketch the landing page", then Owen replies to its answer "make the header taller"
- **THEN** both reach the same conversation of `design`, in order

#### Scenario: Talk among themselves

- **WHEN** the team writes in the group without mentioning or replying to the bot
- **THEN** nothing reaches the agent

### Requirement: An unbound chat tells its id

A known person who writes in an unbound 1:1 chat, or mentions the bot in an unbound group, SHALL get one line saying
the chat is not connected, with its id to bind.

#### Scenario: A new group

- **WHEN** the operator adds the bot to a new group and mentions it
- **THEN** the bot answers that the group is not connected, with the group's id

### Requirement: Words and numbers stand for buttons

`/cancel`, `/steps`, `/new` and `/session` SHALL do what Cancel, Show steps, Restart session and Session do on Slack,
as the person who wrote them. While an agent's question is open, a reply of option numbers SHALL answer it.

#### Scenario: A pick by number

- **WHEN** the agent asks which database to use with options 1–3, and Mira replies "2"
- **THEN** the question is answered with option 2

#### Scenario: Stop

- **WHEN** a turn is running and Mira writes `/cancel`
- **THEN** the turn is canceled, as by the Cancel button

### Requirement: Files go both ways

A photo, document or sticker SHALL reach the turn as an attachment, its caption as the text; a voice note or video
SHALL be named in the prompt. The agent's outbox SHALL be sent into the chat, images as photos.

#### Scenario: A screenshot

- **WHEN** Mira sends a screenshot of an error captioned "is this right?"
- **THEN** the turn runs on "is this right?" with the photo attached

### Requirement: The Home teaches WhatsApp's own verbs

The WhatsApp Home SHALL teach every command the Slack Home teaches as `/<verb>`, or name it among those the surface
lacks with the reason, and SHALL use none of Slack's channel words.

#### Scenario: A verb added to Slack

- **WHEN** a new `/aven <verb>` is added to the Slack Home and not to the WhatsApp one
- **THEN** the WhatsApp Home's test fails, naming the verb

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
