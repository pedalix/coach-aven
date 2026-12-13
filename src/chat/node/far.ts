// Other nodes' projects as this node's web chat shows them (OpenSpec node-chat, design D7): under each organisation the
// rooms its other member nodes open to this one, what of them cannot be reached now, and, where there is nothing to
// list, why. Made of what those nodes say they open (opened.ts) and of the conversations kept here (copy.ts).

import { createCopies, type Copies, type CopyDeps } from './copy.js';
import { farUser, parseFar, type FarRoom } from './keys.js';
import { createOpened, type OpenedBy, type OpenedDeps } from './opened.js';

/** A room of another node's project. `state`: why nothing can be said there now, as the navigation marks it. */
export interface FarEntry extends FarRoom {
  conv: string;
  description?: string;
  state?: 'offline' | 'no longer opened';
}
/** Why an organisation lists nothing of a node; of no node: it has no other one. */
export interface Missing {
  node?: string;
  why: 'alone' | 'offline' | 'silent' | 'opens nothing';
}
export interface FarNav {
  rooms: FarEntry[];
  missing: Missing[];
}

export interface FarRooms {
  /** Ask the other nodes what they open, where it is time to; a page waits for it, two seconds at most. */
  refresh(): Promise<void>;
  /** What an organisation of this node lists. */
  in(org: string): FarNav;
  /** The organisations, by name. */
  orgs(): string[];
  /** The room a browser named by its conversation, where this node lists it. */
  find(conv: string): FarEntry | undefined;
  /** A person of this node's chat as the conversations name them; `person` as this node's rules do (`web:<id>`). */
  viewer(person: string): string;
  copies: Copies;
}

export type FarDeps = CopyDeps & OpenedDeps & { node: string };

export function farRooms(d: FarDeps): FarRooms {
  const copies = createCopies(d);
  const opened = createOpened(d);
  const state = (m: OpenedBy | undefined): FarEntry['state'] => (!m ? 'no longer opened' : m.online ? undefined : 'offline');
  const why = (m: OpenedBy): Missing['why'] => (!m.online ? 'offline' : m.projects ? 'opens nothing' : 'silent');

  function nav(org: string): FarNav {
    if (!d.orgs().some((o) => o.name === org)) return { rooms: [], missing: [] };
    const members = opened.in(org);
    const rooms = new Map<string, FarEntry>();
    const add = (room: FarRoom, s: FarEntry['state'], description?: string): void => {
      const conv = copies.convOf(room);
      if (conv && !rooms.has(conv)) rooms.set(conv, { ...room, conv, ...(description ? { description } : {}), ...(s ? { state: s } : {}) });
    };
    for (const m of members) for (const p of m.projects ?? []) add({ org, node: m.node, slug: p.slug }, state(m), p.description);
    // A conversation held here stays, whatever its node says now; one that did not answer yet has not closed it.
    for (const room of copies.kept(org)) {
      const m = members.find((x) => x.node === room.node);
      add(room, m?.online && m.projects ? 'no longer opened' : state(m));
    }
    return {
      rooms: [...rooms.values()].sort((a, b) => a.slug.localeCompare(b.slug) || a.node.localeCompare(b.node)),
      missing: members.length ? members.map((m) => ({ node: m.node, why: why(m) })) : [{ why: 'alone' }],
    };
  }

  return {
    refresh: () => opened.refresh(),
    in: nav,
    orgs: () => d.orgs().map((o) => o.name),
    find(conv) {
      const p = parseFar(conv);
      return p && nav(p.org).rooms.find((r) => r.conv === conv);
    },
    viewer: (person) => farUser(person, d.node),
    copies,
  };
}
