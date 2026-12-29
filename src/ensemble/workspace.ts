import { digest, INPUT, key, requireThat } from './profile.js';

// An account per (run, goal version, seat), never a chat-supplied Unix name. These are
// collision barriers in a single trusted project. They are not a defence against a hostile kernel.
export function account(run: string, version: number, seat: string) {
  return 'av' + digest(JSON.stringify([run, version, seat])).slice(0, 20);
}
export function home(user: string) {
  requireThat(/^av[0-9a-f]{20}$/.test(user), 'Invalid sandbox account.');
  return '/var/lib/aven-members/' + user;
}

export function exchange(run: string, version: number) {
  return 'ax' + digest(JSON.stringify([run, version])).slice(0, 20);
}
function shared(group: string) {
  requireThat(/^ax[0-9a-f]{20}$/.test(group), 'Invalid exchange group.');
  return '/var/lib/aven-exchange/' + group;
}
export function asUser(user?: string, group?: string) {
  if (!user) return '';
  const dir = home(user);
  return (
    (group ? 'AVEN_EXCHANGE=' + shared(group) + ' ' : '') +
    'HOME=' +
    dir +
    ' USER=' +
    user +
    ' LOGNAME=' +
    user +
    ' TMPDIR=' +
    dir +
    '/tmp ' +
    '/usr/bin/setpriv --reuid=' +
    user +
    ' --regid=' +
    user +
    (group ? ' --groups="$(getent group ' + group + ' | cut -d: -f3)"' : ' --clear-groups') +
    ' --no-new-privs --inh-caps=-all --ambient-caps=-all --bounding-set=-all '
  );
}

// The scripts, source tree and sensitive mounts are provisioned by the operator. Refuse an empty
// or writable mount (e.g. lost after a host restart). No git fetch, project hooks or dependency
// install as root. The temporary root is never returned to a member until fully prepared.
export function guard(revision: string) {
  requireThat(/^[a-f0-9]{40}$/.test(revision), 'Expected a pinned revision.');
  return [
    'set -eu',
    'umask 077',
    'test ! -L /tmp/aven-sess',
    'install -d -m 700 /tmp/aven-sess',
    'chmod 700 /root',
    'findmnt -rn -o OPTIONS -M ' + INPUT + " | grep -Eq '(^|,)ro(,|$)'",
    'test "$(git -c safe.directory=' + INPUT + '/repo -C ' + INPUT + '/repo rev-parse HEAD)" = ' + revision,
  ].join('\n');
}
export function prepare(user: string, revision: string, group?: string) {
  const dir = home(user);
  const base = '/var/lib/aven-members';
  return [
    guard(revision),
    'install -d -m 711 ' + base,
    'id ' + user + ' >/dev/null 2>&1 || useradd -M -U -d ' + dir + ' -s /bin/bash ' + user,
    'if [ ! -d ' + dir + ' ]; then',
    '  tmp=$(mktemp -d ' + base + '/new-XXXXXXXX)',
    '  mkdir "$tmp/tmp" "$tmp/.codex"',
    '  cp -a --no-preserve=ownership ' + INPUT + '/repo "$tmp/work"',
    '  chown -R --no-dereference ' + user + ':' + user + ' "$tmp"',
    '  mv -T "$tmp" ' + dir,
    'fi',
    // The parent and group are holder-owned. Each primary can publish only in
    // its own drop. Never traverse the contents as root or trust a peer's .git.
    ...(group
      ? [
          'getent group ' + group + ' >/dev/null || groupadd -r ' + group,
          'install -d -m 711 /var/lib/aven-exchange',
          'install -d -m 750 -g ' + group + ' ' + shared(group),
          'install -d -m 2750 -o ' + user + ' -g ' + group + ' ' + shared(group) + '/' + user,
        ]
      : []),
    asUser(user, group) +
      'sh -ec \'test ! -r /root/.cc-token; test ! -w /var/run/docker.sock; test ! -r /tmp/aven-sess; cd "$HOME/work"; test -d .git\'',
  ].join('\n');
}

export function checkCommand(revision: string, name: string) {
  requireThat(key(name), 'Invalid check name.');
  const script = INPUT + '/checks/' + name;
  return [
    guard(revision),
    'test ! -L ' + script,
    'test -f ' + script,
    'cd /root',
    // No model-supplied arguments, environment or worktree. Only an exit code crosses this boundary.
    'exec ' + script + ' </dev/null >/dev/null 2>&1',
  ].join('\n');
}
