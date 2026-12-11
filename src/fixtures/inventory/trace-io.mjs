// Preloaded (`node --import`) ahead of src/cli.ts by src/inventorycli.test.ts, so the command is watched as an
// operator runs it — its .env loaded at import, every module's top level run. It records every attempt the process
// makes to change a file by path, to reach the network (a socket, a DNS lookup, fetch) or to start another process
// (ssh, docker: how a sandbox is reached), and refuses the last two; at exit the record is the last line of standard
// error: `trace-io [...]`. Patched before any other module loads, and `syncBuiltinESMExports` carries the patches
// into `import { writeFileSync } from 'node:fs'` and the like. What the TypeScript loader does for itself in every
// `orch` run (tsx, as in the image's entrypoint: its cache directory under the temp directory, a pipe to a parent
// `tsx watch`) is not the command's and passes unrecorded — told apart by the caller on the stack.
import childProcess from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

const attempts = [];
const loader = () => /[\\/]node_modules[\\/]tsx[\\/]/.test(new Error().stack ?? '');
const report = fs.writeSync; // by descriptor and unpatched: the record itself writes no file

const WRITE_FLAGS = fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_APPEND | fs.constants.O_TRUNC;
const writes = (flags) => (typeof flags === 'number' ? (flags & WRITE_FLAGS) !== 0 : typeof flags === 'string' && /[wa+]/.test(flags));

function watch(obj, name, label, when = () => true) {
  const f = obj[name];
  if (typeof f !== 'function') return;
  obj[name] = function (...args) {
    if (when(args) && !loader()) attempts.push(`${label} ${String(args[0])}`);
    return f.apply(this, args);
  };
}
for (const n of ['writeFile', 'appendFile', 'mkdir', 'mkdtemp', 'rename', 'unlink', 'rm', 'rmdir', 'copyFile', 'cp', 'symlink', 'link', 'truncate', 'chmod', 'chown', 'utimes']) {
  watch(fs, n, `write ${n}`);
  watch(fs, `${n}Sync`, `write ${n}Sync`);
  watch(fs.promises, n, `write promises.${n}`);
}
watch(fs, 'createWriteStream', 'write createWriteStream');
watch(fs, 'openSync', 'write openSync', (a) => writes(a[1]));
watch(fs, 'open', 'write open', (a) => writes(a[1]));
watch(fs.promises, 'open', 'write promises.open', (a) => writes(a[1]));

function refuse(what) {
  attempts.push(what);
  return new Error(`trace-io: refused ${what}`);
}
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  if (loader()) return connect.apply(this, args);
  const a = Array.isArray(args[0]) ? args[0][0] : args[0]; // net.connect passes its arguments normalized
  throw refuse(`connect ${a && typeof a === 'object' ? (a.path ?? `${a.host ?? 'localhost'}:${a.port}`) : args.filter((x) => typeof x !== 'function').join(' ')}`);
};
dns.lookup = (host) => {
  throw refuse(`lookup ${host}`);
};
dns.promises.lookup = async (host) => {
  throw refuse(`lookup ${host}`);
};
globalThis.fetch = async (input) => {
  throw refuse(`fetch ${String(input?.url ?? input)}`);
};
for (const n of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  childProcess[n] = (cmd) => {
    throw refuse(`${n} ${cmd}`);
  };
}
syncBuiltinESMExports();

process.on('exit', () => report(2, `\ntrace-io ${JSON.stringify(attempts)}\n`));
