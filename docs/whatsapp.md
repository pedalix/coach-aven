# WhatsApp

A chat driver over the WhatsApp Business Platform's **Cloud API** (OpenSpec `whatsapp-chat-driver`). People write to
the installation's business number in a 1:1 chat. They get the same turn engine, the same sandboxes and the same
`/verb` commands as on the other surfaces. It usually runs beside another surface (`CHAT_SURFACES=whatsapp`); `orch
whatsapp` makes it the default one. This page covers what differs and how to set it up. It describes the mechanism
only: your number, ids and tokens live in your ops repo (`infra/<slug>/`).

## The model

- **One business number per surface.** Its phone number id is the surface's tenant. Every person is a 1:1 chat with
  it, and the conversation id is the person's number. Groups are not served. The Cloud API's Groups API caps a group
  at 8 participants and needs an Official Business Account.
- **Only allowed numbers.** A public number takes messages from anyone, so `WHATSAPP_ALLOWED` lists the numbers whose
  messages reach the bot. Anyone else's message is not read: one journal line per number and run, and no reply.
  Operators (`WHATSAPP_OPERATORS`) are allowed numbers with the operator verbs.
- **A project per message.** As in a Slack DM: with one project there is nothing to choose. With several, the message
  starts with the project's slug (`shop fix the login bug`), or the bot sends a list to pick from. Each project is its
  own conversation (`whatsapp:dm:<number>:<slug>`), with its own session.
- **Meta dials in.** Meta POSTs each batch to `https://<host>/api/whatsapp`. The surface listens on
  `127.0.0.1:WHATSAPP_PORT` (default 3979), and your reverse proxy is the public face, as for Teams. Every POST must
  carry `X-Hub-Signature-256`, the HMAC of its body under the app secret; anything else gets 401 and is not read. The
  listener answers 200 at once and handles the batch afterwards. A batch Meta delivers again (same message ids) acts
  once.

## What differs for people

| Behaviour | On WhatsApp |
|---|---|
| Starting a task | Write to the number; with several projects, the slug first or a pick from the list. |
| "Working" | 👀 on the person's message at once. A turn still running after `WHATSAPP_STATUS_DELAY_MS` (20 s) sends one *⏳ working* message with *🧭 Show steps* and *✖ Cancel*. |
| The answer | Always a new message: the Cloud API cannot edit a message the bot sent. Status ticks are not sent. |
| Buttons | Up to three reply buttons under a message; more controls (a project list, a long question) become one list of up to ten rows. The control's family and value ride in the reply's id, the same families as Slack. |
| Agent questions | The options are numbered in the text and tappable. A multi-choice question starts with *Submit*, and each pick is sent again with ✅ marks. |
| Dialogs | None. *🧭 Show steps* and *🔍 Full ticket* arrive as messages. *👎 Missed* records the verdict without the reason form; the tap gets a 🙏. |
| Rating counts | Not shown: the answer cannot be re-rendered. |
| Private replies | Every chat is 1:1, so every reply is private. |
| Files in | Photos, documents and stickers, with the caption as the task. Voice notes and videos are named in the prompt, not read. |
| Files out | Not yet (`outboundFiles: no`). |
| Commands | `/verb …` (`/status`, `/memory`, …); `/aven verb …` works too. Scheduling, routines and autofix are not offered: see below. |

**The 24-hour window.** WhatsApp lets a business start a message only within 24 hours of the person's last message.
Outside it, only an approved template goes through, and this driver sends none. So nothing the bot sends on its own
clock is promised here: routines, the autofix watcher, ticket investigations. A send refused for this reason is
journaled with Meta's code `131047`. An answer to a message is always inside the window.

## Running the WhatsApp surface

1. **Meta side** (once, in the Meta business portfolio that owns the number):
   - Create an app of type *Business* and add the WhatsApp product.
   - Add the phone number, or use the test number while trying it out.
   - Create a **system user** with `whatsapp_business_messaging` (and `whatsapp_business_management`) on the WhatsApp
     Business Account, and generate a token that does not expire.
   - Under *WhatsApp → Configuration*, set the callback URL to `https://<host>/api/whatsapp` with a verify token of
     your own, then subscribe to the **`messages`** field.
   - Note the app secret (*App settings → Basic*) and the number's *Phone number ID*.
2. **Reverse proxy**: route `/api/whatsapp` to `127.0.0.1:3979` over TLS. The handshake is a GET to the same path.

   ```nginx
   location /api/whatsapp { proxy_pass http://127.0.0.1:3979; proxy_set_header Host $host; }
   ```

3. **`.env`** ([Configuration](configuration.md#slack-teams-the-web-chat-and-whatsapp)): `WHATSAPP_TOKEN`,
   `WHATSAPP_PHONE_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ALLOWED` (for example
   `15550001111,15550002222`), optionally `WHATSAPP_OPERATORS`, and `CHAT_SURFACES=whatsapp` beside the run mode. A
   partial set stops the boot, naming what is missing.
4. Restart, then look for `WhatsApp surface running (:3979/api/whatsapp, N allowed number(s))` in the journal. Verify
   the webhook in Meta's console: it calls the GET handshake. Then send the number a message from an allowed phone.

## Limits worth knowing

- One reaction per message from the bot: a mark replaces the previous one (👀 → ✅).
- A text message holds 4096 characters and an interactive message's body 1024. Longer answers go out as several
  messages, with the buttons on the last.
- The Graph API version is `WHATSAPP_GRAPH_VERSION` (default `v26.0`). Meta retires a version about two years after
  its release, so raise it when Meta announces the deprecation.
