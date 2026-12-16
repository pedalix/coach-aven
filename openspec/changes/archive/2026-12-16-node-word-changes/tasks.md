# Tasks

## 1. A change sent on the node's word

- [x] 1.1 The link sends a person's change of the configuration without a sign-in where the organisation names no provider, and picks that organisation when none is named (`link.ts` `nodesWord`)
- [x] 1.2 The receiving side takes it as the asking node's where the organisation names no provider, and as the proven person's where it names one (`remotechange.ts` `farAsker`)
- [x] 1.3 A refusal by the other node's rules says who writes which rule; the record line keeps the bare answer

## 2. A proposal in a conversation from another node

- [x] 2.1 `propose_change` makes its card in such a conversation
- [x] 2.2 Apply and Dismiss are buttons that act across nodes, only on a waiting proposal's own card (`serve.ts` `shows`)
- [x] 2.3 The press carries the node, the organisation, the person and the authority its ask came with (`FarActor`)
- [x] 2.4 Apply and Dismiss decide it as the link's ask, never as a person's of this node, and write its record lines

## 3. Words and proof

- [x] 3.1 `docs/runtime-config.md`, `docs/rules.md`, `docs/security.md`, `docs/web.md`; the web chat's Home
- [x] 3.2 Tests: the link, the two-node world, the proposals, the served conversation, the web chat, and one story over two whole nodes (`nodechat.e2e.test.ts`)
