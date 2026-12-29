import { randomUUID } from 'node:crypto';
import type { SandboxHandle } from '../driver.js';
import { MAX_TOPICS, TOPIC, TOPIC_BYTES, TOTAL_BYTES, type Notes } from '../brain/shared.js';
import { sq } from '../sshdocker.js';
import { asUser } from './workspace.js';

// The only privileged write is to an unpredictable, holder-owned staging file.
// Drop privileges *before* following any member-controlled directory, including
// CLI rollout paths. The argv visible to another UID must contain no note text.
export function memberIO(box: Pick<SandboxHandle, 'exec' | 'uploadFile'>, user: string) {
  const sh = (command: string) => asUser(user) + 'sh -c ' + sq('umask 077; cd "$HOME" || exit 1; ' + command);
  const exec = (command: string) => box.exec(sh(command), { timeout: 60 });
  async function stdin(data: Buffer, command: string) {
    const tmp = '/root/.aven-journal-' + randomUUID();
    try {
      await box.uploadFile(data, tmp);
      const result = await box.exec(sh(command) + ' <' + tmp, { timeout: 60 });
      if (result.exitCode !== 0) throw Error('Member journal transfer failed');
      return result.result;
    } finally {
      await box.exec('rm -f -- ' + tmp, { timeout: 10 }).catch(() => {});
    }
  }
  return {
    exec,
    async uploadFile(data: Buffer, path: string) {
      // Restore never replaces an existing native session, even on a race.
      await stdin(data, 'set -C; cat > ' + sq(path));
    },
    async seed(dir: string, files: Notes) {
      await stdin(Buffer.from(JSON.stringify(files)), copyCommand(dir, 'seed'));
    },
    async delta(dir: string, hashes: Notes) {
      const result = await stdin(Buffer.from(JSON.stringify(hashes)), copyCommand(dir, 'delta'));
      let value;
      try {
        value = JSON.parse(result);
      } catch {
        // A JSON parse error may include part of a private record.
        throw Error('Unreadable memory response');
      }
      if (!value?.files || typeof value.files !== 'object' || Array.isArray(value.files) || !Number.isSafeInteger(value.skipped)) {
        throw Error('Invalid memory response');
      }
      return value as { files: Notes; skipped: number };
    },
  };
}

// The sandbox already requires Node for both CLIs. No shell expansion of file names,
// links, special files, unbounded reads or recursive copies of CLI state.
export function copyCommand(dir: string, mode: 'seed' | 'delta'): string {
  const script = `
const fs = require("node:fs"), c = require("node:crypto");
const input = JSON.parse(fs.readFileSync(0, "utf8"));
const ok = ${TOPIC.toString()};
const dir = process.argv[1];
fs.mkdirSync(dir, {recursive:true, mode:0o700});
if (!fs.lstatSync(dir).isDirectory()) throw Error("unsafe memory directory");
process.chdir(dir);
if (process.argv[2] === "seed") {
  // A stopped or failed turn can leave uncommitted drafts. Keep them outside
  // the working set, so a later successful no-op cannot publish them.
  let quarantine;
  for (const file of fs.readdirSync(".")) {
    if (!ok.test(file) || Object.hasOwn(input,file)) continue;
    quarantine ??= fs.mkdtempSync("../.unpublished-");
    fs.renameSync(file, quarantine + "/" + file);
  }
  for (const [file, text] of Object.entries(input)) {
    if (!ok.test(file)) throw Error("invalid memory name");
    const tmp = ".seed-" + c.randomUUID();
    fs.writeFileSync(tmp, text, {flag:"wx",mode:0o600});
    fs.renameSync(tmp, file);
  }
} else {
  let total = 0, count = 0, skipped = 0;
  const files = Object.create(null);
  for (const file of fs.readdirSync(".").sort()) {
    if (!ok.test(file)) continue;
    if (++count > ${MAX_TOPICS}) { skipped++; continue; }
    let fd;
    try {
      if (!fs.lstatSync(file).isFile()) { skipped++; continue; }
      fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const info = fs.fstatSync(fd);
      if (!info.isFile() || info.nlink !== 1 || info.size > ${TOPIC_BYTES} || total + info.size > ${TOTAL_BYTES}) { skipped++; continue; }
      const buf = Buffer.alloc(info.size);
      if (fs.readSync(fd, buf) !== info.size || fs.fstatSync(fd).size !== info.size) { skipped++; continue; }
      total += info.size;
      if (c.createHash("sha256").update(buf).digest("hex") !== input[file]) files[file] = new TextDecoder("utf8", {fatal:true}).decode(buf);
    } catch { skipped++; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  process.stdout.write(JSON.stringify({ files, skipped }));
}`;
  return 'node -e ' + sq(script) + ' ' + sq(dir) + ' ' + mode;
}
