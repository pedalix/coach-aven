import test from 'node:test';
import assert from 'node:assert/strict';
import { account, asUser, checkCommand, exchange, home, prepare } from './workspace.js';
import { codexCommand } from '../codex.js';
import { claudeLaunch } from '../claudeSession.js';
import { DEFAULT_GIT_IDENTITY } from '../gitidentity.js';

test('both persistent transports use a fixed unprivileged user and a separate home for every run, goal and seat', () => {
  const name = account('x', 1, 'one');
  const cwd = home(name) + '/work';
  assert.equal(new Set([name, account('x', 2, 'one'), account('x', 1, 'two'), account('y', 1, 'one')]).size, 4);
  const a = claudeLaunch({ memberUser: name }).command(cwd);
  const b = codexCommand(cwd, { memberUser: name, identity: DEFAULT_GIT_IDENTITY });
  for (const cmd of [a, b]) {
    assert.ok(cmd.includes(asUser(name)));
    assert.match(cmd, /--clear-groups --no-new-privs/);
    assert.ok(cmd.includes('HOME=' + home(name)));
  }
  assert.ok(b.includes('CODEX_HOME=' + home(name) + '/.codex'));
  assert.doesNotMatch(b, /\/root\/.codex/);
  assert.throws(() => asUser('root'));
  assert.throws(() => home('av' + 'a'.repeat(20) + ';id'));
  assert.match(prepare(name, 'a'.repeat(40)), /test ! -w \/var\/run\/docker.sock/);
});
test('a check accepts only a pinned input and one named script', () => {
  const revision = 'a'.repeat(40);
  for (const bad of ['../test', 'job;ls', 'name --flag', 'job.sh', '$(id)', '']) assert.throws(() => checkCommand(revision, bad));
  assert.throws(() => checkCommand('HEAD', 'check'));
  assert.match(checkCommand(revision, 'browser'), /exec \/opt\/aven\/ensemble\/checks\/browser <\/dev\/null >\/dev\/null 2>&1/);
});

test('a provider resume id is validated and quoted before dropping the administrative uid', () => {
  const memberUser = account('x', 1, 'one');
  const launch = (resumeSessionId: string) => claudeLaunch({ memberUser, resumeSessionId }).command(home(memberUser) + '/work');
  assert.match(launch('a123-456'), /--resume 'a123-456'/);
  for (const invalid of ['a b', "a'b", 'a;b', '-x', 'a\nb']) assert.throws(() => launch(invalid), /Invalid ensemble/);
});
test('the run and version select the only supplementary group and a per-user drop, default launches remain blind', () => {
  const memberUser = account('r', 1, 'primary'),
    memberGroup = exchange('r', 1);
  assert.notEqual(memberGroup, exchange('r', 2));
  assert.notEqual(memberGroup, exchange('other', 1));
  assert.throws(() => asUser(memberUser, 'docker'));
  assert.throws(() => prepare(memberUser, 'a'.repeat(40), 'ax0;id'));
  const setup = prepare(memberUser, 'a'.repeat(40), memberGroup);
  assert.ok(setup.includes('-m 2750 -o ' + memberUser + ' -g ' + memberGroup));
  assert.ok(setup.includes('/var/lib/aven-exchange/' + memberGroup + '/' + memberUser));
  const cwd = home(memberUser) + '/work';
  for (const cmd of [
    claudeLaunch({ memberUser, memberGroup }).command(cwd),
    codexCommand(cwd, { memberUser, memberGroup, identity: DEFAULT_GIT_IDENTITY }),
  ]) {
    assert.ok(cmd.includes(asUser(memberUser, memberGroup)));
    assert.ok(cmd.includes('AVEN_EXCHANGE=/var/lib/aven-exchange/' + memberGroup));
    assert.ok(!cmd.includes('--init-groups'));
  }
  assert.doesNotMatch(prepare(memberUser, 'a'.repeat(40)), /AVEN_EXCHANGE|groupadd/);
});
