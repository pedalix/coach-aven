# A WhatsApp chat driver

## Why

Some people would rather reach a project's agent from the chat on their phone than open Slack, Teams or the web chat.
WhatsApp is that chat for many of them. The Cloud API is Meta's official way for a business number to send and
receive messages. It fits CoachAven's driver seam the way Teams does: Meta POSTs to a webhook, the bot answers
through an HTTP API.

## What changes

- **A fourth chat driver, `whatsapp`** (`src/chat/whatsapp/`), selectable as a run mode (`orch whatsapp`) and beside
  another surface (`CHAT_SURFACES=whatsapp`). One business number per surface; every person is a 1:1 chat with it.
- **Only allowed numbers.** `WHATSAPP_ALLOWED` names the numbers whose messages reach the core; nobody else's is read.
  `WHATSAPP_OPERATORS` names the operators among them.
- **A project per message**, as in a Slack DM: the slug first, or a picker (buttons, or a list past three projects).
- **No edits on WhatsApp**, so a turn's working message is sent once and late (after `WHATSAPP_STATUS_DELAY_MS`), and
  every answer is a new message. Controls are reply buttons (up to three) or one list (up to ten rows), carrying the
  same control families the core already handles.
- **Dialogs become messages** (a trail, a ticket); the 👎 reason form is not offered.
- **Files in**: photos, documents and stickers. Files out: not yet.
- **Docs**: `docs/whatsapp.md`, the configuration table, the capabilities table; the WhatsApp Home's own
  cheat-sheet, tested against the Slack Home's verbs.
- **The rules**: `whatsapp:<number>` names a person of the WhatsApp chat, so `whatsapp` joins the words an
  organisation cannot be named (organisation spec).

## What does not change

Slack, Teams and the web chat; the core (`src/chat/core/`), which the driver reaches through `ChatDriver` only. An
installation without WHATSAPP_* settings runs as before.

## Not built

- **Templates**, and so anything the bot starts outside WhatsApp's 24-hour window: routines, the autofix watcher and
  ticket investigations are not offered on this surface (the Home says why).
- **Groups** (the Groups API caps a group at 8 participants and needs an Official Business Account).
- **Outbound files**, voice notes and videos.
- **An unofficial client** (a WhatsApp Web library, QR login): it would serve groups and need no public endpoint, but
  it breaks WhatsApp's terms and a number running it can be banned.

Block: chat drivers (`docs/architecture.md`, the surfaces people talk through). The model's words: a *who* on this
surface is `whatsapp:<number>`; no guard, invariant or story of `openspec/model/` changes.
