// The node's own organisation (OpenSpec `own-organisation`, design D1, D2): which organisation an installation with
// `RULES=1` takes as its own at start, and the organisation of a project at run time. Pure: the plane reads the files
// and applies the decision (src/plane.ts), the command line refuses to leave the own one (`leave`, orgs.ts), and every
// run-time reader of a project's organisation asks `projectOrganisation`.
//
// THE DECISION, at start, after `orgs.json` is read and before the plane is built (design D1's table):
//
//   holds               DEFAULT_ORG       own organisation
//   none                unset             created now, named INSTALLATION_ID, and marked own
//   one marked own      unset             that one
//   some, none marked   unset             none: projects without the field stay local; the switch-over report says
//                                         what naming each would change (`switchover.ts`)
//   any                 names one held    that one (the mark moved to it)
//   any                 names none held   the start stops, naming those held; nothing is created
//
// A node that cannot create (no key file, named `local`, which is also `npm run preview`'s name, or named by a word of
// the rules) gets none, with one line that says how it gets one, and runs as a node that holds none does today.
// `DEFAULT_ORG` with the rules off is ignored, with one line. The mark lives in `orgs.json` (the node's state): an
// export of the ops repo overwrites `.env`, and `aven org leave` without a bot must know which one it refuses.
//
// THE ORGANISATION OF A PROJECT at run time: its `organisation` field; else none for a host-driver project (in no
// organisation, as host-driver says); else the own organisation where there is one; else none (local). The registry's
// LOAD keeps reading the literal field (nodetools.ts: another node's tool needs a project naming its organisation, a
// memory's organisation check), so whether a configuration loads never depends on `RULES` or on `DEFAULT_ORG`.
import { orgNameError } from './entry.js';
import { HOST_DRIVER } from '../hostproject.js';

/** What the start does about the own organisation. `line` is the one boot line, where there is one to say. */
export type OwnDecision =
  /** `own` is the own organisation; `mark`: the mark is set or moved to it now, `from` the one that had it ('' none). */
  | { own: string; mark?: { from: string }; line?: string }
  /** Create the own organisation, named so, and mark it. */
  | { create: string }
  /** No own organisation; `report`: the organisations held, for each of which the switch-over report says "would change". */
  | { none: true; line?: string; report?: string[] }
  /** The start stops, with this sentence. */
  | { stop: string };

export interface OwnFacts {
  /** `RULES=1`. */
  rules: boolean;
  /** `DEFAULT_ORG`, as set (trimmed by the reader; empty is unset). */
  defaultOrg?: string;
  /** `INSTALLATION_ID`: this node's name. */
  node: string;
  /** The organisations the node holds, with the mark. */
  held: readonly { name: string; own?: boolean }[];
  /** The node's key file reads (its signing key): what an admission of this node names. */
  hasKey: boolean;
}

/** The default `INSTALLATION_ID` (config.ts), and the name `npm run preview` runs as. */
export const UNNAMED = 'local';

const list = (names: readonly string[]): string => (names.length ? names.map((n) => `\`${n}\``).join(', ') : 'none');

/** Design D1's table. */
export function ownOrganisation(f: OwnFacts): OwnDecision {
  const set = f.defaultOrg?.trim() || undefined;
  const names = f.held.map((o) => o.name);
  if (!f.rules) return set ? { none: true, line: `DEFAULT_ORG=${set} is ignored: an own organisation needs RULES=1.` } : { none: true };
  const marked = f.held.find((o) => o.own)?.name;
  if (set !== undefined) {
    if (!names.includes(set)) {
      return { stop: `DEFAULT_ORG=${set} names an organisation this node does not hold, so it does not start. It holds: ${list(names)}. Set DEFAULT_ORG to one of them, or unset it${names.length ? '' : ' and this node makes its own at start'}; join an organisation first with \`aven org join\`.` };
    }
    return marked === set ? { own: set } : { own: set, mark: { from: marked ?? '' }, line: `own organisation: ${set}, as DEFAULT_ORG names it${marked ? ` (it was ${marked})` : ''}: projects without "organisation" are in its context now.` };
  }
  if (marked !== undefined) return { own: marked };
  if (names.length) {
    return { none: true, report: names, line: `own organisation: none. This node holds ${list(names)} and none is marked its own, so its projects without "organisation" stay local; DEFAULT_ORG=<one of them> makes that one its own (what it would change follows).` };
  }
  const cannot = (why: string): OwnDecision => ({ none: true, line: `own organisation: none, as ${why}. With one this node makes its own at the next start; until then it runs as a node that holds none.` });
  if (f.node === UNNAMED) return cannot('INSTALLATION_ID is unset (`local`): an organisation is named by its node, so set INSTALLATION_ID');
  if (orgNameError(f.node)) return cannot(`INSTALLATION_ID=${f.node} cannot name an organisation (${orgNameError(f.node)}): set another INSTALLATION_ID, or DEFAULT_ORG to an organisation it joined`);
  if (!f.hasKey) return cannot("the node has no key file (`orch hub keygen` makes one): an organisation's admission names the node's key");
  return { create: f.node };
}

/** A project on the host driver (host-driver): in no organisation, whatever the node's own is. */
export const isHostDriven = (p: { driver?: unknown }): boolean => p.driver === HOST_DRIVER;

/** The own organisation among contexts held, by its mark; undefined where none is marked. */
export const ownOf = (held: readonly { name: string; own?: boolean | true }[] | undefined): string | undefined => held?.find((c) => c.own)?.name;

/**
 * A project's organisation at run time ('' for none): its field; none for a host-driver project; else the node's own
 * organisation where there is one (`own`); else none.
 */
export function projectOrganisation(p: { organisation?: unknown; driver?: unknown }, own: string | undefined): string {
  if (typeof p.organisation === 'string' && p.organisation !== '') return p.organisation;
  if (isHostDriven(p)) return '';
  return own ?? '';
}
