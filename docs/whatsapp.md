# WhatsApp

A chat driver that links CoachAven to a WhatsApp account as one of its linked devices, the way WhatsApp Web is linked
(OpenSpec `whatsapp-chat-driver`). It uses [Baileys](https://baileys.wiki), an unofficial WhatsApp Web client. To
people the bot is an ordinary WhatsApp contact: they write to it in a 1:1 chat, or add it to a group. It runs beside
another surface (`CHAT_SURFACES=whatsapp`), or alone (`orch whatsapp`). This page covers the mechanism; your numbers
and group ids live in your ops repo (`infra/<slug>/`).

> **Unofficial.** WhatsApp's terms do not allow unofficial clients, and a number running one can be banned. Give the
> bot a number of its own (a second SIM or an eSIM), never a personal one, and let it write only to people who expect
> it. A WhatsApp update can break the protocol until Baileys follows; the version is pinned in `package.json`.

## The model

- **One account per surface.** `WHATSAPP_NUMBER` is the bot's own number. It is linked once, by a pairing code. The
  session lives in the data directory (`whatsapp/session.db`, SQLite through `node:sqlite`); treat that file as a
  private key. Only one process may hold a session: a second one replaces the first (WhatsApp's code 440), and both
  stop.
  While connected, the bot shows as online: WhatsApp then sends the account's phone no notifications. The phone still
  shows every chat the bot holds; keep the bot's SIM in a phone of its own if that matters.
- **A chat belongs to one project.** A project lists the chats it serves in `whatsapp`:

  ```json
  { "slug": "shop",   "repos": ["acme/shop"],   "whatsapp": ["15550001111"] }
  { "slug": "design", "repos": ["acme/design"], "whatsapp": ["120363000000000001@g.us"] }
  ```

  A number is that person's 1:1 chat with the bot; a group id is that group. One project per chat (a chat listed
  twice fails the load); a project may serve several chats, each its own conversation. Each project keeps its own
  prompt (`projects.d/<slug>.md`), sandbox and memory, as on every surface. `/reload` applies a change.
- **Only the people the lists name.** The numbers in the `whatsapp` lists, and `WHATSAPP_OPERATORS`, are the people
  the surface reads. A message from anyone else is not read and not answered; the journal names the number once per
  run. In a 1:1 chat, the person is the chat's own number; in a group, any known person may call the bot.
- **Groups.** A group is one conversation. A mention of the bot starts or continues it, and so does a reply to one of
  the bot's messages; other talk in the group is not read. A known person who mentions the bot in a group no project
  serves gets one line with the group's id, to put in a project's `whatsapp` list. A 1:1 chat no project serves gets
  the same line, with the number.
- **This surface's projects.** The surface's tenant is the bot's number. With a `workspaces` block in the registry,
  list this surface's projects under that number, as a Slack workspace's are listed under its team id: the other
  surfaces then do not offer them, and this one offers only those.

## What differs for people

| Behaviour | On WhatsApp |
|---|---|
| Starting a task | Write in the 1:1 chat; in a group, mention the bot. |
| "Working" | 👀 on the message and WhatsApp's own "typing…" until the answer. No working message, no progress lines: nothing of the machinery is sent, a long task included. |
| The answer | A new message; 👀 is taken off. No ✅: the answer is the sign. ❌ on the message when the turn failed. |
| Buttons | None: `/steps` (the trail so far), `/cancel` (stop), `/new` (start the conversation afresh), `/session` (its repos, tools and PR). |
| Agent questions | Options are numbered; the person replies with the number, several with commas (`1,3`), one per question in order (`2 1`). |
| Commands | `/verb …`, as on Teams; `/aven verb …` works too. |
| Files in | Photos, documents and stickers, the caption as the task. Voice notes and videos are named in the prompt, not read. |
| Files out | The agent's outbox is sent into the chat: images as photos, the rest as documents (`OUTBOUND_FILES=1`). |
| Ratings | Not offered: there is nothing to press. |
| Held messages, proposed changes | Shown; Send, Dismiss, Apply are pressed in the web chat or Slack. |
| Private replies | In the chat asked in: a 1:1 chat is the person's own; in a group everyone sees the answer. |

## Running the WhatsApp surface

1. A number for the bot, with WhatsApp installed on a phone (a second SIM or an eSIM).
2. **`.env`** ([Configuration](configuration.md#slack-teams-the-web-chat-and-whatsapp)): `WHATSAPP_NUMBER`,
   optionally `WHATSAPP_OPERATORS`, and `whatsapp` in `CHAT_SURFACES`.
3. **The registry**: the `whatsapp` lists on the projects, and their entry under the bot's number in `workspaces` if
   the registry has that block.
4. Restart. The first start writes a line to the journal (and an operator alert where the installation has an alert
   channel): `WhatsApp: link the bot — … enter ABCD-EFGH`. On the bot's phone: *Settings → Linked devices → Link a
   device → Link with phone number instead*, and enter the code. The journal then says `WhatsApp linked as +…`.
   Later starts reuse the session.
5. To learn a group's id: add the bot to the group and mention it; it answers with the id.

If the bot is removed from the phone's linked devices, the surface stops and clears its session, with an alert: the
next start prints a new pairing code. WhatsApp keeps a linked device only while the phone is online now and then.
