// The web chat's organisations, one at a time (OpenSpec web-chat-driver "One organisation at a time", design D4 and
// D12 of web-messenger-layout). Pure: from the rooms the web shows, the node's organisations for this viewer and what
// other nodes open, the list the switcher shows — and which one a page shows. The layout draws every one's lists and
// hides all but that one, so the sidebar's live counts keep working for the others (app.js sums them on the rail).

import type { ProjectConfig } from '../../projects.js';
import type { OrgNav } from '../../org/webjoin.js';
import type { FarNav } from '../node/far.js';
import { ownOf, projectOrganisation } from '../../org/own.js';

export interface Org {
  /** `org:<name>`, or `node` for the node's projects of no organisation it holds. */
  id: string;
  title: string;
  projects: ProjectConfig[];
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

/**
 * Where a project is listed: its organisation at run time (`projectOrganisation`: the one it names, else the node's own
 * organisation, own-organisation D5) when the node holds it, else the node's own list. A host project is in no
 * organisation and keeps that list, so a node with host projects beside its own organisation shows a rail of two.
 */
export function orgOf(p: ProjectConfig, orgs: OrgNav | undefined): string {
  const org = projectOrganisation(p, ownOf(orgs?.held));
  return org && orgs?.held.some((o) => o.name === org) ? orgId(org) : NODE;
}

/** Every organisation the switcher lists, in the node's order, then the node's own projects when it has any. */
export function orgList(projects: ProjectConfig[], orgs: OrgNav | undefined, far: Record<string, FarNav> = {}): Org[] {
  if (!orgs?.held.length) return [{ id: NODE, title: PLAIN_TITLE, projects }];
  const own = projects.filter((p) => orgOf(p, orgs) === NODE);
  return [
    ...orgs.held.map((o) => ({ id: orgId(o.name), title: o.name, projects: projects.filter((p) => orgOf(p, orgs) === orgId(o.name)), ...(far[o.name] ? { far: far[o.name] } : {}), held: o })),
    ...(own.length ? [{ id: NODE, title: orgs.node, projects: own }] : []),
  ];
}

/** The organisation a page shows: its own (a room's), else the browser's last choice, else the first. */
export function chosen(list: readonly Org[], page: string | undefined, cookie: string | undefined): Org {
  return list.find((o) => o.id === page) ?? list.find((o) => o.id === cookie) ?? list[0]!;
}
