# Design — WhatsApp chat driver

## D1. Cloud API over `fetch`, no SDK

Three calls: `POST /<phone id>/messages` (text, interactive, reaction) and `GET /<media id>` (the download address of
an inbound file, minutes-lived, fetched with the same bearer). A seam (`WhatsAppApi`, `api.ts`) holds them; the tests
bind it to a recorder. 429 and 5xx are retried three times; any other error carries Meta's code and message, with a
hint for `131047` (the 24-hour window closed). The Graph version is a setting (`WHATSAPP_GRAPH_VERSION`, default
`v26.0`, released 2026-07-29).

## D2. The webhook: signed, answered at once, deduped

`app.ts` listens on loopback (`WHATSAPP_PORT`, 3979); the host's reverse proxy is the public face, as for Teams. GET
answers the subscription handshake when the verify token matches. A POST is taken only with a valid
`X-Hub-Signature-256` over the raw body (constant-time compare); anything else gets 401 and is not parsed. The 200
goes before the batch is handled, so Meta does not redeliver a slow one; a redelivery is stopped by a claim on each
message id (24 hours), because the core claims nothing for a direct message.

## D3. Who reaches the core: `WHATSAPP_ALLOWED`

A business number is public. The home tenant's default access is open (`gates.ts`), so the surface itself filters:
a message, command or tap from a number not in `WHATSAPP_ALLOWED` stops in `dispatch`, logged once per number and
run, never answered. `openDirect` opens only an allowed number's chat. `WHATSAPP_OPERATORS` must be a subset (the
config load refuses otherwise). The tenant is the phone number id, so the core's gates see one home, as the web's
`WEB_ORG` does.

## D4. Conversations: the number, one per project

The conversation id is the person's number, `direct: true` on every message; the core's DM path does the rest
(`pickProject`, the picker, `dm:<conv>:<slug>` keys under the `whatsapp:` surface prefix). No binding field in
`projects.config.json`; the channel directory of this surface has no name wildcard and no per-project channel, so
deliveries that need a project's channel do not land here.

## D5. No edits: a late working message, answers as new messages

`post(status)` returns a pending reference and sends nothing — 👀 on the person's message says the turn started.
The first status update after `statusDelayMs` (20 s) sends the working message once, with 🧭 Show steps and ✖
Cancel; later ticks are dropped. Any other update sends the new view as a new message, except the views that only
refresh (a status tick, a routine headline, the background epitaph, an answered question). A quick turn shows 👀,
then the answer, then ✅.

## D6. Controls: `<family>|<value>` in the reply id

A reply button's id holds 256 characters, a list row's 200; the control id is `<family>|<value>`, and a control whose
id passes 200 is left off rather than refused by the API. Three controls or fewer are buttons (title ≤ 20); more are
one list (≤ 10 rows, title ≤ 24, description ≤ 72) behind a menu button. A multi-choice question puts *Submit* first,
so the ten-row cut never takes it. Ids are not signed (as Teams' card controls are): a tap carries the id of a
control the bot sent in that chat (the client offers no way to send another), and only allowed numbers reach the core at all. The core's handlers
validate every value as they do on other surfaces.

## D7. No dialogs

`canDialog` is true on every tap and `openDialog` sends the dialog as a message: the trail, a ticket (held while it
loads, sent by `updateDialog`). The feedback form returns undefined: the 👎 is recorded, and the tap gets 🙏
(`refreshRating`), the only visible sign since the count cannot be redrawn.

## D8. Marks

One reaction per message from the bot. `mark(add)` sends the emoji; `mark(remove)` sends an empty one only when that
mark is still the one shown, so `remove working` after `add done` does not take the ✅ away.

## D9. Text

Agent markdown → WhatsApp marks (`*bold*`, `_italic_`, `~strike~`, code as written, headings in bold, `[l](u)` →
`l (u)`); the core's mrkdwn through the Teams shortcode table, `/aven verb` hints as `/verb`. A text holds 4096
characters, an interactive body 1024: long text goes out in parts, the controls on the last.

## Rejected

- **An unofficial WhatsApp Web client** (QR login): groups and no public endpoint, but against WhatsApp's terms, a
  ban risk for the number, and a protocol that changes without notice.
- **Templates for the 24-hour window**: each must be approved by Meta and is billed; nothing asked for them yet.
