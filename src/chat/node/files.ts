// The link authorizes each chunk as a separate project ask. Staging is deliberately volatile:
// a restart loses unfinished uploads, never a file already attached to the holder's journal.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync, readSync } from 'node:fs';
import { MAX_BYTES, MAX_FILES, isSupported, mimeOf, sanitizeName } from '../../attachments.js';
import { findUpload, storeUpload, type StoredFile } from '../web/files.js';
import { roomConv } from '../web/keys.js';
import { Refused } from '../../messaging/nodelink.js';

export const CHUNK = 144 * 1024;
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const deny = (): never => {
  throw new Refused('not allowed', 'file unavailable or upload incomplete');
};
export type FileAsk =
  | { op: 'info' }
  | { op: 'get'; id: string; offset: number; msg: string }
  | { op: 'put'; id: string; as: string; name: string; size: number; digest: string; offset: number; data: string };
type Stage = { scope: string; name: string; size: number; digest: string; data: Buffer; at: number; expires: number };
export type FileCall = (request: FileAsk) => Promise<unknown>;

export async function upload(call: FileCall, as: string, name: string, bytes: Buffer) {
  const id = randomUUID();
  const digest = hash(bytes);
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    const data = bytes.subarray(offset, offset + CHUNK).toString('base64');
    const result = await call({ op: 'put', as, id, name, size: bytes.length, digest, offset, data });
    if (result !== id) throw new Error('Remote upload refused');
  }
  return { id, name: sanitizeName(name), size: bytes.length };
}

export class NodeFiles {
  private staged = new Map<string, Stage>();
  constructor(
    readonly root: string,
    readonly limit = MAX_BYTES,
  ) {}
  private prune() {
    for (const [id, f] of this.staged) if (f.expires <= Date.now()) this.staged.delete(id);
  }
  put(conv: string, v: Extract<FileAsk, { op: 'put' }>) {
    this.prune();
    if (
      typeof v.id !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(v.id) ||
      typeof v.as !== 'string' ||
      !v.as ||
      v.as.length > 256 ||
      typeof v.name !== 'string' ||
      !v.name ||
      v.name.length > 200 ||
      !isSupported(mimeOf(v.name), v.name) ||
      !Number.isSafeInteger(v.size) ||
      v.size < 1 ||
      v.size > Math.min(this.limit, MAX_BYTES) ||
      typeof v.digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(v.digest) ||
      typeof v.data !== 'string' ||
      !Number.isSafeInteger(v.offset) ||
      v.offset < 0 ||
      v.offset % CHUNK ||
      v.offset >= v.size
    )
      return deny();
    const part = Buffer.from(v.data, 'base64');
    if (part.length !== Math.min(CHUNK, v.size - v.offset) || part.toString('base64') !== v.data) return deny();
    const scope = JSON.stringify([conv, v.as]);
    let f = this.staged.get(v.id);
    if (!f) {
      if (v.offset || this.staged.size >= 100 || [...this.staged.values()].reduce((n, x) => n + x.size, v.size) > 100 * 1024 * 1024)
        return deny();
      f = { scope, name: v.name, size: v.size, digest: v.digest, data: Buffer.alloc(v.size), at: 0, expires: Date.now() + 600_000 };
      this.staged.set(v.id, f);
      setTimeout(() => this.prune(), 600_001).unref();
    }
    if (scope !== f.scope || v.name !== f.name || v.digest !== f.digest || v.size !== f.size || v.offset > f.at) return deny();
    if (v.offset < f.at) return part.equals(f.data.subarray(v.offset, v.offset + part.length)) ? v.id : deny();
    part.copy(f.data, f.at);
    f.at += part.length;
    if (f.at === f.size && hash(f.data) !== f.digest) {
      this.staged.delete(v.id);
      return deny();
    }
    return v.id;
  }
  take(conv: string, as: string, ids: unknown, target = roomConv(hash(Buffer.from(conv)))) {
    this.prune();
    if (!Array.isArray(ids) || ids.length > MAX_FILES || new Set(ids).size !== ids.length) return deny();
    const files = ids.map((id) => {
      const f = this.staged.get(id);
      if (!f || f.scope !== JSON.stringify([conv, as]) || f.at !== f.size) return deny();
      return f;
    });
    const saved = files.map((f) => storeUpload(this.root, target, f.name, f.data));
    for (const id of ids) this.staged.delete(id);
    return saved;
  }
  save(conv: string, name: string, data: Buffer) {
    return storeUpload(this.root, roomConv(hash(Buffer.from(conv))), name, data);
  }
  read(conv: string, id: string, offset: number, file?: StoredFile) {
    const f = file ?? findUpload(this.root, hash(Buffer.from(conv)), id, '');
    if (!f || f.id !== id || !Number.isSafeInteger(offset) || offset < 0 || offset >= f.size || offset % CHUNK) return deny();
    const b = Buffer.alloc(Math.min(f.size - offset, CHUNK));
    const fd = openSync(f.path, 'r');
    try {
      if (readSync(fd, b, 0, b.length, offset) !== b.length) return deny();
      return b.toString('base64');
    } finally {
      closeSync(fd);
    }
  }
}
