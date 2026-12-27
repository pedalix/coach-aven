// The base entry stays readable by every release. This signed extension is bound to the exact
// entry signature, so a newer base without the extension always loses rights, even via an old peer.
import { INSTALLATION_RE, KEY_RE, parseEmail } from '../messaging/protocol.js';
import { signOwners, verifyOwners, type NodeCode, type OrgKey } from './admission.js';
import type { OrgEntry } from './entry.js';

export interface Owner extends NodeCode {
  person: string;
  generation: number;
}
export interface Owners {
  v: 1;
  rows: Owner[];
  sig: string;
}

export function ownerName(input: unknown): string | undefined {
  const name = parseEmail(input);
  return name && !/[\p{Cc}\p{Cf}*]/u.test(name) ? name : undefined;
}
const bytes = (entry: OrgEntry, rows: Owner[]) =>
  JSON.stringify([entry.sig, rows.map(r => [r.key, r.name, r.person, r.generation])]);

function rowsValid(e: OrgEntry, rows: Owner[]): boolean {
  return !e.issuer && Array.isArray(rows) && rows.length > 0 && rows.length <= 64 &&
    rows.every((r, i) => r && typeof r === 'object' && Object.keys(r).length === 4 &&
      typeof r.name === 'string' && INSTALLATION_RE.test(r.name) && typeof r.key === 'string' && KEY_RE.test(r.key) &&
      !e.removed.includes(r.key) && typeof r.person === 'string' && ownerName(r.person) === r.person &&
      Number.isSafeInteger(r.generation) && r.generation > 0 && r.generation <= e.number &&
      (!i || rows[i-1].key < r.key)) && new Set(rows.map(r => r.name)).size === rows.length &&
      Buffer.byteLength(JSON.stringify(rows)) <= 16384;
}

export function issueOwners(e: OrgEntry, input: Owner[], key: OrgKey): Owners | undefined {
  if (!input.length) return;
  const rows = [...input].sort((a,b) => a.key < b.key ? -1 : a.key === b.key ? 0 : 1);
  if (key.public !== e.key || !rowsValid(e, rows)) throw new Error('Invalid or oversized organisation owner list.');
  return { v: 1, rows, sig: signOwners(bytes(e, rows), key) };
}

export function readOwners(e: OrgEntry, input: unknown): Owners | undefined {
  const x = input as Owners | undefined;
  if (x?.v !== 1 || Object.keys(x).length !== 3 || typeof x.sig !== 'string' || !/^[\w-]{86}$/.test(x.sig) ||
      !rowsValid(e, x.rows) || !verifyOwners(bytes(e,x.rows), x.sig, e.key)) return;
  return x;
}

export function ownerOf(pin: { entry: OrgEntry; owners?: Owners }, node: NodeCode): Owner | undefined {
  if (!pin.entry.issuer && !pin.entry.removed.includes(node.key))
    return pin.owners?.rows.find(r => r.name === node.name && r.key === node.key);
}
