// The surface `node-chat` (OpenSpec node-chat, design D1): the conversations people of other nodes hold with this
// node's agents, as a surface of the composition root (../root.ts) like the chats are, so that the engine, the queue,
// the pollers and the recovery after a restart know them as any other. It opens no connection and serves no page: it
// acts on the link's asks to open a project (serve.ts). The root adds it where the node's rules are on.

import { join } from 'node:path';
import { dataRoot } from '../../sources/paths.js';
import type { AskHandler, NodeLink } from '../../messaging/nodelink.js';
import { createInteractions } from '../core/interactions.js';
import { NODE_CHAT } from '../drivers.js';
import type { PreparedSurface } from '../root.js';
import { nodeChatDriver, servedJournals } from './driver.js';
import { parseServed } from './keys.js';
import { hasProvider } from '../../org/entry.js';
import { serveNodeChat } from './serve.js';

/** Where the conversations served to other nodes are kept. */
export const servedDir = (root: string = dataRoot()): string => join(root, 'node-chat', 'served');

export function nodeChatSurface(link: Pick<NodeLink, 'onAsk' | 'known'>, dir: string = servedDir()): PreparedSurface {
  const journals = servedJournals(dir);
  const driver = nodeChatDriver(journals);
  // The hub connects before the surfaces start, and an ask that came in between would find nothing to act on it and
  // read as refused; a message would overtake the turns a restart recovers. So an ask waits for the start.
  let open: (h: AskHandler<'open project'>) => void = () => {};
  const opened = new Promise<AskHandler<'open project'>>((resolve) => (open = resolve));
  link.onAsk('open project', async (...a) => (await opened)(...a));
  return {
    name: NODE_CHAT,
    homeTenantId: () => undefined,
    driverFor: () => driver,
    channelsOptions: { projectOf: (conv) => parseServed(conv)?.slug, conversationFor: () => undefined, boundOnly: () => true },
    hasHome: true,
    async wire({ cfg, store, reg, engine, changes, plane }) {
      // The rule was asked already, at the ask: nobody here is asked again whether they may drive.
      const core = createInteractions({ cfg, store, reg, engine, surface: NODE_CHAT, servedTenant: (t) => t === undefined, actor: () => ({ ok: true, denial: '' }), prefixFor: () => '', ...(changes ? { changes } : {}) });
      const serve = serveNodeChat({ journals, driver, engine, reg, keyOf: (node) => link.known().nodes[node]?.sign, actions: core.actions, provider: (org) => !plane || !plane.contexts().some((c) => c.name === org && !hasProvider(c.entry)) });
      return {
        start: async () => open(serve),
        stop: async () => {},
        closing: "other nodes' conversations",
      };
    },
  };
}
