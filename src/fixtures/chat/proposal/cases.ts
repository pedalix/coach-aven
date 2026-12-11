// The proposal card's cases (OpenSpec chat-write-path, tasks 4.3 and 4.4): proposals as state.json keeps them, and
// the views built from them that the three drivers' golden renders share, so Slack, Teams and the web pin the same
// cards. On `server`: Sam asks in a thread of Bluefin's `shop` for a new tool `tracker` with its plug; Owen's agent
// proposes plugging `server/monitoring` into `clientsite` on `vm`, and adding `clientsite` to `vm` in Bluefin's
// context; a session nobody owns proposes an undo; Mira asks to undo the add of `ops`.
import { proposalCard, type MessageView, type SecretSet } from '../../../chat/views.js';
import type { ChangeProposal } from '../../../state.js';

/** The node the cards are shown on. */
export const NODE = 'server';
/** On `server`, `tracker`'s TOKEN has a value and its ORG_ID none. */
export const secretSet: SecretSet = (tool, name) => tool === 'tracker' && name === 'TOKEN';

export const STORED = {
  newTool: {
    id: 'a1'.repeat(12),
    project: 'shop',
    conversation: 'thread:1733832000.0004',
    asks: [
      {
        on: { kind: 'node', name: '' },
        edit: {
          define: {
            name: 'tracker',
            url: 'https://tracker.bluefin.example/mcp?team=bluefin',
            headers: { Authorization: 'Bearer ${secret:TOKEN}', 'X-Org-Id': '${secret:ORG_ID}', Accept: 'application/json' },
          },
        },
      },
      { on: { kind: 'project', name: 'shop' }, edit: { plug: 'tracker' } },
    ],
    shown: { before: ['monitoring', 'orders'], after: ['monitoring', 'orders', 'tracker'] },
    asker: 'U0SAM',
    at: '2026-12-10T09:00:00.000Z',
    state: 'pending',
  },
  otherNode: {
    id: 'b2'.repeat(12),
    node: 'vm',
    project: 'clientsite',
    conversation: 'thread:1733832000.0006',
    asks: [{ on: { kind: 'project', name: 'clientsite', node: 'vm' }, edit: { plug: 'server/monitoring' } }],
    asker: 'U0OWEN',
    at: '2026-12-10T10:00:00.000Z',
    state: 'pending',
  },
  undo: {
    id: 'c3'.repeat(12),
    project: 'shop',
    conversation: 'cron:r1:shop',
    asks: [{ on: { kind: 'project', name: 'shop' }, edit: { undo: true } }],
    shown: { before: ['monitoring', 'orders', 'tracker'], after: ['monitoring', 'orders'] },
    at: '2026-12-10T11:00:00.000Z',
    state: 'pending',
  },
  addProject: {
    id: 'd4'.repeat(12),
    node: 'vm',
    project: 'clientsite',
    conversation: 'thread:1733832000.0008',
    asks: [{ on: { kind: 'node', name: '', node: 'vm' }, edit: { add: { slug: 'clientsite', organisation: 'bluefin', repos: ['bluefin/clientsite', 'bluefin/clientsite-theme'], plug: ['server/monitoring'] } } }],
    asker: 'U0OWEN',
    at: '2026-12-10T12:00:00.000Z',
    state: 'pending',
  },
  undoAdd: {
    id: 'e5'.repeat(12),
    project: 'ops',
    conversation: 'thread:1733832000.0010',
    asks: [{ on: { kind: 'node', name: '' }, edit: { undo: true, project: 'ops' } }],
    asker: 'U0MIRA',
    at: '2026-12-10T13:00:00.000Z',
    state: 'pending',
  },
} satisfies Record<string, ChangeProposal>;

const card = (p: ChangeProposal) => proposalCard(p, NODE, secretSet);

export const CARDS: Record<string, MessageView> = {
  newTool: { kind: 'proposal', proposal: card(STORED.newTool), state: 'pending' },
  otherNode: { kind: 'proposal', proposal: card(STORED.otherNode), state: 'pending' },
  undo: { kind: 'proposal', proposal: card(STORED.undo), state: 'pending' },
  addProject: { kind: 'proposal', proposal: card(STORED.addProject), state: 'pending' },
  undoAdd: { kind: 'proposal', proposal: card(STORED.undoAdd), state: 'pending' },
  applied: { kind: 'proposal', proposal: card(STORED.newTool), state: 'applied', by: 'U0MIRA', at: '2026-12-10T14:05:09.000Z', note: 'running conversations keep their tools until they restart' },
  dismissed: { kind: 'proposal', proposal: card(STORED.otherNode), state: 'dismissed', by: 'U0OWEN', at: '2026-12-10T14:06:00.000Z' },
  expired: { kind: 'proposal', proposal: card(STORED.undo), state: 'expired' },
};
