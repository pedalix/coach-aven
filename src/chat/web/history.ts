// The web surface's history store (OpenSpec web-chat-driver, design D2): Slack and Teams keep the messages for us; here
// the installation must. One journal (../journal.ts) per conversation under the installation's data dir:
// `web/<slug>/room.jsonl` for a project's room, `web/<slug>/pc-<userId>.jsonl` for a person's private conversation.

import { Journals } from '../journal.js';
import { parseConv } from './keys.js';

export * from '../journal.js';

export class History extends Journals {
  constructor(dir: string, now?: () => Date) {
    // `pc-<userId>`: the user id is filename-safe by construction (keys.ts userIdOf: [A-Za-z0-9._@-]), and parseConv
    // refuses anything else.
    super('web', dir, (conv) => {
      const p = parseConv(conv);
      return p && [p.slug, p.kind === 'room' ? 'room.jsonl' : `pc-${p.user}.jsonl`];
    }, now);
  }
}
