// The running link (`createNodeLink`, OpenSpec `node-login`) over the test machines of ./nodes.ts, for the tests of
// the transports that carry it (src/messaging/hubclient.test.ts, runtime.test.ts): a machine's pinned entries as the
// contexts the plane reads, its sign-ins as the proofs `proofFor` would read from its files, and the in-memory
// providers' keys as the one `keysOf` of the process. Real proofs, verified by block 2's `proven`; no network.
import type { Authority } from '../../authority.js';
import type { Context } from '../../org/node.js';
import type { KeysOf } from '../../org/proof.js';
import type { ProofOf } from '../../messaging/nodelink.js';
import type { Verdict } from '../../rules.js';
import { T0, providers, type Machine } from './nodes.js';

/** A machine's pinned entries, as the contexts of its files (`readContexts`). */
export const contextsOf = (m: Machine): Context[] =>
  m.pins.map((entry) => ({ name: entry.name, id: m.orgs[entry.name]!, entry, from: 'file', at: new Date(T0).toISOString(), by: m.signIns[0]?.person ?? '' }));

/** `proofFor` over a machine's sign-ins: the person's own where they are signed in, else the one in force that lasts longest. */
export const proofOfMachine =
  (m: Machine): ProofOf =>
  (ctx, person, at) => {
    const live = m.signIns.filter((s) => s.org === ctx.id && s.until > at);
    const own = person === undefined ? undefined : live.find((s) => s.person === person);
    const s = own ?? [...live].sort((a, b) => b.until - a.until)[0];
    return s && { proof: s.proof as never, until: s.until, ...(own ? { person: own.person } : {}) };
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
