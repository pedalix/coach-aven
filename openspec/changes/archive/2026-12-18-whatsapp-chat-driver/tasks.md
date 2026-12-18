# Tasks

## 1. The driver

- [x] 1.1 `whatsapp` in `CHAT_DRIVERS`, `orch whatsapp`, the root's plugin switch, the rules' surfaces and `RULE_WORDS`
- [x] 1.2 `config.ts`: `WHATSAPP_NUMBER`, `WHATSAPP_OPERATORS`, `WHATSAPP_STATUS_MIN_MS`
- [x] 1.3 `projects.ts`: the `whatsapp` list, its entries checked, a chat bound twice refused (`chats.ts`)
- [x] 1.4 `client.ts`: Baileys — SQLite session, pairing code, reconnect by code, getMessage, group cache, media
- [x] 1.5 `events.ts`: a message read (ids in phone-number form, mentions, replies, media), routed, local words
- [x] 1.6 `views.ts` + `format.ts`: every view as text
- [x] 1.7 `driver.ts`: edits coalesced, answers new, marks, files out, dialogs as messages, the chat's state
- [x] 1.8 `app.ts`: the surface plugin, dispatch, inbound files to `file:` references
- [x] 1.9 `imports.test.ts`: Baileys in `client.ts` only

## 2. People

- [x] 2.1 `whatsapphome.ts` and its test against the Slack Home's verbs
- [x] 2.2 `docs/whatsapp.md`; `docs/configuration.md` (settings and the `whatsapp` field); the capabilities table; `CLAUDE.md`

## 3. Proof

- [x] 3.1 Fixtures (`src/fixtures/chat/whatsapp/`): 1:1 under a hidden id, group mention, group reply, media, voice
- [x] 3.2 Tests: config, chats, events, views, driver (recorder), dispatch
