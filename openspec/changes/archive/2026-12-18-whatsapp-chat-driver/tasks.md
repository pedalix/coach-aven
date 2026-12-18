# Tasks

## 1. The driver

- [x] 1.1 `whatsapp` in `CHAT_DRIVERS`, `orch whatsapp`, the root's plugin switch, the rules' surfaces and `RULE_WORDS`
- [x] 1.2 `config.ts`: `whatsappConfigFrom` — four credentials and `WHATSAPP_ALLOWED` or none, operators within the allowed
- [x] 1.3 `api.ts`: send, media lookup over `fetch`, retries, legible errors
- [x] 1.4 `events.ts`: signature, handshake, webhook → messages, commands, taps, failed deliveries
- [x] 1.5 `views.ts` + `format.ts`: every view as text with buttons or a list; markdown and mrkdwn to WhatsApp
- [x] 1.6 `driver.ts`: late working message, no edits, marks, dialogs as messages, private replies in the chat
- [x] 1.7 `app.ts`: the surface plugin, the allowed-numbers filter, the loopback listener, dedupe
- [x] 1.8 `channels.ts`: no binding field and no name wildcard on this surface

## 2. People

- [x] 2.1 `whatsapphome.ts` and its test against the Slack Home's verbs (`WHATSAPP_LACKS`: schedule, routines, autofix)
- [x] 2.2 `docs/whatsapp.md`; `docs/configuration.md`; the capabilities table in `docs/chat-drivers.md`; `docs/runtime-config.md`

## 3. Proof

- [x] 3.1 Fixtures (`src/fixtures/chat/whatsapp/`): text, interactive, media, statuses
- [x] 3.2 Tests: config, format, views, events, driver (recorder), app (listener and dispatch)
