import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homeWorkspaceWarning, loadProjects, noProjectsReason, registryPrivilegeWarnings, setOwnTenants, sharingParties, type ProjectConfig } from './projects.js';
import { ensureSandboxScript } from './sshdocker.js';
import { resolveSandboxOptions } from './sandboxopts.js';
import { log } from './log.js';

// Each case gets its own throwaway config dir (loadProjects reads projects.d/ relative
// to the config file's location, so the fixture must be a real directory on disk).
function withConfigDir(fn: (dir: string, configPath: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'aven-projects-'));
  try {
    fn(dir, join(dir, 'projects.config.json'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const BASE = {
  projects: [
    { slug: 'alpha', repos: ['Org/alpha'], systemPrompt: 'json prompt', env: {}, mcp: [] },
    { slug: 'beta', repos: ['Org/beta'], env: {}, mcp: [] },
  ],
};

test('JSON-only config: systemPrompt comes from the JSON field', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify(BASE));
    const reg = loadProjects(cfg);
    assert.equal(reg.projects[0].systemPrompt, 'json prompt');
    assert.equal(reg.projects[1].systemPrompt, undefined);
  });
});

test('projects.d/<slug>.md wins over the JSON field; unknown-slug files are ignored', () => {
  withConfigDir((dir, cfg) => {
    writeFileSync(cfg, JSON.stringify(BASE));
    mkdirSync(join(dir, 'projects.d'));
    writeFileSync(join(dir, 'projects.d', 'alpha.md'), 'file prompt\nwith two lines\n');
    writeFileSync(join(dir, 'projects.d', 'ghost.md'), 'nobody reads this');
    const reg = loadProjects(cfg);
    assert.equal(reg.projects[0].systemPrompt, 'file prompt\nwith two lines');
    assert.equal(reg.projects[1].systemPrompt, undefined);
  });
});

test('an empty prompt file falls back to the JSON field', () => {
  withConfigDir((dir, cfg) => {
    writeFileSync(cfg, JSON.stringify(BASE));
    mkdirSync(join(dir, 'projects.d'));
    writeFileSync(join(dir, 'projects.d', 'alpha.md'), '\n  \n');
    const reg = loadProjects(cfg);
    assert.equal(reg.projects[0].systemPrompt, 'json prompt');
  });
});

test('validation: mcp entries need a name and a command or url', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(
      cfg,
      JSON.stringify({ projects: [{ slug: 'a', repos: ['O/r'], mcp: [{ name: 'x' }] }] }),
    );
    assert.throws(() => loadProjects(cfg), /"command" or "url"/);
  });
});

test('validation: an oauth object loads on a gateway-m2m entry; a malformed one fails the load naming the project', () => {
  const gw = (oauth: unknown, extra: Record<string, unknown> = { auth: 'gateway-m2m' }) => ({
    projects: [{ slug: 'caldora', repos: ['O/r'], mcp: [{ name: 'gw', url: 'http://gw.internal.example:4600/gw/caldora/mcp', ...extra, oauth }] }],
  });
  withConfigDir((_dir, cfg) => {
    const oauth = { tokenUrl: 'https://idp.example/oauth2/token', scope: 'gw-caldora/bot' };
    writeFileSync(cfg, JSON.stringify(gw(oauth)));
    assert.deepEqual(loadProjects(cfg).projects[0].mcp?.[0].oauth, oauth);
    const refused: [unknown, Record<string, unknown> | undefined, RegExp][] = [
      [oauth, {}, /project "caldora" mcp "gw": "oauth" only goes on an entry with "auth": "gateway-m2m"/],
      [{}, undefined, /project "caldora" mcp "gw" oauth\.tokenUrl must be an https URL/],
      [{ tokenUrl: 'http://idp.example/oauth2/token' }, undefined, /project "caldora" mcp "gw" oauth\.tokenUrl must be an https URL/],
      [{ ...oauth, scope: 7 }, undefined, /oauth\.scope must be a non-empty string/],
      [{ ...oauth, audience: false }, undefined, /oauth\.audience must be a non-empty string/],
      [{ ...oauth, resource: {} }, undefined, /oauth\.resource must be a non-empty string/],
      [{ ...oauth, clientAuth: 'jwt' }, undefined, /oauth\.clientAuth must be "basic" or "post"/],
      [{ ...oauth, clientSecret: 'leaked' }, undefined, /client credentials go in the env/],
    ];
    for (const [o, extra, re] of refused) {
      writeFileSync(cfg, JSON.stringify(gw(o, extra)));
      assert.throws(() => loadProjects(cfg), (e: Error) => re.test(e.message) && e.message.includes(cfg), JSON.stringify(o));
    }
  });
});

test('validation: slug and repos are required', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ projects: [{ slug: 'a', repos: [] }] }));
    assert.throws(() => loadProjects(cfg), /at least one repo/);
  });
});

// A node that holds no project (chat-write-path D20): the caller says whether the bot writes this file.
test('Scenario: Not where the bot does not write — an empty list fails the load, and the message says where it loads', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ projects: [] }));
    assert.throws(() => loadProjects(cfg), /expected \{ "projects": \[ … \] \} with at least one project — an empty list loads only where the bot writes this file \(CONFIG_WRITES=1 with RULES=1\)/);
    assert.throws(() => loadProjects(cfg, {}, { mayBeEmpty: false }), /at least one project/);
  });
});

test('Scenario: A node started with no project — where the bot writes the file an empty list loads; a file without the list never does', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ projects: [] }));
    assert.deepEqual(loadProjects(cfg, {}, { mayBeEmpty: true }).projects, []);
    writeFileSync(cfg, JSON.stringify({}));
    assert.throws(() => loadProjects(cfg, {}, { mayBeEmpty: true }), /with at least one project$/, 'no list at all is a broken file, not an empty node');
    writeFileSync(cfg, JSON.stringify({ projects: [{ slug: 'a', repos: [] }] }));
    assert.throws(() => loadProjects(cfg, {}, { mayBeEmpty: true }), /at least one repo/, 'a project still needs a repository');
  });
});

test('a node that holds no project answers with how the first one is added', () => {
  assert.equal(
    noProjectsReason({ projects: [] }, 'T0HOME111', 'T0HOME111'),
    "This workspace has no projects configured yet: the installation's project registry lists none. One of this node's operators adds the first with `add project:<slug> repo:<owner>/<name>`.",
  );
});

// ── slice 2: per-tenant registry (workspaces block) ──────────────────────────
import { teamProjects, projectOwnerTeam, workspacePrefix } from './projects.js';

const HOME = 'T0HOME111';
const CLIENT = 'T0CLIENT22';

const MULTI = {
  projects: BASE.projects,
  workspaces: { [HOME]: ['alpha', 'beta'], [CLIENT]: ['beta'] }, // beta is shared
};

test('teamProjects — no workspaces block: home gets all, others nothing', () => {
  const reg = { projects: BASE.projects };
  assert.deepEqual(teamProjects(reg, HOME, HOME).map((p) => p.slug), ['alpha', 'beta']);
  assert.deepEqual(teamProjects(reg, undefined, HOME).map((p) => p.slug), ['alpha', 'beta']);
  assert.deepEqual(teamProjects(reg, CLIENT, HOME), []);
  // static mode (no home known): the sole workspace sees everything
  assert.deepEqual(teamProjects(reg, 'T0WHATEVER', undefined).map((p) => p.slug), ['alpha', 'beta']);
});

test('teamProjects — with the block: explicit-only, config order preserved', () => {
  assert.deepEqual(teamProjects(MULTI, HOME, HOME).map((p) => p.slug), ['alpha', 'beta']);
  assert.deepEqual(teamProjects(MULTI, CLIENT, HOME).map((p) => p.slug), ['beta']);
  assert.deepEqual(teamProjects(MULTI, 'T0STRANGER', HOME), []); // installed-but-unmapped
  // undefined tenant (home context, e.g. pollers) resolves the home entry
  assert.deepEqual(teamProjects(MULTI, undefined, HOME).map((p) => p.slug), ['alpha', 'beta']);
});

test('projectOwnerTeam — first listing tenant wins; home without a block', () => {
  assert.equal(projectOwnerTeam(MULTI, 'beta', HOME), HOME); // shared → first in config order
  assert.equal(projectOwnerTeam(MULTI, 'alpha', HOME), HOME);
  assert.equal(projectOwnerTeam({ projects: BASE.projects }, 'alpha', HOME), HOME);
  const clientFirst = { projects: BASE.projects, workspaces: { [CLIENT]: ['beta'], [HOME]: ['alpha', 'beta'] } };
  assert.equal(projectOwnerTeam(clientFirst, 'beta', HOME), CLIENT);
  assert.equal(projectOwnerTeam(MULTI, 'ghost', HOME), HOME); // unknown slug → home fallback
});

test('validation: workspaces slugs must exist', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ ...BASE, workspaces: { T0X11111: ['nope'] } }));
    assert.throws(() => loadProjects(cfg), /unknown project "nope"/);
  });
});

test('workspaces entry object form: projects + per-workspace channelPrefix', () => {
  const reg = {
    projects: BASE.projects,
    workspaces: {
      [HOME]: ['alpha', 'beta'],
      [CLIENT]: { projects: ['beta'], channelPrefix: '' },
    },
  };
  // slug resolution treats both shapes identically
  assert.deepEqual(teamProjects(reg, CLIENT, HOME).map((p) => p.slug), ['beta']);
  assert.equal(projectOwnerTeam(reg, 'beta', HOME), HOME);
  // prefix: undefined for array/absent entries (→ deployment default), "" is a VALID override
  assert.equal(workspacePrefix(reg, HOME), undefined);
  assert.equal(workspacePrefix(reg, CLIENT), '');
  assert.equal(workspacePrefix(reg, undefined), undefined);
  const custom = { ...reg, workspaces: { [CLIENT]: { projects: ['beta'], channelPrefix: 'aven-' } } };
  assert.equal(workspacePrefix(custom, CLIENT), 'aven-');
});

test('validation accepts the object form and still catches unknown slugs in it', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ ...BASE, workspaces: { T0X11111: { projects: ['nope'] } } }));
    assert.throws(() => loadProjects(cfg), /unknown project "nope"/);
  });
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ ...BASE, workspaces: { T0X11111: { projects: ['alpha'], channelPrefix: '' } } }));
    assert.deepEqual(teamProjects(loadProjects(cfg), 'T0X11111', 'T0HOME').map((p) => p.slug), ['alpha']);
  });
});

test('a project with sources gets the replica mount merged into its sandbox options at load', () => {
  withConfigDir((dir, configPath) => {
    process.env.AVEN_DATA_DIR = join(dir, 'data');
    try {
      writeFileSync(
        configPath,
        JSON.stringify({
          projects: [
            { slug: 'ops', repos: ['Org/ops'], sandbox: { privileged: false, dind: false }, sources: { slack: { workspaces: ['T1'] } } },
            { slug: 'plain', repos: ['Org/plain'] },
          ],
        }),
      );
      const reg = loadProjects(configPath);
      const ops = reg.projects.find((p) => p.slug === 'ops')!;
      // Since host-tools the store never rides into the sandbox: the options are exactly the config's.
      assert.deepEqual(ops.sandbox, { privileged: false, dind: false }, 'no replica mount is injected');
      assert.equal(reg.projects.find((p) => p.slug === 'plain')!.sandbox, undefined, 'no sources → untouched');
      // A hand-written mount is the operator's own and stays as written.
      writeFileSync(
        configPath,
        JSON.stringify({ projects: [{ slug: 'ops', repos: ['Org/ops'], sandbox: { privileged: false, dind: false, mounts: ['/elsewhere:/data/sources'] }, sources: { slack: { workspaces: ['T1'] } } }] }),
      );
      assert.deepEqual(loadProjects(configPath).projects[0]!.sandbox?.mounts, ['/elsewhere:/data/sources']);
    } finally {
      delete process.env.AVEN_DATA_DIR;
    }
  });
});

test('githubAuth (project-github-auth): kept when the bot holds it; a missing setting or a typo fails the load, naming both', () => {
  const load = (githubAuth: unknown, env: Record<string, string>) =>
    parseRegistry(JSON.stringify({ projects: [{ slug: 'desk', repos: ['Harbor/desk'], githubAuth }] }), 'p.json', env);
  const both = { GITHUB_TOKEN: 'ghp', GITHUB_APP_ID: '7', GITHUB_APP_PRIVATE_KEY_PATH: 'app.pem' };
  assert.equal(load('app', both).projects[0]!.githubAuth, 'app');
  assert.equal(load('token', both).projects[0]!.githubAuth, 'token');
  assert.equal(load(undefined, {}).projects[0]!.githubAuth, undefined);
  assert.throws(() => load('app', { GITHUB_TOKEN: 'ghp' }), /p\.json: project "desk" githubAuth "app" needs the GitHub App's settings, and GITHUB_APP_ID/);
  assert.throws(() => load('token', { GITHUB_APP_ID: '7' }), /project "desk" githubAuth "token" needs GITHUB_TOKEN/);
  assert.throws(() => load('pat', both), /project "desk" githubAuth must be "app" or "token"/);
});

test('githubReadOrg: one organisation\'s login is kept as written; a list, a path or a blank fails the load', () => {
  const load = (githubReadOrg: unknown) => parseRegistry(JSON.stringify({ projects: [{ slug: 'desk', repos: ['Harbor/desk'], githubReadOrg }] }), 'p.json', {});
  assert.equal(load('Harbor-Labs').projects[0]!.githubReadOrg, 'Harbor-Labs');
  assert.equal(load(undefined).projects[0]!.githubReadOrg, undefined);
  for (const bad of ['', 'Harbor/desk', 'harbor labs', '-harbor', 'harbor-', ['Harbor'], true]) assert.throws(() => load(bad), /githubReadOrg must be one GitHub organisation's login/, JSON.stringify(bad));
});

test('gitFlow: "pr" | "direct" accepted, absent stays undefined (→ pr); anything else fails the boot', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(
      cfg,
      JSON.stringify({
        projects: [
          { slug: 'ledger', repos: ['Org/ledger'], gitFlow: 'direct' },
          { slug: 'code', repos: ['Org/code'], gitFlow: 'pr' },
          { slug: 'legacy', repos: ['Org/legacy'] },
        ],
      }),
    );
    const reg = loadProjects(cfg);
    assert.deepEqual(reg.projects.map((p) => p.gitFlow), ['direct', 'pr', undefined]);
    // The mode is explicit only: a typo must not silently fall back to the PR flow.
    writeFileSync(cfg, JSON.stringify({ projects: [{ slug: 'ledger', repos: ['Org/ledger'], gitFlow: 'trunk' }] }));
    assert.throws(() => loadProjects(cfg), /project "ledger" gitFlow must be one of "pr", "direct", got "trunk"/);
    writeFileSync(cfg, JSON.stringify({ projects: [{ slug: 'ledger', repos: ['Org/ledger'], gitFlow: true }] }));
    assert.throws(() => loadProjects(cfg), /gitFlow must be one of/);
  });
});

test('the shipped projects.config.example.json loads', () => {
  const reg = loadProjects(new URL('../projects.config.example.json', import.meta.url).pathname);
  assert.deepEqual(reg.projects.map((p) => p.slug), ['acme-shop', 'acme-cms', 'acme-monitoring', 'ops-plain']);
});

test('messaging: a valid block loads; an invalid one fails the boot naming the project', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ projects: [{ ...BASE.projects[0], messaging: { send: true, accept: ['home/owen-ops', '*'] } }, BASE.projects[1]] }));
    const reg = loadProjects(cfg);
    assert.deepEqual(reg.projects[0]!.messaging, { send: true, accept: ['home/owen-ops', '*'] });
    assert.equal(reg.projects[1]!.messaging, undefined, 'a project without the block keeps none');
    writeFileSync(cfg, JSON.stringify({ projects: [{ ...BASE.projects[0], messaging: { accept: ['bluefin/*'] } }] }));
    assert.throws(() => loadProjects(cfg), /project "alpha" messaging\.accept: "bluefin\/\*" is not/);
  });
});

test('messaging — shared project: the block is refused at load with an error naming the project, and the project behaves as before', () => {
  withConfigDir((_dir, cfg) => {
    const shared = {
      projects: [{ ...BASE.projects[0], messaging: { accept: ['*'] } }, { ...BASE.projects[1], messaging: { send: true } }],
      workspaces: { T0HOME0001: ['alpha', 'beta'], T0CLIENT01: ['alpha'] },
    };
    writeFileSync(cfg, JSON.stringify(shared));
    const reg = loadProjects(cfg);
    assert.equal(reg.projects[0]!.messaging, undefined, 'alpha is shared by two tenants: no messaging');
    assert.equal(reg.projects[0]!.systemPrompt, 'json prompt', 'and otherwise loads as before');
    assert.deepEqual(reg.projects[1]!.messaging, { send: true }, 'beta has one tenant: kept');
  });
});

test('messaging — the installation\'s own surfaces are one party: a project its Slack, web and WhatsApp list keeps messaging; a client workspace still makes it shared', () => {
  withConfigDir((_dir, cfg) => {
    const own = ['T0HOME0001', 'local', '15550100100'];
    setOwnTenants(() => own);
    try {
      writeFileSync(cfg, JSON.stringify({
        projects: [{ ...BASE.projects[0], messaging: { send: true } }, { ...BASE.projects[1], messaging: { accept: ['*'] } }],
        workspaces: { T0HOME0001: ['alpha', 'beta'], local: ['alpha'], '15550100100': ['alpha'], T0CLIENT01: ['beta'] },
      }));
      const reg = loadProjects(cfg);
      assert.deepEqual(reg.projects[0]!.messaging, { send: true }, 'alpha: Slack, web and WhatsApp of this installation are one party');
      assert.equal(reg.projects[1]!.messaging, undefined, 'beta: the installation and a client workspace are two');
      assert.deepEqual(sharingParties(reg, 'alpha'), ['own']);
      // The chat's first load at start, before the surfaces know their homes: no check at all.
      setOwnTenants(() => []);
      assert.deepEqual(loadProjects(cfg, process.env, { sharedCheck: false }).projects[1]!.messaging, { accept: ['*'] });
    } finally {
      setOwnTenants(() => []);
    }
  });
});

test('dispatch is retired: a leftover `dispatch` block warns once, naming the project, and is ignored — the project loads as before', (t) => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ projects: [{ ...BASE.projects[0], dispatch: { auto: ['beta'], maxPerDay: 3 } }, BASE.projects[1]] }));
    const warn = t.mock.method(log, 'warn', () => {});
    const reg = loadProjects(cfg);
    assert.equal(warn.mock.callCount(), 1);
    assert.match(String(warn.mock.calls[0]!.arguments[0]), /project "alpha" dispatch is retired — agent messaging replaces it; the block is ignored/);
    assert.equal('dispatch' in reg.projects[0]!, false, 'the block is dropped');
    assert.equal(reg.projects[0]!.systemPrompt, 'json prompt');
  });
});

// ── the sandbox driver after the Daytona driver's removal (OpenSpec retire-daytona-driver D3) ────────────

test('driver — absent, null or "ssh-docker" loads as before, without a warning', (t) => {
  withConfigDir((_dir, cfg) => {
    const warn = t.mock.method(log, 'warn', () => {});
    writeFileSync(cfg, JSON.stringify({ projects: [BASE.projects[0], { ...BASE.projects[1], driver: 'ssh-docker' }, { slug: 'gamma', repos: ['Org/gamma'], driver: null }] }));
    assert.deepEqual(loadProjects(cfg).projects.map((p) => p.driver), [undefined, 'ssh-docker', null]);
    assert.equal(warn.mock.callCount(), 0);
  });
});

test('driver — "daytona", a typo or any other value fails the load naming the project, like any invalid project setting (boot, /aven reload)', () => {
  withConfigDir((_dir, cfg) => {
    for (const driver of ['daytona', 'ssh-dokcer', '', 42]) {
      writeFileSync(cfg, JSON.stringify({ projects: [BASE.projects[0], { slug: 'acme-shop', repos: ['Org/shop'], driver }] }));
      assert.throws(
        () => loadProjects(cfg),
        { message: `${cfg}: project "acme-shop" driver ${JSON.stringify(driver)}: the Daytona driver was removed after v0.42.0; the drivers are ssh-docker and host` },
        JSON.stringify(driver),
      );
    }
  });
});

// ── the agent (OpenSpec codex-agent) ────────────────────────────────────────────────────────────────────────

test('agent — absent, "claude" or "codex" loads; any other value fails naming the project; Codex on a host project is refused', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ projects: [BASE.projects[0], { ...BASE.projects[1], agent: 'codex' }, { slug: 'gamma', repos: ['Org/gamma'], agent: 'claude' }] }));
    assert.deepEqual(loadProjects(cfg).projects.map((p) => p.agent), [undefined, 'codex', 'claude']);
    for (const agent of ['gpt', 'Codex', '', 7]) {
      writeFileSync(cfg, JSON.stringify({ projects: [BASE.projects[0], { slug: 'orchard', repos: ['Org/orchard'], agent }] }));
      assert.throws(() => loadProjects(cfg), { message: `${cfg}: project "orchard" agent ${JSON.stringify(agent)}: the agents are claude and codex` });
    }
    writeFileSync(cfg, JSON.stringify({ projects: [BASE.projects[0], { slug: 'desk', driver: 'host', agent: 'codex' }] }));
    assert.throws(() => loadProjects(cfg), /project "desk" runs on the host driver and may not have "agent"/);
  });
});

// ── the host driver (OpenSpec host-driver) ──────────────────────────────────────────────────────────────────────

test('host — a project with "driver": "host" loads without repos, its hostDir kept; the field reads as []', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ projects: [BASE.projects[0], { slug: 'desk', driver: 'host', hostDir: '~/code', sources: undefined }, { slug: 'desk2', driver: 'host', repos: [] }] }));
    const ps = loadProjects(cfg).projects;
    assert.deepEqual(ps.slice(1).map((p) => [p.slug, p.repos, p.hostDir]), [['desk', [], '~/code'], ['desk2', [], undefined]]);
  });
});

test('host — what reaches the project from outside the node, or what the driver never does, fails the load naming each field', () => {
  withConfigDir((_dir, cfg) => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ repos: ['Org/x'] }, /"repos"/],
      [{ organisation: 'bluefin' }, /"organisation"/],
      [{ messaging: { accept: ['*'] } }, /"messaging\.accept"/],
      [{ youtrackProjects: ['DESK'] }, /"youtrackProjects"/],
      [{ mcp: [{ name: 'm', url: 'https://m.example/mcp' }] }, /"mcp"/],
      [{ sandbox: { dind: false } }, /"sandbox"/],
      [{ cliVersion: '2.1.332' }, /"cliVersion"/],
      [{ gitFlow: 'direct' }, /"gitFlow"/],
      [{ hostDir: '../etc' }, /"hostDir"/],
      [{ hostDir: '~/my code' }, /"hostDir"/],
      [{ hooks: [{ name: 'notes', prompt: 'p' }] }, /"hooks"/],
    ];
    for (const [extra, re] of cases) {
      writeFileSync(cfg, JSON.stringify({ projects: [{ slug: 'desk', driver: 'host', ...extra }] }));
      assert.throws(() => loadProjects(cfg), (e: Error) => e.message.includes('project "desk" runs on the host driver and may not have') && re.test(e.message), JSON.stringify(extra));
    }
    // A sandbox project with a hostDir: the field would change nothing.
    writeFileSync(cfg, JSON.stringify({ projects: [{ slug: 'shop', repos: ['Org/shop'], hostDir: '~' }] }));
    assert.throws(() => loadProjects(cfg), /project "shop" may not have "hostDir"/);
    // A sandbox project still needs a repo.
    writeFileSync(cfg, JSON.stringify({ projects: [{ slug: 'shop', repos: [] }] }));
    assert.throws(() => loadProjects(cfg), /at least one repo/);
  });
});

// ── hooks (OpenSpec hooks) ─────────────────────────────────────────────────────────────────────────────────────

test('hooks — a project lists its hooks; the entries are kept as written', () => {
  withConfigDir((_dir, cfg) => {
    const hooks = [{ name: 'deploy-summary', title: 'Deploy summary', prompt: 'Summarise the deploy.', channel: 'C0SHOPCI' }, { name: 'nightly', prompt: 'p' }];
    writeFileSync(cfg, JSON.stringify({ projects: [{ slug: 'shop', repos: ['Org/shop'], hooks }] }));
    assert.deepEqual(loadProjects(cfg).projects[0]!.hooks, hooks);
  });
});

test('hooks — a secret or any other unknown field, a bad name, a name twice, or two hooks on one secret fail the load', () => {
  withConfigDir((_dir, cfg) => {
    const cases: [unknown, RegExp][] = [
      [[{ name: 'deploy-summary', prompt: 'p', secret: 'x'.repeat(40) }], /project "shop" hook "deploy-summary": unknown field "secret"/],
      [[{ name: 'deploy-summary', prompt: 'p', skill: 'deploy-summary' }], /project "shop" hook "deploy-summary": unknown field "skill"/],
      [[{ name: 'Deploy Summary', prompt: 'p' }], /project "shop" a hook's "name" must be 1 to 40/],
      [[{ name: 'a', prompt: 'p' }, { name: 'a', prompt: 'q' }], /project "shop" hook "a" is listed twice/],
      [{ name: 'a', prompt: 'p' }, /project "shop" "hooks" must be a list/],
    ];
    for (const [hooks, re] of cases) {
      writeFileSync(cfg, JSON.stringify({ projects: [{ slug: 'shop', repos: ['Org/shop'], hooks }] }));
      assert.throws(() => loadProjects(cfg), re, JSON.stringify(hooks));
    }
    writeFileSync(
      cfg,
      JSON.stringify({ projects: [{ slug: 'shop', repos: ['Org/shop'], hooks: [{ name: 'deploy-summary', prompt: 'p' }] }, { slug: 'shop-deploy', repos: ['Org/shop-deploy'], hooks: [{ name: 'summary', prompt: 'p' }] }] }),
    );
    assert.throws(() => loadProjects(cfg), /hooks "shop\/deploy-summary" and "shop-deploy\/summary" would read one secret, HOOK_SHOP_DEPLOY_SUMMARY_SECRET/);
  });
});

// ── gateway entries (OpenSpec gateway-installation-client) ─────────────────────────────────

const legacyGateway = (slug: string) => ({ slug, repos: [`Org/${slug}`], mcp: [{ name: 'gw', url: `https://gw.example/gw/${slug}/mcp`, auth: 'gateway-m2m' }] });

const inst = { GATEWAY_OAUTH_ID: 'cid-inst', GATEWAY_OAUTH_SECRET: 'sec-inst' };
const oauthGateway = (slug: string, audienceSlug = slug) => ({
  slug,
  repos: [`Org/${slug}`],
  mcp: [{ name: 'gw', url: `https://gw.example/gw/${slug}/mcp`, auth: 'gateway-m2m', oauth: { tokenUrl: 'https://tenant.example/oauth/token', audience: `https://gw.example/gw/${audienceSlug}/mcp` } }],
});

test('gateway: two projects on the installation client asking for one token fail the load, naming both and no secret', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ projects: [oauthGateway('caldora'), oauthGateway('verdant', 'caldora')] }));
    assert.throws(
      () => loadProjects(cfg, inst),
      (e: Error) =>
        e.message.includes(cfg) &&
        /projects "caldora" and "verdant" take the installation gateway client \(GATEWAY_OAUTH_ID\) and ask for the same token \(https:\/\/tenant\.example, audience https:\/\/gw\.example\/gw\/caldora\/mcp\)/.test(e.message) &&
        !/cid-inst|sec-inst/.test(e.message),
    );
    // the same config without the installation pair loads (each project would need its own pair)
    assert.equal(loadProjects(cfg, {}).projects.length, 2);
  });
});

test('gateway: one audience per route on the installation client loads, with no deprecation warning', (t) => {
  withConfigDir((_dir, cfg) => {
    const warn = t.mock.method(log, 'warn', () => {});
    writeFileSync(cfg, JSON.stringify({ projects: [oauthGateway('caldora'), oauthGateway('verdant')] }));
    assert.deepEqual(loadProjects(cfg, inst).projects.map((p) => p.slug), ['caldora', 'verdant']);
    assert.equal(warn.mock.callCount(), 0);
  });
});

test('gateway: an entry without oauth fails the load, naming every such project and the replacement', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ projects: [legacyGateway('caldora'), oauthGateway('alder'), legacyGateway('verdant')] }));
    assert.throws(
      () => loadProjects(cfg, inst),
      (e: Error) =>
        e.message.includes(cfg) &&
        /projects "caldora" and "verdant" have a gateway-m2m entry without "oauth" — the Auth0-specific token request it selected is removed; give each entry an "oauth" object with "tokenUrl" .* and "audience" \(its route URL\) or "scope" \(Cognito\)/.test(e.message),
    );
  });
});

test('noProjectsReason: names why a workspace sees no project, with its id', () => {
  const p = (slug: string) => ({ slug, repos: [`acme/${slug}`] }) as ProjectConfig;
  assert.match(noProjectsReason({ projects: [] }, 'T1', 'T1'), /registry lists none/);
  const noBlock = noProjectsReason({ projects: [p('shop')] }, 'T2', 'T1');
  assert.match(noBlock, /not this installation's home workspace \(T2\)/);
  assert.match(noBlock, /no `workspaces` block/);
  const missing = noProjectsReason({ projects: [p('shop')], workspaces: { T1: ['shop'] } }, 'T2', 'T1');
  assert.match(missing, /\(T2\) is not in the project registry's `workspaces` block/);
  assert.match(noProjectsReason({ projects: [p('shop')], workspaces: { T2: [] } }, 'T2', 'T1'), /\(T2\) lists no projects/);
  for (const s of [noBlock, missing]) assert.match(s, /^This workspace has no projects configured yet: /);
});

test('homeWorkspaceWarning: only when a workspaces block leaves out the home workspace', () => {
  const reg = { projects: [{ slug: 'shop', repos: ['acme/shop'] } as ProjectConfig], workspaces: { T2: ['shop'] } };
  assert.match(homeWorkspaceWarning(reg, 'T1')!, /does not list the home workspace T1/);
  assert.equal(homeWorkspaceWarning({ ...reg, workspaces: { T1: ['shop'] } }, 'T1'), undefined);
  assert.equal(homeWorkspaceWarning({ projects: reg.projects }, 'T1'), undefined, 'no block: the home sees everything');
  assert.equal(homeWorkspaceWarning(reg, undefined), undefined);
});

test('loadProjects keeps every sandbox block as written; a project image reaches docker run; a block-less project runs plain', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aven-sbx-'));
  const path = join(dir, 'projects.config.json');
  const raw = {
    projects: [
      { slug: 'shop', repos: ['acme/shop'] },
      { slug: 'ops', repos: ['acme/ops'], sandbox: { privileged: true, mounts: ['/srv/data:/data'] } },
      { slug: 'sail', repos: ['acme/sail'], sandbox: { dind: true, image: 'registry.example/acme/laravel:1' } },
      { slug: 'empty', repos: ['acme/empty'], sandbox: {} },
    ],
  };
  writeFileSync(path, JSON.stringify(raw));
  const reg = loadProjects(path, {});
  assert.deepEqual(reg.projects.map((p) => p.sandbox), raw.projects.map((p) => (p as { sandbox?: unknown }).sandbox), 'every block exactly as written');
  // The docker run script: a block-less project gets exactly today's, a project image replaces the installation's.
  const script = (sandbox?: ProjectConfig['sandbox']) => {
    const o = resolveSandboxOptions(sandbox);
    return ensureSandboxScript('proj-x', 'x', o.image ?? 'ghcr.io/acme/sandbox:1', o.privileged ? '--runtime sysbox-runc' : '', o.mounts, o.dind);
  };
  assert.equal(script(reg.projects[0].sandbox), ensureSandboxScript('proj-x', 'x', 'ghcr.io/acme/sandbox:1', '', [], false), 'block-less: plain, the installation image');
  assert.equal(script({ dind: true }), ensureSandboxScript('proj-x', 'x', 'ghcr.io/acme/sandbox:1', '--runtime sysbox-runc', [], true), '"dind": true: exactly the docker-in-docker script');
  assert.match(script(reg.projects[2].sandbox), /--runtime sysbox-runc [\s\S]*'registry\.example\/acme\/laravel:1'/);
  assert.doesNotMatch(script(reg.projects[2].sandbox), /ghcr\.io\/acme\/sandbox/);
  writeFileSync(path, JSON.stringify({ projects: [{ slug: 'bad', repos: ['acme/bad'], sandbox: { image: 'x y' } }] }));
  assert.throws(() => loadProjects(path, {}), /project "bad" sandbox: "image" must be an image reference/);
  rmSync(dir, { recursive: true, force: true });
});

test('registryPrivilegeWarnings reads the real variable names', () => {
  const reg = { projects: [{ slug: 'x', repos: ['acme/x'], sandbox: { dind: true } }] as ProjectConfig[] };
  assert.match(registryPrivilegeWarnings(reg, { SANDBOX_HOST: ' local ' }).join('\n'), /SANDBOX_HOST=local/);
  assert.deepEqual(registryPrivilegeWarnings(reg, { SSHDOCKER_HOST: 'local' }), [], 'the retired name is not read');
  assert.deepEqual(registryPrivilegeWarnings(reg, { SANDBOX_HOST: 'local', SANDBOX_LOCAL_PRIVILEGED: '1' }), []);
  assert.deepEqual(registryPrivilegeWarnings(reg, { SANDBOX_HOST: 'aven@sandboxes.example.com' }), []);
});

// --- bitbucket-repos ---------------------------------------------------------------------------------------------
const BB = { projects: [{ slug: 'atlas', repos: ['northwind/web', 'bitbucket.org/northwind/booking-api'] }] };

test('bitbucket-repos: a mixed project loads when BITBUCKET_TOKEN is set', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify(BB));
    const reg = loadProjects(cfg, { BITBUCKET_TOKEN: 'bb' });
    assert.deepEqual(reg.projects[0]!.repos, ['northwind/web', 'bitbucket.org/northwind/booking-api']);
  });
});

test('bitbucket-repos: without BITBUCKET_TOKEN the load fails naming the project and the variable', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify(BB));
    assert.throws(() => loadProjects(cfg, {}), /"atlas".*BITBUCKET_TOKEN/);
  });
});

test('bitbucket-repos: a GitHub-only installation needs no BITBUCKET_TOKEN', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify(BASE));
    assert.doesNotThrow(() => loadProjects(cfg, {}));
  });
});

test('bitbucket-repos: another host fails the load naming the project and the entry', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ projects: [{ slug: 'atlas', repos: ['gitlab.com/northwind/web'] }] }));
    assert.throws(() => loadProjects(cfg, {}), /project "atlas" repo "gitlab\.com\/northwind\/web"/);
  });
});

test('bitbucket-repos: two repos with the same checkout name fail the load, naming both', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ projects: [{ slug: 'atlas', repos: ['northwind/booking-api', 'bitbucket.org/northwind/booking-api'] }] }));
    assert.throws(() => loadProjects(cfg, { BITBUCKET_TOKEN: 'bb' }), /"northwind\/booking-api" and "bitbucket\.org\/northwind\/booking-api"/);
  });
});

test('bitbucket-repos: composerAuth with an unknown ref fails the load naming project and variable, never a value', () => {
  withConfigDir((_dir, cfg) => {
    const p = { slug: 'atlas', repos: ['northwind/web'], composerAuth: { 'repo.registry.example': { username: 'token', password: '${REGISTRY_TOKEN}' } } };
    writeFileSync(cfg, JSON.stringify({ projects: [p] }));
    assert.throws(() => loadProjects(cfg, {}), /"atlas".*REGISTRY_TOKEN/);
    const reg = loadProjects(cfg, { REGISTRY_TOKEN: 'reg-secret' });
    // Resolved only when auth.json is written: the loaded registry keeps the ref.
    assert.equal(reg.projects[0]!.composerAuth!['repo.registry.example']!.password, '${REGISTRY_TOKEN}');
  });
});

// ── the loader split (OpenSpec chat-write-path D5) and the `tools` fields (OpenSpec shared-tools) ──────────────────
import { parseRegistry, unjoined } from './projects.js';
import { readFileSync } from 'node:fs';

// The prod- and home-shaped registries (src/fixtures/projects/<shape>/), and what the loader gave for each BEFORE it
// was split and learnt `tools`: `<shape>.loaded.json`, recorded once with that code and never re-recorded with this
// one. An `undefined` field is kept visible, so a key that appears holding nothing is a difference too.
const SHAPED_ENV: Record<string, Record<string, string>> = {
  'prod-shaped': { BITBUCKET_TOKEN: 'bb-token', GATEWAY_OAUTH_ID: 'cid-server', GATEWAY_OAUTH_SECRET: 'sec-server', REGISTRY_TOKEN: 'reg-token' },
  'home-shaped': {},
};
const fixture = (rel: string) => new URL(`./fixtures/projects/${rel}`, import.meta.url).pathname;
const asRecorded = (logs: string[][], registry: unknown) => JSON.stringify({ logs, registry }, (_k, v) => (v === undefined ? '<undefined>' : v), 2) + '\n';

test('the prod- and home-shaped registries, which have no `tools` field, load byte for byte as before the split, with RULES=1 and without', (t) => {
  const logs: string[][] = [];
  let cfg = '';
  t.mock.method(log, 'warn', (m: string) => logs.push(['warn', m.split(cfg).join('<config>')]));
  t.mock.method(log, 'error', (m: string) => logs.push(['error', m.split(cfg).join('<config>')]));
  for (const [shape, env] of Object.entries(SHAPED_ENV)) {
    cfg = fixture(`${shape}/registry.json`); // not `projects.config.json`: git ignores that name everywhere
    const recorded = readFileSync(fixture(`${shape}.loaded.json`), 'utf8');
    for (const rules of [{}, { RULES: '1' }]) {
      logs.length = 0;
      const reg = loadProjects(cfg, { ...env, ...rules });
      assert.equal(asRecorded(logs, reg), recorded, `${shape} ${JSON.stringify(rules)}`);
      assert.equal('tools' in reg || reg.projects.some((p) => 'tools' in p), false);
    }
  }
});

test('parseRegistry: a candidate failing a check is refused with the loader\'s message, word for word', () => {
  withConfigDir((_dir, cfg) => {
    const env = { RULES: '1' };
    const candidates: [object, RegExp][] = [
      // config-writes' *A name the loader refuses*: a new tool's name holding a `/`
      [{ tools: [{ name: 'server/notes', url: 'https://notes.example/mcp' }], projects: [{ ...BASE.projects[0], tools: ['notes'] }] }, /: tools\[0\]: "name" must be letters, digits, - and _, got "server\/notes"$/],
      [{ projects: [BASE.projects[0], { slug: 'shop', repos: ['Bluefin/shop'], driver: 'daytona' }] }, /: project "shop" driver "daytona"/],
      [{ projects: [{ slug: 'shop', repos: ['bitbucket.org/bluefin/shop-api'] }] }, /: projects "shop" list Bitbucket repos, and BITBUCKET_TOKEN is not set/],
    ];
    for (const [candidate, re] of candidates) {
      const text = JSON.stringify(candidate, null, 2);
      writeFileSync(cfg, text);
      let loaderMessage = '';
      assert.throws(() => loadProjects(cfg, env), (e: Error) => ((loaderMessage = e.message), e.message.startsWith(`${cfg}: `) && re.test(e.message)));
      assert.throws(() => parseRegistry(text, cfg, env), { message: loaderMessage });
    }
  });
});

test('parseRegistry reads no file and no process.env: no file at the path, no prompt from projects.d/, only the env it is given', () => {
  withConfigDir((dir, cfg) => {
    mkdirSync(join(dir, 'projects.d'));
    writeFileSync(join(dir, 'projects.d', 'alpha.md'), 'file prompt');
    const reg = parseRegistry(JSON.stringify(BASE), cfg, {}); // nothing is written at cfg
    assert.deepEqual(reg, BASE, 'the JSON prompt: projects.d/ is the loader\'s');
    const saved = { RULES: process.env.RULES, BITBUCKET_TOKEN: process.env.BITBUCKET_TOKEN };
    process.env.RULES = '1';
    process.env.BITBUCKET_TOKEN = 'bb-token';
    try {
      assert.throws(() => parseRegistry(JSON.stringify({ projects: [{ ...BASE.projects[0], tools: [] }] }), cfg, {}), /RULES=1/);
      assert.throws(() => parseRegistry(JSON.stringify(BB), cfg, {}), /BITBUCKET_TOKEN is not set/);
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
});

// `server`'s tools: the spec's *A tool on the server*, and a gateway route.
const TOOLS = [
  { name: 'monitoring', url: 'https://grafana.example/mcp', headers: { Authorization: 'Bearer ${MONITORING_TOKEN}' } },
  { name: 'orders', url: 'https://gw.example/gw/orders/mcp', oauth: { tokenUrl: 'https://id.example/oauth2/token', scope: 'gw/orders' }, risky: true },
];

test('Scenario: Without the rules — RULES unset and a `tools` field: the load fails, naming the field and RULES=1', () => {
  withConfigDir((_dir, cfg) => {
    const cases: [object, RegExp][] = [
      [{ tools: TOOLS, projects: BASE.projects }, /the registry's "tools" list loads only with RULES=1/],
      [{ tools: [], projects: BASE.projects }, /the registry's "tools" list loads only with RULES=1/],
      [{ projects: [BASE.projects[0], { ...BASE.projects[1], tools: ['server/monitoring'] }] }, /project "beta" "tools" loads only with RULES=1/],
    ];
    for (const [reg, re] of cases) {
      writeFileSync(cfg, JSON.stringify(reg));
      for (const env of [{}, { RULES: '0' }, { RULES: 'yes' }]) {
        assert.throws(() => loadProjects(cfg, env), (e: Error) => re.test(e.message) && e.message.startsWith(`${cfg}: `), `${JSON.stringify(reg)} ${JSON.stringify(env)}`);
      }
    }
  });
});

test('with RULES=1 both fields load through nodetools: the node\'s tools, each project\'s plugged tools; a project without the field keeps none', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ tools: TOOLS, projects: [{ ...BASE.projects[0], tools: ['monitoring', 'orders'] }, BASE.projects[1]] }));
    const reg = loadProjects(cfg, { RULES: '1' });
    // Scenario: A tool on the server — `monitoring` is one of the node's tools, not risky, and belongs to no project.
    assert.deepEqual(reg.tools, [{ ...TOOLS[0], risky: false }, TOOLS[1]]);
    assert.deepEqual(reg.projects[0]!.tools, ['monitoring', 'orders'], 'checked, and kept as written');
    assert.equal('tools' in reg.projects[1]!, false);
    assert.equal(reg.projects[0]!.systemPrompt, 'json prompt', 'and the rest loads as before');
    // A list of tools that no project plugs in, or a project's empty field: loaded as written.
    writeFileSync(cfg, JSON.stringify({ tools: TOOLS, projects: [{ ...BASE.projects[0], tools: [] }] }));
    assert.deepEqual(loadProjects(cfg, { RULES: ' 1 ' }).projects[0]!.tools, []);
  });
});

test('boot and /aven reload read RULES from the process environment: loadProjects without an env', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ tools: TOOLS, projects: BASE.projects }));
    const saved = process.env.RULES;
    try {
      delete process.env.RULES;
      assert.throws(() => loadProjects(cfg), /RULES=1/);
      process.env.RULES = '1';
      assert.deepEqual(loadProjects(cfg).tools?.map((t) => t.name), ['monitoring', 'orders']);
    } finally {
      if (saved === undefined) delete process.env.RULES; else process.env.RULES = saved;
    }
  });
});

test('A project plugs tools in by name: the load refuses each case of the spec, naming the file, the project and the entry', () => {
  withConfigDir((_dir, cfg) => {
    const calendar = { name: 'calendar', command: 'calendar-mcp' };
    const cases: [object, RegExp][] = [
      // A node defines its tools once: *A command*, *One name twice*
      [{ tools: [{ name: 'notes', command: 'notes-mcp' }], projects: BASE.projects }, /tool "notes" has a "command": a command runs only in a sandbox, as a project's "mcp" entry/],
      [{ tools: [...TOOLS, { name: 'orders', url: 'https://gw.example/b/mcp' }], projects: BASE.projects }, /tool "orders" is defined twice/],
      // an own name the node does not define
      [{ tools: TOOLS, projects: [{ ...BASE.projects[0], tools: ['notes'] }] }, /project "alpha" tools: "notes" is not one of this node's tools/],
      // two tools of one name — *One name from two nodes* is refused before, as another node's tool (below)
      [{ tools: TOOLS, projects: [{ ...BASE.projects[0], tools: ['orders', 'orders'] }] }, /project "alpha" tools: "orders" is plugged in twice/],
      // a name of the project's `mcp` entries, `host` or `sources`
      [{ tools: [...TOOLS, { name: 'calendar', url: 'https://calendar.example/mcp' }], projects: [{ ...BASE.projects[0], mcp: [calendar], tools: ['calendar'] }] }, /project "alpha" tools: "calendar" would be served as "calendar", the name of one of its "mcp" entries/],
      [{ tools: [{ name: 'host', url: 'https://host.example/mcp' }], projects: [{ ...BASE.projects[0], tools: ['host'] }] }, /"host" would be served as "host", a server the bot serves itself/],
      [{ tools: [{ name: 'sources', url: 'https://sources.example/mcp' }], projects: [{ ...BASE.projects[0], tools: ['sources'] }] }, /"sources" would be served as "sources", a server the bot serves itself/],
      // *A local project*: a project of no organisation reaches this node's tools alone
      [{ projects: [{ ...BASE.projects[0], tools: ['server/monitoring'] }] }, /project "alpha" tools: "server\/monitoring" is another node's tool, and only a project of an organisation reaches another node's tool/],
      [{ projects: [{ ...BASE.projects[0], tools: ['server/monitoring', 'vm/monitoring'] }] }, /only a project of an organisation reaches another node's tool/],
    ];
    for (const [reg, re] of cases) {
      writeFileSync(cfg, JSON.stringify(reg));
      assert.throws(() => loadProjects(cfg, { RULES: '1' }), (e: Error) => re.test(e.message) && e.message.startsWith(`${cfg}: `), JSON.stringify(reg));
    }
  });
});

// organisation-membership 6.4 and shared-tools 3.3's first clause: the `organisation` field.
test('a project names at most one organisation: a name loads and lets it plug another node\'s tool, a list or a malformed name fails the load naming the project and the field', () => {
  withConfigDir((_dir, cfg) => {
    // *A project of the organisation*, and a project of Bluefin that plugs `server/monitoring`
    writeFileSync(cfg, JSON.stringify({ projects: [{ ...BASE.projects[0], organisation: 'bluefin', tools: ['server/monitoring'] }, BASE.projects[1]] }));
    const reg = loadProjects(cfg, { RULES: '1' });
    assert.equal(reg.projects[0]!.organisation, 'bluefin');
    assert.deepEqual(reg.projects[0]!.tools, ['server/monitoring']);
    assert.equal('organisation' in reg.projects[1]!, false); // a project without the field stays local
    // the field alone needs no flag: it gives nobody anything by itself
    writeFileSync(cfg, JSON.stringify({ projects: [{ ...BASE.projects[0], organisation: 'bluefin' }] }));
    assert.equal(loadProjects(cfg, {}).projects[0]!.organisation, 'bluefin');
    // *A list is refused*, and what is no organisation's name
    for (const bad of [['bluefin', 'harbor'], ['bluefin'], '', 'Bluefin', 'blue fin', 7, null]) {
      writeFileSync(cfg, JSON.stringify({ projects: [{ ...BASE.projects[0], organisation: bad }] }));
      assert.throws(() => loadProjects(cfg, {}), (e: Error) => e.message.startsWith(`${cfg}: project "alpha" "organisation" must be one organisation's name: `), JSON.stringify(bad));
    }
  });
});

// shared-tools 7.1: a project's memory is a tool of its node, plugged by name as any other.
test('a project that plugs its neighbour\'s memory loads, kept as written; the memory of another organisation\'s project fails the load', () => {
  withConfigDir((_dir, cfg) => {
    // *The neighbour's memory*: `beta`, of no organisation, plugs the memory of Bluefin's `alpha`; no `tools` list is needed
    writeFileSync(cfg, JSON.stringify({ projects: [{ ...BASE.projects[0], organisation: 'bluefin' }, { ...BASE.projects[1], tools: ['memory-alpha'] }] }));
    const reg = loadProjects(cfg, { RULES: '1' });
    assert.deepEqual(reg.projects[1]!.tools, ['memory-alpha']);
    assert.equal(reg.tools, undefined);
    // its own organisation's, and its own
    writeFileSync(cfg, JSON.stringify({ projects: [{ ...BASE.projects[0], organisation: 'bluefin', tools: ['memory-beta', 'memory-alpha'] }, { ...BASE.projects[1], organisation: 'bluefin' }] }));
    assert.deepEqual(loadProjects(cfg, { RULES: '1' }).projects[0]!.tools, ['memory-beta', 'memory-alpha']);
    // *Harbor's memory beside a Bluefin project*: the load's part
    writeFileSync(cfg, JSON.stringify({ projects: [{ ...BASE.projects[0], organisation: 'bluefin', tools: ['memory-beta'] }, { ...BASE.projects[1], organisation: 'harbor' }] }));
    assert.throws(() => loadProjects(cfg, { RULES: '1' }), (e: Error) => e.message.startsWith(`${cfg}: project "alpha" tools: "memory-beta" is the memory of a project of the organisation "harbor"`), 'another organisation');
    // a memory of no project of this node is no tool of it
    writeFileSync(cfg, JSON.stringify({ projects: [{ ...BASE.projects[0], tools: ['memory-gamma'] }, BASE.projects[1]] }));
    assert.throws(() => loadProjects(cfg, { RULES: '1' }), (e: Error) => e.message.startsWith(`${cfg}: project "alpha" tools: "memory-gamma"`), 'no such project');
    // and, as every `tools` field, it loads only with the rules on
    writeFileSync(cfg, JSON.stringify({ projects: [BASE.projects[0], { ...BASE.projects[1], tools: ['memory-alpha'] }] }));
    assert.throws(() => loadProjects(cfg, {}), /project "beta" "tools" loads only with RULES=1/);
  });
});

test('Not joined yet: a project of an organisation the node has not joined loads and is named once for the boot log', () => {
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify({ projects: [{ ...BASE.projects[0], organisation: 'bluefin' }, { ...BASE.projects[1], organisation: 'harbor' }] }));
    const reg = loadProjects(cfg, {});
    const lines = unjoined(reg, ['harbor']);
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /project "alpha" is of the organisation "bluefin", which this node has not joined \(`aven org join`, or "Add organisation" in its web chat\)/);
    assert.deepEqual(unjoined(reg, ['bluefin', 'harbor']), []);
    writeFileSync(cfg, JSON.stringify(BASE));
    assert.deepEqual(unjoined(loadProjects(cfg, {}), []), []); // no project names one: nothing to say
  });
});

test('a tool asking the token a project\'s gateway entry gets from the installation client fails the load, naming the tool, the project and the entry; another request loads', () => {
  withConfigDir((_dir, cfg) => {
    const pair = { RULES: '1', GATEWAY_OAUTH_ID: 'cid-server', GATEWAY_OAUTH_SECRET: 'sec-server' };
    const shop = (scope: string) => ({ slug: 'shop', repos: ['Bluefin/shop'], mcp: [{ name: 'gw', url: 'https://gw.example/gw/shop/mcp', auth: 'gateway-m2m', oauth: { tokenUrl: TOOLS[1]!.oauth!.tokenUrl, scope } }] });
    writeFileSync(cfg, JSON.stringify({ tools: TOOLS, projects: [shop('gw/orders')] }));
    assert.throws(
      () => loadProjects(cfg, pair),
      (e: Error) => e.message.startsWith(`${cfg}: tool "orders" asks the token that project "shop" mcp "gw" gets from the installation gateway client (GATEWAY_OAUTH_ID)`) && !/cid-server|sec-server/.test(e.message),
    );
    assert.equal(loadProjects(cfg, { RULES: '1' }).tools?.length, 2, 'without the installation pair the tool mints nothing');
    writeFileSync(cfg, JSON.stringify({ tools: TOOLS, projects: [shop('gw/shop')] }));
    assert.equal(loadProjects(cfg, pair).tools?.length, 2, 'another request, another token');
  });
});

test('docs: the *Node tools* example of runtime-config.md and the memory example of memory.md load with RULES=1, and the first not without', () => {
  // The first ```json block under the page's heading (a list item's block may be indented).
  const example = (page: string, heading: string): unknown => {
    const md = readFileSync(new URL(`../docs/${page}`, import.meta.url), 'utf8');
    const at = md.indexOf(`\n${heading}\n`);
    assert.ok(at >= 0, `docs/${page} has the heading ${heading}`);
    const block = /^[ \t]*```json\n([\s\S]*?)^[ \t]*```/m.exec(md.slice(at));
    assert.ok(block, `docs/${page}: a json block under ${heading}`);
    return JSON.parse(block[1]!);
  };
  withConfigDir((_dir, cfg) => {
    writeFileSync(cfg, JSON.stringify(example('runtime-config.md', '## Node tools (`tools`)')));
    const reg = loadProjects(cfg, { RULES: '1' });
    assert.deepEqual(reg.tools?.map((t) => [t.name, t.risky]), [['monitoring', false], ['orders', true]]);
    assert.deepEqual(reg.projects.find((p) => p.slug === 'shop')?.tools, ['monitoring', 'orders']);
    // the sentence the page quotes, after the file's path
    assert.throws(() => loadProjects(cfg, {}), (e: Error) => e.message === `${cfg}: the registry's "tools" list loads only with RULES=1 — whether a session may call a tool is decided by the rules, and they are off`);
    writeFileSync(cfg, JSON.stringify(example('memory.md', "## Reading another project's memory")));
    assert.deepEqual(loadProjects(cfg, { RULES: '1' }).projects.find((p) => p.slug === 'ops')?.tools, ['memory-caldora']);
  });
});

test('whatsapp: numbers and group ids load; a malformed entry or a chat bound twice fails the load (whatsapp-chat-driver)', () => {
  withConfigDir((_dir, cfg) => {
    const reg = (a: unknown, b: unknown) => ({ projects: [{ slug: 'alpha', repos: ['Org/alpha'], whatsapp: a }, { slug: 'beta', repos: ['Org/beta'], whatsapp: b }] });
    writeFileSync(cfg, JSON.stringify(reg(['15550001111'], ['120363000000000001@g.us'])));
    assert.deepEqual(loadProjects(cfg).projects.map((p) => p.whatsapp), [['15550001111'], ['120363000000000001@g.us']]);
    writeFileSync(cfg, JSON.stringify(reg(['+1 555 000 1111'], [])));
    assert.throws(() => loadProjects(cfg), /project "alpha" whatsapp: "\+1 555 000 1111" is neither a number/);
    writeFileSync(cfg, JSON.stringify(reg('15550001111', [])));
    assert.throws(() => loadProjects(cfg), /project "alpha" whatsapp: it must be a list/);
    writeFileSync(cfg, JSON.stringify(reg(['15550001111'], ['15550001111'])));
    assert.throws(() => loadProjects(cfg), /WhatsApp chat 15550001111 is bound to both "alpha" and "beta"/);
  });
});
