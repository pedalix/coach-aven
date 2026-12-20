import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOST_REFUSAL, hostClaudeProjectDir, hostCwd, hostProjectProblems, hostTurnRefusal, type HostTurn } from './hostproject.js';
import type { ProjectConfig } from './projects.js';

const host = (extra: Partial<ProjectConfig> = {}): ProjectConfig => ({ slug: 'desk', repos: [], driver: 'host', ...extra });

test('hostProjectProblems — a bare host project, sources, tools and messaging.send are fine', () => {
  assert.deepEqual(hostProjectProblems(host()), []);
  assert.deepEqual(hostProjectProblems(host({ hostDir: '~/code', tools: ['notes'], messaging: { send: true }, systemPrompt: 'x' })), []);
  for (const d of ['~', '~/', '/Users/mira/work', '/home/mira/my-repo.v2']) assert.deepEqual(hostProjectProblems(host({ hostDir: d })), [], d);
});

test('hostProjectProblems — each refused field is named once, with its reason', () => {
  const all = hostProjectProblems(
    host({ repos: ['Org/x'], organisation: 'bluefin', messaging: { accept: ['*'], skills: ['*'] }, asanaProjects: ['1'], mcp: [{ name: 'm', url: 'https://m.example' }], sandbox: {}, cliVersion: '2.1.332', githubAuth: 'app' }),
  );
  assert.equal(all.length, 9);
  for (const f of ['"repos"', '"organisation"', '"messaging.accept"', '"messaging.skills"', '"youtrackProjects"/"asanaProjects"', '"mcp"', '"sandbox"', '"cliVersion"', '"gitFlow"/"githubAuth"']) {
    assert.ok(all.some((l) => l.startsWith(f)), f);
  }
});

test('hostProjectProblems — a hostDir that is relative, has "..", a space or a quote is refused; on a sandbox project any hostDir is', () => {
  for (const d of ['code', '~mira', '~/../etc', '/a/../b', '~/my code', "~/it's"]) assert.equal(hostProjectProblems(host({ hostDir: d })).length, 1, d);
  assert.deepEqual(hostProjectProblems({ slug: 'shop', repos: ['Org/shop'], hostDir: '~' }), ['"hostDir" (only a project with "driver": "host" has one)']);
  assert.deepEqual(hostProjectProblems({ slug: 'shop', repos: ['Org/shop'] }), []);
});

test('hostCwd — ~ is the home, a trailing slash goes, an absolute path stays', () => {
  assert.equal(hostCwd(undefined, '/Users/mira'), '/Users/mira');
  assert.equal(hostCwd('~', '/home/mira'), '/home/mira');
  assert.equal(hostCwd('~/', '/home/mira'), '/home/mira');
  assert.equal(hostCwd('~/code/', '/home/mira'), '/home/mira/code');
  assert.equal(hostCwd('/srv/notes', '/home/mira'), '/srv/notes');
  assert.equal(hostCwd('/', '/home/mira'), '/');
});

test('hostClaudeProjectDir — every character but a letter or a digit becomes -, as the CLI names the directory', () => {
  assert.equal(hostClaudeProjectDir('/Users/mira', '/Users/mira/my_repo.v2'), '/Users/mira/.claude/projects/-Users-mira-my-repo-v2');
});

// ── the turn gate ────────────────────────────────────────────────────────────────────────────────────────────────

const ops: Record<string, string[]> = { default: ['U_OWEN'], web: ['local'] };
const named = (surface: string | undefined, user: string): boolean => (ops[surface ?? 'default'] ?? []).includes(user);
const t = (x: Partial<HostTurn>): HostTurn => ({ key: 'thread:1', ...x });

test('hostTurnRefusal — a named operator of the home workspace drives; on another surface, the one that names them', () => {
  assert.equal(hostTurnRefusal(t({ speaker: 'U_OWEN' }), named), undefined);
  assert.equal(hostTurnRefusal(t({ key: 'web:thread:1', surface: 'web', speaker: 'local' }), named), undefined);
  // The same id on a surface that does not name it is nobody's operator.
  assert.equal(hostTurnRefusal(t({ key: 'web:thread:1', surface: 'web', speaker: 'U_OWEN' }), named), HOST_REFUSAL);
});

test('hostTurnRefusal — anybody else, a client workspace, a turn nobody spoke and a turn from elsewhere are refused', () => {
  const refused: HostTurn[] = [
    t({ speaker: 'U_MIRA' }), // a person, not an operator
    t({ key: 'T0CLIENT22:thread:1', tenant: 'T0CLIENT22', speaker: 'U_OWEN' }), // an operator's id, in a client workspace
    t({}), // no speaker: a poller's thread, a tidy
    t({ speaker: 'U_OWEN', fromElsewhere: true }), // another agent's task, a poller's turn, autofix
    t({ key: 'node-chat:thread:1', surface: 'node-chat', speaker: 'owen@server' }), // another node's person
  ];
  for (const x of refused) assert.equal(hostTurnRefusal(x, named), HOST_REFUSAL, JSON.stringify(x));
  // Without any way to name operators, nobody drives a host project.
  assert.equal(hostTurnRefusal(t({ speaker: 'U_OWEN' }), () => false), HOST_REFUSAL);
});

test('hostTurnRefusal — a routine runs when a named operator of the home workspace made it, whoever is in its thread', () => {
  assert.equal(hostTurnRefusal(t({ routineCreator: { user: 'U_OWEN' } }), named), undefined);
  assert.equal(hostTurnRefusal(t({ routineCreator: { surface: 'web', user: 'local' } }), named), undefined);
  assert.equal(hostTurnRefusal(t({ routineCreator: { user: 'U_MIRA' } }), named), HOST_REFUSAL);
  assert.equal(hostTurnRefusal(t({ routineCreator: { user: 'U_OWEN', tenant: 'T0CLIENT22' } }), named), HOST_REFUSAL);
});
