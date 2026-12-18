# Design — WhatsApp chat driver

## D1. A linked device through Baileys, imported in one file

`client.ts` alone imports `baileys` (pinned, exact version; `src/chat/imports.test.ts` enforces the one file). It
follows the library's production checklist (https://baileys.wiki/production): the session in SQLite through Node's
own `node:sqlite` (`useSqliteAuthState`; no native module added to the image), `getMessage` from the messages sent in
this run, group metadata cached for five minutes. The first start asks for a pairing code by the bot's number and
writes it to the journal and the operator alert. Reconnect by status code: 515 at once; 408, 428, 500, 503 with
backoff; 401 stops and clears the session (the next start links anew); 403, 411, 440 stop, alerting. The surface
starts without waiting for the link, so the other surfaces are never held up by a phone.

## D2. Chats bind to projects; the lists are the access

A project's `whatsapp` entries are numbers (a 1:1 chat) or group ids. The registry's load refuses a malformed entry
and a chat bound twice. The people the surface reads are the numbers those lists name and `WHATSAPP_OPERATORS`
(`knownNumbers`). `route` (pure) decides per message: a bound 1:1 chat from its number goes to the core as a direct
message; a bound group's mention or reply to the bot from a known person goes as a mention or a thread reply; a known
person calling the bot in an unbound chat gets its id; everything else is dropped, a stranger named once per run.

Rejected: an allow-list beside the bindings (`WHATSAPP_ALLOWED`) — a number written twice; a "private project" kind —
new logic in the core for what a binding already says.

## D3. Ids: phone-number form, whatever WhatsApp delivers

WhatsApp delivers some chats and senders under a hidden id (`…@lid`); Baileys 7 gives the phone-number form beside it
(`remoteJidAlt`, `participantAlt`). The surface's conversation id for a person is `<number>@s.whatsapp.net`, so a
binding by number holds whichever form came. A reaction in a group names the sender as delivered.

## D4. Conversations

A 1:1 chat is the core's direct conversation (`dm:<chat>:<slug>` under the `whatsapp:` surface prefix); the channel
directory maps the chat to its project (`projectOf`) and has no name wildcard. A group is one conversation: every
message from it carries the group id as its thread, so a mention opens `thread:<group>` and a reply continues it
through the core's thread path. A delivery with only a project (a routine, a review) goes to its first bound chat.

## D5. Text only

The driver remembers per chat what a button would carry: the running turn (from its working message, forgotten when
that message turns into anything else) and the open question with its picks (forgotten when it is answered, withdrawn
or the turn answers); `/new` and `/session` name the chat's conversation by the key the core gives it. `localCommand` reads `/cancel`, `/stop`, `/steps`, `/new`, `/session`,
and numbers while a question is open (a multi-choice reply presses only the difference from the picks shown, so it
replaces them); `dispatch` turns them into the core's control families (`cancel_turn`,
`show_trail`, `session_restart`, `session_panel`, `answer_q`, `submit_q`), with the person as the actor, so the core's
gates decide as for a click. Dialogs are messages; the 👎 form and ratings are not offered.

## D6. Edits

A working message is edited in place, at most once per `WHATSAPP_STATUS_MIN_MS` (3 s), the newest view landing last.
An answer is a new message (an edit notifies nobody) and the working message becomes a receipt. An edit WhatsApp
refuses (its edit window passed) drops a status tick and sends any other view anew.

## D7. Files

Inbound photos, documents and stickers are decrypted by the library and written under the data directory
(`whatsapp/files/<message>/`), registered with `allowLocalFiles`, and attached as `file:` references, as the web chat's
uploads are. Outbound: the agent's outbox, images as photos and the rest as documents.
