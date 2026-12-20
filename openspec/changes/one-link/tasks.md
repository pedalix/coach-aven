# Tasks

## 1. The link
- [ ] 1.1 One link table: pins, then member nodes (D1); `Link.nodes()` and `peer()` read it
- [ ] 1.2 `admit`, `member` and `prepare` take a `do` with no organisation from and to a pinned peer (D2)
- [ ] 1.3 `link:<name>` in the rules' text form and in `RULE_WORDS`; the kernel covers a pair's ask by it (D3)
- [ ] 1.4 Agent tasks from member nodes read `messaging.accept` as from pinned peers (D4)

## 2. Pairing
- [ ] 2.1 `aven link`, `aven link <code>`, `aven unlink <name>`; the bot reloads its pins (D5)

## 3. Over a pair
- [ ] 3.1 node-chat between paired installations: `keyOf` falls back to the pin; the web's rail entry per linked installation (D6)
- [ ] 3.2 Shared tools: a pinned peer's tool plugged as `<name>/<tool>` in a project with no organisation

## 4. Documents and proof
- [ ] 4.1 `docs/hub.md` (pairing), `docs/rules.md` (`link:`), `docs/web.md`, `src/topology.ts` unchanged (the link is already its edge)
- [ ] 4.2 Tests: the link order with a pair (a `do` admitted, a key only listed refused), pairing round trip, a conversation and a tool call between two paired installations end to end, the model's no-org ask
