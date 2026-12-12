// Organisations for the tests (OpenSpec `organisation-membership` D15 to D17): each is a real key made at each run, held
// here as the node that keeps it holds it, with the newest entry it signed. A test admits a node, removes one or changes
// the provider the way that node would, through the functions of `src/org/admission.ts`, and hands the result to the
// nodes of its cast. No files and no network: `src/org/orgs.ts` has both, and its own tests.
import { admission, newOrgKey, signEntry, type Admission, type NodeCode, type OrgKey, type Unsigned } from '../../org/admission.js';
import { providerFields, type OrgEntry, type OrgProvider } from '../../org/entry.js';

export interface TestOrg {
  name: string;
  /** Its id: its public key. */
  id: string;
  key: OrgKey;
  /** The newest entry. */
  entry: OrgEntry;
  /** A node's admission, signed now. */
  admit(node: NodeCode): Admission;
  /** Signs the next entry with these changes, and returns it. */
  next(change?: Partial<Omit<Unsigned, 'name' | 'key' | 'number'>>): OrgEntry;
  /** The next entry, with the node's key among the removed. */
  remove(node: Pick<NodeCode, 'key'>): OrgEntry;
  /** The next entry, naming this provider, or none. */
  provider(p: OrgProvider | undefined): OrgEntry;
}

/** The provider fields of an entry with the two defaults and `operators` as the operators' group, unless given. */
export const providerAt = (issuer: string, over: Partial<OrgProvider> = {}): OrgProvider =>
  providerFields({ issuer, clientId: 'aven-nodes', operators: 'operators', ...over })!;

/** A new organisation; `at` (ms) is the time of its first entry and of its admissions, moved on by a minute at each entry. */
export function testOrg(name: string, provider?: OrgProvider, at = Date.UTC(2026, 11, 1, 9, 0, 0)): TestOrg {
  const key = newOrgKey();
  const when = (n: number): string => new Date(at + (n - 1) * 60_000).toISOString();
  const org: TestOrg = {
    name, id: key.public, key,
    entry: signEntry({ name, key: key.public, number: 1, at: when(1), ...provider, removed: [] }, key),
    admit: (node) => admission(node, when(org.entry.number), key),
    next(change = {}) {
      const { sig: _, ...held } = org.entry;
      const number = held.number + 1;
      return (org.entry = signEntry({ ...held, at: when(number), ...change, number }, key));
    },
    remove: (node) => org.next({ removed: [...org.entry.removed, node.key] }),
    provider: (p) => org.next({ issuer: undefined, clientId: undefined, operators: undefined, groupsClaim: undefined, signInHours: undefined, ...p }),
  };
  return org;
}
