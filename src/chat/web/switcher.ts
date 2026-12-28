// The web chat's organisations, one at a time (OpenSpec web-chat-driver "One organisation at a time", design D4 and
// D12 of web-messenger-layout). Pure: from the rooms the web shows, the node's organisations for this viewer and what
// other nodes open, the list the switcher shows — and which one a page shows. The layout draws every one's lists and
// hides all but that one, so the sidebar's live counts keep working for the others (app.js sums them on the rail).

import type { ProjectConfig } from '../../projects.js';
import type { OrgNav } from '../../org/webjoin.js';
import type { FarNav } from '../node/far.js';
import type { Grant } from '../node/personal.js';
import { ownOf } from '../../org/own.js';

export interface Org {
  /** `org:<name>`, or `node` for the node's projects of no organisation it holds. */
  id: string;
  title: string;
  projects: ProjectConfig[];
  /** A private conversation on another node. It never gives the viewer a room. */
  personal?: PersonalLink;
  /** Another node's projects it opens here, and why there are none (node-chat). */
  far?: FarNav;
  /** The organisation's entry for this viewer: "Sign in", "Nodes". Absent for the node's own. */
  held?: OrgNav['held'][number];
}

/** The id of the node's own projects: the one list of a node that holds no organisation. */
export const NODE = 'node';
/** The heading of a node that holds no organisation: there is nothing to tell apart, so the product's name. */
export const PLAIN_TITLE = 'CoachAven';
export const orgId = (name: string): string => `org:${name}`;

export interface PersonalLink {
  roomPath?:string;
  project: string;
  peer: string;
  group: string;
  path: string;
  conv: string;
}

// A personal grant contributes a private link in its organisation, never a room.
export function personalLink({ g, conv }: { g: Pick<Grant, 'project' | 'peer' | 'org' | 'owner'>; conv: string }): PersonalLink {
  return {
    project: g.project, peer: g.peer, conv,
    group: orgId(g.org),
    ...(g.owner && { roomPath:`/r/${encodeURIComponent(g.peer)}/${encodeURIComponent(g.project)}` }),
    path: `/p/${encodeURIComponent(g.peer)}/${encodeURIComponent(g.project)}`,
  };
}

/**
 * The web switcher groups local host projects with the node's own organisation too.
 * Keep this separate from projectOrganisation in org/own.ts. That function decides
 * which projects an organisation's rules can reach, including from other nodes.
 */
export function orgOf(p: ProjectConfig, orgs: OrgNav | undefined): string {
  const org = p.organisation || ownOf(orgs?.held);
  return org && orgs?.held.some((o) => o.name === org) ? orgId(org) : NODE;
}

/** Every organisation the switcher lists, in the node's order, then the node's own projects when it has any. */
export function orgList(projects: ProjectConfig[], orgs: OrgNav | undefined, far: Record<string, FarNav> = {}, personal?: PersonalLink): Org[] {
  const shared = (id: string) => personal?.group === id ? { personal } : {};
  if (!orgs?.held.length) return [{ id: NODE, title: PLAIN_TITLE, projects }];
  const own = projects.filter((p) => orgOf(p, orgs) === NODE);
  return [
    ...orgs.held.map((o) => ({ id: orgId(o.name), title: o.name, projects: projects.filter((p) => orgOf(p, orgs) === orgId(o.name)), ...(far[o.name] ? { far: far[o.name] } : {}), held: o, ...shared(orgId(o.name)) })),
    ...(own.length ? [{ id: NODE, title: orgs.node, projects: own }] : []),
  ];
}

/** The organisation a page shows: its own (a room's), else the browser's last choice, else the first. */
export function chosen(list: readonly Org[], page: string | undefined, cookie: string | undefined): Org {
  return list.find((o) => o.id === page) ?? list.find((o) => o.id === cookie) ?? list[0]!;
}
