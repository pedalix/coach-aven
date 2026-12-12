// The running link (`createNodeLink`, OpenSpec `node-login`) over the test machines of ./nodes.ts, for the tests of
// the transports that carry it (src/messaging/hubclient.test.ts, runtime.test.ts): the organisations a machine holds
// as the contexts the plane reads, its sign-ins as the proofs `proofFor` would read from its files, and the in-memory
// providers' keys as the one `keysOf` of the process. Real admissions and proofs, verified as a node does; no network.
import type { Authority } from '../../authority.js';
import type { Context } from '../../org/orgs.js';
import type { KeysOf } from '../../org/proof.js';
import type { ProofOf } from '../../messaging/nodelink.js';
import type { Verdict } from '../../rules.js';
import { T0, providers, take, type Machine } from './nodes.js';

/** The organisations a machine holds, as the contexts of its files (`readContexts`). */
export const contextsOf = (m: Machine): Context[] =>
  Object.entries(m.orgs).map(([name, o]) => ({ name, id: o.id, key: o.id, entry: o.entry, admission: o.admission, at: new Date(T0).toISOString() }));
/** The plane's `takeEntry` over a machine: a newer entry is kept, and its context answered. */
export const takeEntryOf =
  (m: Machine) =>
  (entry: Parameters<typeof take>[1]): Context | undefined =>
    take(m, entry) ? contextsOf(m).find((c) => c.name === entry.name) : undefined;

/** `proofFor` over a machine's sign-ins: the person's own where they are signed in and it is in force, else none. */
export const proofOfMachine =
  (m: Machine): ProofOf =>
  (ctx, person, at) => {
    const s = m.signIns.find((x) => x.org === ctx.id && x.until > at && x.person === person);
    return s && { proof: s.proof as never, person: s.person };
  };

/** The providers' keys, as `keysOf` reads them for an entry. */
export const machineKeys: KeysOf = async (entry) => Object.values(providers).find((p) => p.issuer === entry.issuer)!.keyMap();

/**
 * An authority that allows every ask and keeps what it was told to record: for the tests of a transport, where the
 * rules are not the subject (src/messaging/nodelink.test.ts runs the real one).
 */
export function allowingAuthority(): { authority: Authority; recorded: { ask: string; ok: boolean; via: string }[] } {
  const recorded: { ask: string; ok: boolean; via: string }[] = [];
  const authority = {
    proving: () => authority,
    check: (): Verdict => ({ ok: true, by: 'operator' }),
    record: (a: { id: string }, v: Verdict, via: string) => void recorded.push({ ask: a.id, ok: v.ok, via }),
  } as unknown as Authority;
  return { authority, recorded };
}
