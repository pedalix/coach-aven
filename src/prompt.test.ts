import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { buildHostSystemPrompt, buildSystemPrompt, type SystemPromptInputs } from './prompt.js';
import type { ResolvedSandboxOptions } from './sandboxopts.js';

// Golden snapshot of the layer-1 system prompt that PRODUCTION sends to every session:
// src/fixtures/prompt/*.txt were captured byte-exact from buildSystemPrompt on main@3f293c7,
// BEFORE the builder moved out of tasks.ts (see the commit that added them — it ran this very
// test against the old function), and re-captured from the new output after the two deliberate
// changes since: the ScheduleWakeup background-update sentence (#136) and the sources paragraph
// (transcript tool, subagent pattern, replica-unavailable contract — feature/meeting-tools).
// The three shapes are what prod projects look like: dind
// default, gitFlow default, one or several repos, with and without the `sources` MCP paragraph
// (a project's `mcp` list itself never reaches the prompt — it goes to --mcp-config). Any
// change to this text is a change to what every client session reads, so it must be
// deliberate: re-capture the golden on purpose, never "fix the test".
const golden = (name: string) => readFileSync(new URL(`./fixtures/prompt/${name}.txt`, import.meta.url), 'utf8');

// A docker-in-docker project (`"dind": true`) and the plain, docker-less container (the default).
const DIND: ResolvedSandboxOptions = { privileged: true, dind: true, mounts: [] };
const PLAIN: ResolvedSandboxOptions = { privileged: false, dind: false, mounts: [] };

// Single repo, nothing optional: the smallest production shape.
const SINGLE: SystemPromptInputs = {
  slug: 'acme',
  cwd: '/root/work/acme/acme-admin',
  repos: ['AcmeOrg/acme-admin'],
  sandbox: DIND,
};
// Two repos side by side + project prompt (untrimmed on purpose) + Slack thread link + a
// private composer package on record — the typical production shape.
const MULTI: SystemPromptInputs = {
  slug: 'acme-suite',
  cwd: '/root/work/acme-suite',
  repos: ['AcmeOrg/acme-admin', 'AcmeOrg/acme-shop'],
  projectPrompt: '\n  Domain: ski-pass shop.\n  acme-admin deploys before acme-shop.\n',
  slackUrl: 'https://acme.slack.com/archives/C0123ABCD/p1700000000000100',
  packageRepos: ['AcmeOrg/acme-core'],
  sandbox: DIND,
};

test('golden: production prompt, single repo', () => {
  assert.equal(buildSystemPrompt(SINGLE), golden('single-repo'));
});

test('golden: production prompt, multi-repo + project prompt + Slack link + private package', () => {
  assert.equal(buildSystemPrompt(MULTI), golden('multi-repo'));
});

test('golden: production prompt, multi-repo with the sources MCP paragraph', () => {
  assert.equal(buildSystemPrompt({ ...MULTI, sourcesEnabled: true }), golden('multi-repo-sources'));
});

// Outbound files (OUTBOUND_FILES=1): one paragraph after the inbox sentence; absent → today's prompt, byte for byte.
test('the company-brain paragraphs reach every project: the record contract, and "say when a record is unchecked"', () => {
  for (const p of [buildSystemPrompt(SINGLE), buildSystemPrompt(MULTI)]) {
    assert.match(p, /carries a `kind` in its frontmatter — `investigation` for one ticket or incident, `domain` for how a business concept or flow works, `method` for how to count, query or check something, `decision` for why something was built or changed\./);
    assert.doesNotMatch(p, /not under `metadata`/, 'the CLI moves the keys there (design D1): the prompt does not fight it');
    assert.match(p, /An `investigation` also carries `status` \(`open`, `answered`, `fixed` or `closed`\)/);
    assert.match(p, /say so in the first lines of the answer — one sentence naming the method as your own note, checked by nobody/);
  }
});

test('golden: the outbox paragraph with the flag on; without it the production prompt is unchanged', () => {
  assert.equal(buildSystemPrompt({ ...SINGLE, outbox: true }), golden('single-repo-outbox'));
  assert.equal(buildSystemPrompt({ ...SINGLE, outbox: false }), golden('single-repo'));
  const on = buildSystemPrompt({ ...SINGLE, outbox: true });
  assert.match(on, /Files FOR the user — a chart, a screenshot, a PDF, a CSV, a document — go into the outbox directory the message names \("Outbox for this turn: \/root\/outbox\/<turn>\/"\)/);
  assert.match(on, /never paste a file's contents into the answer instead, and never say you cannot send files when a message named an outbox\. A message that names none has nowhere to post a file: answer in text\./);
});

test('gitFlow absent and gitFlow "pr" are the same prompt — "pr" is the default', () => {
  assert.equal(buildSystemPrompt({ ...MULTI, gitFlow: 'pr' }), golden('multi-repo'));
  assert.equal(buildSystemPrompt({ ...SINGLE, gitFlow: 'pr' }), golden('single-repo'));
});

// ── gitFlow "direct" ────────────────────────────────────────────────────────

const direct = buildSystemPrompt({ ...MULTI, gitFlow: 'direct' });
const prLines = golden('multi-repo').split('\n');
const directLines = direct.split('\n');

test('direct: the opening line is neutral — an agent, not a coding assistant', () => {
  assert.equal(directLines[0], 'You are the agent for the project "acme-suite", reachable from a Slack channel.');
  assert.doesNotMatch(direct, /coding assistant/);
});

test('direct: commit on the checkout\'s current branch after a rebase pull — no worktree, no branch, no PR', () => {
  const flow = directLines.find((l) => l.startsWith('To make changes, '))!;
  assert.match(flow, /work in the checkout on its current branch/);
  assert.match(flow, /before editing, run `git pull --rebase --autostash`/);
  assert.match(flow, /commit, and `git push`/);
  // Nothing in the whole prompt points at the PR machinery any more — the one mention of
  // worktrees is the negation itself.
  assert.match(flow, /no worktrees, no feature branches, no pull requests/);
  assert.equal(direct.match(/worktree/gi)?.length, 1);
  assert.doesNotMatch(direct, /git worktree/);
  assert.doesNotMatch(direct, /origin\/main/);
  assert.doesNotMatch(direct, /\bPRs?\b|pull request(?!s:)/); // "no pull requests:" is the one allowed mention
  assert.doesNotMatch(direct, /gh CLI/);
});

test('direct: the git-hygiene sentences survive verbatim in both flows', () => {
  const hygiene = [
    'never set a git identity (no `-c user.name/user.email`, no `--author`, no `git config user.*`) — the sandbox already commits as the bot\'s own GitHub account; ',
    'git auth is already configured via a credential helper (and gh) — use the plain https://github.com/<org>/<repo>.git remote and NEVER embed a token in a remote URL (no x-access-token:<token>@github.com): a baked-in token expires within the hour and breaks later pushes',
  ].join('');
  assert.ok(direct.includes(hygiene), 'direct keeps the hygiene text');
  assert.ok(golden('multi-repo').includes(hygiene), 'pr keeps the hygiene text');
});

test('direct: the Slack thread goes into the commit message instead of a PR description', () => {
  const slack = directLines.find((l) => l.startsWith('This conversation is the Slack thread '))!;
  assert.match(slack, /https:\/\/acme\.slack\.com\/archives\/C0123ABCD\/p1700000000000100/);
  assert.match(slack, /reference that link in the commit message/);
  assert.doesNotMatch(slack, /PR description/);
});

test('direct: everything else is byte-identical to the pr prompt (same lines, four differ)', () => {
  // Line-by-line diff against the production golden: only the identity line, the flow
  // paragraph, the private-packages paragraph (its worktree caveat) and the Slack-link
  // paragraph may change. The AskUserQuestion/attachments tail, the diagnosis and
  // background-update rules, the toolchain, sources and project prompt are untouched.
  assert.equal(directLines.length, prLines.length);
  const changed = prLines.map((l, i) => (l === directLines[i] ? -1 : i)).filter((i) => i >= 0);
  const expected = [
    0,
    prLines.findIndex((l) => l.startsWith('To make changes, ')),
    prLines.findIndex((l) => l.startsWith('Private packages: ')),
    prLines.findIndex((l) => l.startsWith('This conversation is the Slack thread ')),
  ];
  assert.deepEqual(changed, expected);
  // The flow paragraph differs only in its head: the shared tail is the same text.
  const tail = (s: string) => s.slice(s.indexOf('Replies render in Slack'));
  assert.equal(tail(directLines[expected[1]]), tail(prLines[expected[1]]));
});

// ── sandbox.dind ────────────────────────────────────────────────────────────

test('dind false: exactly the toolchain paragraph (and its blank line) disappears, nothing else', () => {
  const g = golden('multi-repo-sources').split('\n');
  const i = g.findIndex((l) => l.startsWith('Toolchain — this sandbox is a Docker-in-Docker image'));
  assert.ok(i > 0 && g[i - 1] === '', 'golden has the paragraph preceded by a blank line');
  const expected = [...g.slice(0, i - 1), ...g.slice(i + 1)].join('\n');
  assert.equal(buildSystemPrompt({ ...MULTI, sourcesEnabled: true, sandbox: PLAIN }), expected);
});

test('matrix: gitFlow × dind — the toolchain follows dind, the worktree flow follows gitFlow', () => {
  for (const gitFlow of ['pr', 'direct'] as const) {
    for (const sandbox of [DIND, PLAIN]) {
      const out = buildSystemPrompt({ ...MULTI, gitFlow, sandbox });
      const label = `${gitFlow}/dind=${sandbox.dind}`;
      assert.equal(out.includes('Toolchain — this sandbox is a Docker-in-Docker image'), sandbox.dind, label);
      assert.equal(out.includes('`php`/`composer`/`artisan` are shims'), sandbox.dind, label);
      assert.equal(out.includes('git worktree add'), gitFlow === 'pr', label);
      assert.equal(out.includes('`git pull --rebase --autostash`'), gitFlow === 'direct', label);
      // Shared across all four: identity rules, AskUserQuestion, the project prompt last.
      assert.ok(out.includes("the bot's own GitHub account"), label);
      assert.ok(out.includes('use the AskUserQuestion tool'), label);
      assert.ok(out.endsWith('--- Project-specific instructions ---\nDomain: ski-pass shop.\n  acme-admin deploys before acme-shop.'), label);
    }
  }
});

test('golden: a project with messaging.send gets the messaging paragraph (agent-messaging D9); every other prompt is unchanged', () => {
  assert.equal(buildSystemPrompt({ ...MULTI, messagingSend: true }), golden('multi-repo-messaging'));
});

test('golden: no GitHub access (GITHUB_AUTH=none) adds one paragraph after the flow; absent, every prompt is unchanged', () => {
  assert.equal(buildSystemPrompt({ ...SINGLE, sandbox: PLAIN, noGitHub: true }), golden('single-repo-no-github'));
  assert.equal(buildSystemPrompt({ ...SINGLE, noGitHub: false }), golden('single-repo'));
});

test('golden: an App-auth installation adds the workflow-grant paragraph after the flow (prompt-grant-hint); absent, every prompt is unchanged', () => {
  assert.equal(buildSystemPrompt({ ...SINGLE, githubApp: true }), golden('single-repo-github-app'));
  assert.equal(buildSystemPrompt({ ...SINGLE, githubApp: false }), golden('single-repo'));
  // The golden is the production single-repo prompt plus exactly one blank line and the paragraph.
  const added = golden('single-repo-github-app').split('\n').filter((l) => !golden('single-repo').split('\n').includes(l));
  assert.equal(added.length, 1);
  assert.match(added[0]!, /^A push that adds or changes a file under `\.github\/workflows\/`.*`\/aven grant workflows`/);
  // agent-github-read-superset: the same paragraph names the actions grant for a refused dispatch / re-run / cancel.
  assert.match(added[0]!, /dispatching, re-running or cancelling a workflow run.*`\/aven grant actions`/);
});

// OpenSpec bitbucket-repos: a project with Bitbucket repos gets one read-only paragraph after the flow; without them the
// prompt is the golden one, byte for byte (every golden above passes no bitbucketRepos).
test('bitbucket-repos: the read-only paragraph names the Bitbucket repos and is the only addition', () => {
  const repos = ['AcmeOrg/acme-admin', 'bitbucket.org/acme/booking-api'];
  const base = buildSystemPrompt({ ...MULTI, repos });
  const withBb = buildSystemPrompt({ ...MULTI, repos, bitbucketRepos: ['bitbucket.org/acme/booking-api'] });
  const added = withBb.split('\n').filter((l) => !base.split('\n').includes(l));
  assert.equal(added.length, 1);
  assert.match(added[0]!, /^The repositories on Bitbucket \(bitbucket\.org\/acme\/booking-api\) are READ-ONLY for you/);
  assert.match(added[0]!, /show the diff in your reply/);
  assert.match(added[0]!, /NEVER put a token in its URL/);
  assert.ok(base.includes('  - booking-api/   (bitbucket.org/acme/booking-api)'), 'the repo list names the checkout and the entry');
  assert.equal(buildSystemPrompt({ ...MULTI, bitbucketRepos: [] }), golden('multi-repo'));
});

// A host project (OpenSpec host-driver): the machine's own shell, no sandbox, no git flow; the turn files under the
// project's own directory there. Pinned like the others: every session of such a project reads it.
test('buildHostSystemPrompt — golden', () => {
  const got = buildHostSystemPrompt({
    slug: 'desk',
    cwd: '/Users/mira/code',
    filesRoot: '/Users/mira/.coach-aven/proj-desk',
    outbox: true,
    slackUrl: 'https://chat.example/r/desk/t/1',
    projectPrompt: 'Keep the notes folder tidy.',
  });
  if (process.env.UPDATE_SNAPSHOTS === '1') writeFileSync(new URL('./fixtures/prompt/host.txt', import.meta.url), got);
  assert.equal(got, golden('host'));
  // Nothing of a sandbox's mechanics: no worktree flow, no credential helper, no /root.
  assert.doesNotMatch(got, /worktree|credential helper|\/root\//);
});

// A Codex project's prompt (OpenSpec codex-agent D10): pinned like Claude's, so an edit is a deliberate change.
// UPDATE_SNAPSHOTS=1 re-captures it.
test('golden: a Codex project — ask_user, AGENTS.md, attribution, shared Brain without background tasks', () => {
  const got = buildSystemPrompt({ ...MULTI, codex: { attribution: { commit: 'Co-Authored-By: CoachAven <bot@users.noreply.example>', pr: '🤖 Generated by CoachAven' } } });
  if (process.env.UPDATE_SNAPSHOTS === '1') writeFileSync(new URL('./fixtures/prompt/codex.txt', import.meta.url), got);
  assert.equal(got, golden('codex'));
  assert.match(got, /use the ask_user tool/);
  assert.match(got, /AGENTS\.md/);
  assert.match(got, /memory records.*shared brain/);
  assert.match(got, /host\.brain_history/);
  assert.ok(got.includes('/root/.claude/projects/-root-work-acme-suite/memory/'));
  assert.doesNotMatch(got, /AskUserQuestion|run_in_background|ScheduleWakeup/);
  // Claude's prompt for the same project is untouched.
  assert.equal(buildSystemPrompt(MULTI), golden('multi-repo'));
});
