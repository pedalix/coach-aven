// The driver `node-chat` (OpenSpec node-chat, design D1): what this node's agents say to people of other nodes goes
// into a journal (../journal.ts), and the asking node reads it from there (serve.ts). Nothing is sent: every method is
// an append, as in the web chat, whose journal it is. What needs a person on this node's side does not exist here: no
// dialogs, no Home.

import type { NodeFiles } from './files.js';
import type { ChatDriver, ConvTarget, DriverCapabilities, Mark, MsgRef } from '../driver.js';
import type { MessageView, PrivateView } from '../views.js';
import { Journals, toStored } from '../journal.js';
import { newId } from '../web/keys.js';
import { parseServed } from './keys.js';
import { log } from '../../log.js';

/** The conversations other nodes' people hold here: `<dir>/<node>.<print of its key>/<slug>.jsonl`. */
export const servedJournals = (dir: string, now?: () => Date): Journals =>
  new Journals('node-chat', dir, (conv) => {
    const p = parseServed(conv);
    return p && [p.from, `${p.slug}.jsonl`];
  }, now);

/** What an interaction here carries: whose it is and where it happened. */
export interface NodeCtx extends ConvTarget {
  user: string;
}

export const NODE_CHAT_CAPABILITIES: DriverCapabilities = { reactions: true, privateReplies: 'native', threadRepliesNeedMention: false, outboundFiles: false };

export function nodeChatDriver(journals: Journals, ids: () => string = () => newId('m'), storage?: NodeFiles, allowsFiles: (conv: string) => boolean = () => false): ChatDriver {
  const privately = (to: ConvTarget, user: string, view: PrivateView): void =>
    void journals.conversation(to.conv).append({ t: 'post', id: ids(), ...(to.thread ? { thread: to.thread } : {}), priv: view, visibleTo: user });
  return {
    capabilities: storage ? { ...NODE_CHAT_CAPABILITIES, outboundFiles:true } : NODE_CHAT_CAPABILITIES,
    allowsFiles,

    async post(to: ConvTarget, view: MessageView): Promise<MsgRef> {
      const id = ids();
      journals.conversation(to.conv).append({ t: 'post', id, ...(to.thread ? { thread: to.thread } : {}), view: toStored(view) });
      return { conv: to.conv, id };
    },
    async update(msg: MsgRef, view: MessageView): Promise<void> {
      journals.conversation(msg.conv).append({ t: 'update', id: msg.id, view: toStored(view) });
    },
    async mark(msg: MsgRef, mark: Mark, op: 'add' | 'remove'): Promise<void> {
      try {
        journals.conversation(msg.conv).append({ t: 'mark', id: msg.id, mark, op });
      } catch (e) {
        log.warn(`node-chat mark ${op} ${mark} on ${msg.conv}#${msg.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    async reply(to, view): Promise<void> {
      const c = to.ctx as NodeCtx;
      privately(c, c.user, view);
    },
    postPrivate: async (to, user, view) => privately(to, user, view),

    // Its pages are on the asking node.
    permalink: async () => undefined,
    conversationName: async () => undefined,
    findConversation: async () => undefined,
    openDirect: async () => undefined,
    openDialog: async () => undefined,
    updateDialog: async () => {},
    refreshRating: async () => {},
    publishHome: async () => {},
    async postFiles(to,files): Promise<void> {
      if (storage && allowsFiles(to.conv)) {
        const meta = files.map(f => {
          const { id,name,size } = storage.save(to.conv,f.name,f.data);
          return { id,name,size };
        });
        journals.conversation(to.conv).append({ t:'post',id:ids(), ...(to.thread ? { thread:to.thread } : {}), files:meta });
        return;
      }
      throw new Error('files are not sent to this conversation');
    },
  };
}
