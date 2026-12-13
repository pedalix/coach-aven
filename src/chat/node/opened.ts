// What the organisations' other nodes open to this one, for the web chat's navigation (OpenSpec node-chat, design D7):
// the question of node-login D14, put to each online member node when a page opens and the last time it was asked is
// over a minute ago. A page waits for the answers two seconds at most and is drawn with what is there; a later answer
// is on the next page. In memory, with no timer: nothing on this node depends on an old list.

import { parseAddress } from '../../messaging/protocol.js';
import type { MemberNodes, NodeAnswer } from '../../messaging/service.js';

export const ASK_AGAIN_MS = 60_000;
export const PAGE_WAIT_MS = 2_000;

/** A member node of an organisation as last heard. */
export interface OpenedBy {
  node: string;
  online: boolean;
  /** The projects it opens to this node; none when it never answered. */
  projects?: readonly { slug: string; description: string }[];
}

export interface OpenedDeps {
  orgs: MemberNodes['orgs'];
  online(): readonly string[];
  question(node: string, org: string): Promise<NodeAnswer | undefined>;
  now?: () => number;
}

export interface Opened {
  /** Ask whom it is time to ask, and wait for the answers a page may wait for. */
  refresh(waitMs?: number): Promise<void>;
  /** The member nodes of an organisation, by name. */
  in(org: string): OpenedBy[];
}

export function createOpened(d: OpenedDeps): Opened {
  const now = d.now ?? Date.now;
  const asked = new Map<string, number>(); // `<organisation's id> <node>` → when
  const asking = new Map<string, Promise<void>>();
  const heard = new Map<string, NonNullable<OpenedBy['projects']>>();
  const of = (org: { id: string }, node: string): string => `${org.id} ${node}`;

  return {
    async refresh(waitMs = PAGE_WAIT_MS) {
      const online = new Set(d.online());
      for (const org of d.orgs()) {
        for (const node of org.nodes) {
          const key = of(org, node);
          if (!online.has(node) || asking.has(key) || now() - (asked.get(key) ?? -Infinity) < ASK_AGAIN_MS) continue;
          asked.set(key, now());
          asking.set(
            key,
            d.question(node, org.name)
              .then((a) => {
                // No answer leaves what it said before: it may be slow, and what it refuses it says at the message.
                if (a) heard.set(key, a.cards.map((c) => ({ slug: parseAddress(c.name)!.agent, description: c.description })).sort((x, y) => x.slug.localeCompare(y.slug)));
              })
              .catch(() => {})
              .finally(() => void asking.delete(key)),
          );
        }
      }
      if (!asking.size) return;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([Promise.all(asking.values()), new Promise((r) => (timer = setTimeout(r, waitMs)))]);
      clearTimeout(timer);
    },

    in(name) {
      const org = d.orgs().find((o) => o.name === name);
      const online = new Set(d.online());
      return (org?.nodes ?? []).map((node) => {
        const projects = heard.get(of(org!, node));
        return { node, online: online.has(node), ...(projects ? { projects } : {}) };
      });
    },
  };
}
