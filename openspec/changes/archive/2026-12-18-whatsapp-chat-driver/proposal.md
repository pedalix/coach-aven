# A WhatsApp chat driver

## Why

People should be able to reach a project's agent from WhatsApp, the chat already on their phone. The motivating use: a
parent gives each child a 1:1 chat with an agent of their own (its own prompt and limits), and shared groups where
the family works on something together. Each chat should be configured, not chosen per message.

## What changes

- **A fourth chat driver, `whatsapp`** (`src/chat/whatsapp/`): `orch whatsapp`, or `CHAT_SURFACES=whatsapp` beside
  another surface. It links a WhatsApp account of its own (`WHATSAPP_NUMBER`) as a linked device through Baileys, an
  unofficial WhatsApp Web client; to people it is an ordinary contact.
- **A project binds its chats**: `"whatsapp": ["<number>", "<group id>@g.us"]`. A number is that person's 1:1 chat, a
  group id a group; one project per chat. No new kind of project: a project bound to one person's chat is theirs.
- **Who is read** follows from the same lists: the numbers they name, and `WHATSAPP_OPERATORS`. Nobody else's message
  is read or answered.
- **Groups**: one conversation per group; a mention or a reply to the bot starts or continues it. A known person who
  calls the bot in an unbound chat is told its id.
- **Text only**: a working message edited in place, the answer as a new message; `/steps`, `/cancel`, `/new`,
  `/session` instead of buttons; an agent's question answered by number.
- **Files** both ways: photos and documents in; the agent's outbox out.
- **Docs**: `docs/whatsapp.md`, the configuration tables, the capabilities table, the WhatsApp Home's own
  cheat-sheet. `whatsapp` joins the rules' first words (`whatsapp:<number>`), so no organisation may be named so.

## What does not change

Slack, Teams, the web chat and the core (`src/chat/core/`), reached through `ChatDriver` only. An installation without
`WHATSAPP_*` runs as before.

## Not built

- **WhatsApp's official Cloud API.** It shows the bot as a business account, offers groups only to Official Business
  Accounts (8 people), lets the bot write first only within 24 hours of a person's message, and its terms bar
  general-purpose AI assistants since 2026-01-15. The linked device has none of these limits; its risk is a ban of
  the bot's number, which a number of its own contains.
- **Hard limits for a project's agent** (fewer tools for a child's project): the prompt sets the behaviour; tool
  limits are a separate change.
- Voice notes, videos, polls as buttons, ratings.

Block: chat drivers (`docs/architecture.md`). The model's words: a *who* on this surface is `whatsapp:<number>`; no
guard, invariant or story of `openspec/model/` changes.
