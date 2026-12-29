// The surface `node-chat` (OpenSpec node-chat, design D1): the conversations people of other nodes hold with this
// node's agents, as a surface of the composition root (../root.ts) like the chats are, so that the engine, the queue,
// the pollers and the recovery after a restart know them as any other. It opens no connection and serves no page: it
// acts on the link's asks to open a project (serve.ts). The root adds it where the node's rules are on.

import { ensemblePath, grant, permits, reject, type PersonalRequest } from './personal.js';
import { NodeFiles } from './files.js';
import { allowLocalFiles } from '../../attachments.js';
import { join } from 'node:path';
import { dataRoot } from '../../sources/paths.js';
import type { AskHandler, NodeLink } from '../../messaging/nodelink.js';
import { createInteractions } from '../core/interactions.js';
import { NODE_CHAT } from '../drivers.js';
import type { PreparedSurface } from '../root.js';
import { nodeChatDriver, servedJournals } from './driver.js';
import { parseServed, servedConv } from './keys.js';
import { hasProvider } from '../../org/entry.js';
import { serveNodeChat } from './serve.js';

/** Where the conversations served to other nodes are kept. */
export const servedDir = (root: string = dataRoot()): string => join(root, 'node-chat', 'served');

export function nodeChatSurface(link: Pick<NodeLink, 'onAsk' | 'known' | 'onOwnerGrant'>, dir: string = servedDir()): PreparedSurface {
  const journals = servedJournals(dir);
  const files = process.env.NODE_FILES ? new NodeFiles(join(dir,'files')) : undefined;
  if (files) allowLocalFiles(files.root);
  const fileAccess = (from: string, slug: string) => process.env.NODE_FILES?.split(',').includes(from + '/' + slug) === true;
  // Include the current key. Recovered turns may still name the previous machine's journal.
  const driver = nodeChatDriver(journals, undefined, files, conv => {
    const p = parseServed(conv);
    if (!p) return false;
    const from = p.from.slice(0, p.from.lastIndexOf('.'));
    const key = link.known().nodes[from]?.sign;
    return !!key && fileAccess(from, p.slug) && servedConv(from, key, p.slug) === conv;
  });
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
    async wire({ personal, cfg, store, reg, engine, changes, plane }) {
      // The rule was asked already, at the ask: nobody here is asked again whether they may drive.
      const core = createInteractions({ cfg, store, reg, engine, surface: NODE_CHAT, servedTenant: (t) => t === undefined, actor: () => ({ ok: true, denial: '' }), prefixFor: () => '', ...(changes ? { changes } : {}) });
      // A host has no generic organisation open rule. Only a scoped holder grant can match it.
      link.onOwnerGrant?.((a,row)=>{
        const g=grant(link);
        return !!g?.owner && g.driver==='host' && g.role==='holder' && g.peer===a.from && g.org===a.org &&
          g.project===a.on.name && g.key===row.key && g.owner.person===row.person && g.owner.viewer===row.generation;
      });
      const serve = serveNodeChat({ files, fileAccess, journals, driver, engine, reg, keyOf: (node) => link.known().nodes[node]?.sign, actions: core.actions, provider: (org) => !plane || !plane.contexts().some((c) => c.name === org && !hasProvider(c.entry)) });
      return {
        start: async () => open((ask, authority, proven, input, deadline) => {
          const request=(input as {personal?:PersonalRequest}|undefined)?.personal;
          if(proven.webOwner) {
            const row=proven.webOwner;
            const ensemble=request?.op==='ensemble';
            const path=ensemble ? ensemblePath() : undefined;
            const serveOwner=ensemble ? personal?.ensemble : personal?.serve;
            const g=grant(link,path);
            if(!g?.owner || !serveOwner || !request || g.role!=='holder' || g.peer!==ask.from || g.org!==ask.org ||
              g.project!==ask.on.name || request.project!==g.project || g.key!==row.key || !plane ||
              (ensemble && g.driver!=='sandbox')) return reject();
            const valid=()=>JSON.stringify(grant(link,path))===JSON.stringify(g) &&
              (g.driver==='host' || authority.check(ask,'link').ok);
            return serveOwner(g,request,valid,row);
          }
          if (!request) return serve(ask,authority,proven,input,deadline);
          const g=grant(link);
          if (!g || !personal?.serve || !permits(g,ask.from,ask.org,ask.on.name,request)) return reject();
          return personal.serve(g,request,()=>JSON.stringify(grant(link))===JSON.stringify(g) && authority.check(ask,'link').ok);
        }),
        stop: async () => {},
        closing: "other nodes' conversations",
      };
    },
  };
}
