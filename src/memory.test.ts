import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostMemoryDir, hostMemorySettingsScript, memoryDir, memoryFilePath } from './memory.js';

test('memoryDir maps a session cwd to its auto-memory path', () => {
  assert.equal(memoryDir('/root/work/team/my_repo.v2'), '/root/.claude/projects/-root-work-team-my-repo-v2/memory');
  assert.equal(memoryDir('/root/work/caldora'), '/root/.claude/projects/-root-work-caldora/memory');
  assert.equal(
    memoryDir('/root/work/caldora/caldora-admin'),
    '/root/.claude/projects/-root-work-caldora-caldora-admin/memory',
  );
});

test('memoryFilePath defaults to the MEMORY.md index', () => {
  assert.equal(
    memoryFilePath('/root/work/caldora'),
    '/root/.claude/projects/-root-work-caldora/memory/MEMORY.md',
  );
});

test('memoryFilePath resolves a safe topic, with or without a .md suffix', () => {
  const dir = '/root/.claude/projects/-root-work-caldora/memory';
  assert.equal(memoryFilePath('/root/work/caldora', 'project_caldora_overview'), `${dir}/project_caldora_overview.md`);
  assert.equal(memoryFilePath('/root/work/caldora', 'project_caldora_overview.md'), `${dir}/project_caldora_overview.md`);
  assert.equal(memoryFilePath('/root/work/caldora', 'notes-1'), `${dir}/notes-1.md`);
});

test('memoryFilePath rejects unsafe topics (traversal / separators / metacharacters)', () => {
  for (const bad of ['../secrets', 'a/b', '..', 'foo/../bar', 'foo bar', 'foo;rm -rf', '.ssh/id_rsa', '$(whoami)']) {
    assert.equal(memoryFilePath('/root/work/caldora', bad), null, `should reject: ${bad}`);
  }
});

test('memoryDir — a host project\'s (home given) is under the machine user\'s home, every non-alphanumeric a dash', () => {
  assert.equal(memoryDir('/Users/mira/my_notes.d', '/Users/mira'), '/Users/mira/.claude/projects/-Users-mira-my-notes-d/memory');
});

test('hostMemoryDir — the first value the CLI accepts wins; none, the default under the user\'s home', () => {
  const home = '/Users/mira';
  const cwd = '/Users/mira/notes';
  assert.equal(hostMemoryDir('', home, cwd), '/Users/mira/.claude/projects/-Users-mira-notes/memory');
  assert.equal(hostMemoryDir('autoMemoryDirectory=/Users/mira/notes/.claude/memory/\n', home, cwd), '/Users/mira/notes/.claude/memory');
  assert.equal(hostMemoryDir('autoMemoryDirectory=~/mem\nautoMemoryDirectory=/elsewhere\n', home, cwd), '/Users/mira/mem');
  // A form the CLI refuses (relative, a bare ~) counts as not set: the next file decides.
  assert.equal(hostMemoryDir('autoMemoryDirectory=mem\nautoMemoryDirectory=~\nautoMemoryDirectory=/srv/mem\n', home, cwd), '/srv/mem');
});

test('hostMemorySettingsScript — run by sh: the folder\'s local file over its shared one over the user\'s, and only the value leaves', () => {
  const root = mkdtempSync(join(tmpdir(), 'hostmem-'));
  try {
    const home = join(root, 'home of mira'); // a space: every path in the script is quoted
    const cwd = join(home, 'notes');
    mkdirSync(join(home, '.claude'), { recursive: true });
    mkdirSync(join(cwd, '.claude'), { recursive: true });
    const run = () => execFileSync('sh', ['-c', hostMemorySettingsScript(home, cwd)], { encoding: 'utf8' });

    assert.equal(run(), '', 'no settings file: nothing, exit 0');
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ autoMemoryDirectory: '~/mem' }, null, 2));
    writeFileSync(join(cwd, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: [] } }));
    writeFileSync(join(cwd, '.claude', 'settings.local.json'), '{ "env": { "API_KEY": "sk-secret" }, "autoMemoryDirectory" : "/srv/notes mem" }');
    const out = run();
    assert.equal(out, 'autoMemoryDirectory=/srv/notes mem\nautoMemoryDirectory=~/mem\n');
    assert.ok(!out.includes('sk-secret'));
    assert.equal(hostMemoryDir(out, home, cwd), '/srv/notes mem');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
