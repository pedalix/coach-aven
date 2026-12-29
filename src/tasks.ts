import type { Config, SandboxDriverKind } from './config.js';
import type { Store } from './state.js';
import { createDriver, handleFilesRoot, handleHome, type SandboxHandle } from './driver.js';
import { hostClaudeProjectDir, hostCwd } from './hostproject.js';
import { getGitHubToken, getOrgReadToken, gitIdentityOf, reportGitHubAuthFailure } from './github.js';
import { projectGitHub, type ProjectGitHubAuth } from './githubaccess.js';
import { githubExtras } from './grants.js';
import {
  seedGitHubAuth,
  seedGitHubReadToken,
  seedClaudeAuth,
  seedComposerAuth,
  seedComposerAuthFile,
  seedBitbucketAuth,
  seedMcpConfig,
  seedGatewayAuth,
  provisionTooling,
  provisionCodex,
  ensureDockerd,
  cloneRepo,
  reapWorktrees,
  repoCheckout,
  repoName,
  projectCwd,
  repoSkillDirs,
  skillOrigins,
} from './project.js';
import type { HostServerRoute } from './hosttools.js';
import { buildHostSystemPrompt, buildSystemPrompt } from './prompt.js';
import { collectOutbox, type OutboundFile } from './outbox.js';
import type { GitFlow, McpServerSpec } from './projects.js';
import { bitbucketRepos, githubRepos } from './repohost.js';
import { composerAuthJson, resolveComposerAuth, type ComposerAuthConfig } from './composerauth.js';
import { resolveSandboxOptions, type SandboxOptions } from './sandboxopts.js';
import { FactStore } from './facts.js';
import { eachLimit } from './pool.js';
import { reachableDependencyRepos, scanDependencyRepos, tokenRepos } from './deps.js';
import { recordSessionCommands, scanProjectSkills } from './skills.js';
import { memoryRepoDir, mirrorMemory, readSnapshotFile, restoreMemoryIfEmpty, type MirrorExec, type MirrorResult } from './memjournal.js';
import { mirrorCodexTranscript, restoreCodexTranscript } from './codexjournal.js';
import { memoryExcerpt } from './brain/primer.js';
import { hostTranscriptPath, isSessionId, mirrorTranscript, pruneTranscripts, restoreTranscript, sandboxTranscriptPath, type MirrorOutcome } from './sessionjournal.js';
import { hostMemoryDir, hostMemorySettingsScript, memoryDir } from './memory.js';
import { log } from './log.js';
import { ClaudeSession, type InjectOutcome, type OnQuestion, type SessionIdleState, type TurnUsage } from './claudeSession.js';
import type { AgentKind, AgentSession } from './agent.js';
import { CODEX_REATTACH_PREFIX, CODEX_SESSION_PREFIX, CodexSession } from './codexSession.js';
import { CODEX_DEFAULT_EFFORT, CODEX_DEFAULT_MODEL, codexAuthFile, codexLoginHint, resolveCodexCredit } from './codex.js';
import { renewCodexLogin } from './codexlogin.js';
import { settingFor } from './operators.js';
import { attributionSettings } from './gitidentity.js';
import { readFileSync } from 'node:fs';

// Project facts (facts/<slug>.json) — derived, machine-written state; today just the
// `depends_on_repos` fact the deps scanner writes at prepare time and the token mint reads.
const facts = new FactStore();

// The GitHub token for a project covers its repos PLUS the same-org dependency repos on
// record (private composer packages) — see deps.ts. Before the first scan the fact is
// empty and the scope is just the project's repos, which is all cloning needs.
// Only the GitHub repos (bitbucket-repos D4): a Bitbucket entry in a mint would make GitHub reject the whole token.
const scopedRepos = (slug: string, repos: string[]) => tokenRepos(githubRepos(repos), facts.dependsOnRepos(slug));

// The turn's GitHub token (bitbucket-repos D4): the App mints for the project's GitHub repos only, and a project with
// none gets '' — seedGitHubAuth's GITHUB_AUTH=none treatment, for this project alone, with no GitHub call. A static
// GITHUB_TOKEN (or none) needs no repo to mint for and is returned as before.
export function githubToken(cfg: Config, store: Store, slug: string, repos: string[], scope: string[]): Promise<string> {
  if (cfg.github.kind === 'app' && githubRepos(repos).length === 0) return Promise.resolve('');
  return getGitHubToken(cfg, scope, grantExtras(store, slug));
}

// The organisation-wide read token of a project with `githubReadOrg` (OpenSpec github-read-org). A mint that fails is
// reported and the turn goes on: the project's own repositories do not depend on it, and what reads the organisation
// gets GitHub's refusal and can say so.
export async function seedOrgRead(
  sandbox: SandboxHandle,
  cfg: Config,
  org: string | undefined,
  mint: (cfg: Config, org: string) => Promise<string> = getOrgReadToken,
): Promise<void> {
  if (!org) return;
  try {
    const token = await mint(cfg, org);
    if (token) await seedGitHubReadToken(sandbox, token);
  } catch (err) {
    reportGitHubAuthFailure('getOrgReadToken', err);
  }
}

// composer's auth.json in every checkout (bitbucket-repos D8). A project without Bitbucket repos and without
// `composerAuth` gets today's GitHub-only script, byte for byte; any other is written whole from the bot's side.
export async function seedComposer(
  sandbox: SandboxHandle,
  cfg: Config,
  repos: string[],
  dirs: string[],
  composerAuth: ComposerAuthConfig | undefined,
  ghToken: string,
): Promise<void> {
  const bb = cfg.bitbucket && bitbucketRepos(repos).length ? cfg.bitbucket : undefined;
  if (!bb && !composerAuth) {
    // No GitHub access (GITHUB_AUTH=none): no token to mirror into composer's auth.json.
    if (cfg.github.kind !== 'none') await seedComposerAuth(sandbox, dirs);
    return;
  }
  const json = composerAuthJson({
    ...(ghToken ? { githubToken: ghToken } : {}),
    ...(bb ? { bitbucket: { username: bb.email ?? 'x-token-auth', token: bb.token } } : {}),
    ...(composerAuth ? { extra: resolveComposerAuth(composerAuth, process.env) } : {}),
  });
  await seedComposerAuthFile(sandbox, json, dirs);
}

// The Bitbucket credential, for a project that has a Bitbucket repo (loadProjects guarantees the token then).
export async function seedBitbucket(sandbox: SandboxHandle, cfg: Config, repos: string[]): Promise<void> {
  if (cfg.bitbucket && bitbucketRepos(repos).length) await seedBitbucketAuth(sandbox, cfg.bitbucket.token);
}
import {
  planIngest,
  downloadAttachment,
  normalizeImage,
  isImage,
  inboxDir,
  inboxPath,
  attachmentPreamble,
  type AttachmentRef,
} from './attachments.js';

// "Chat with the project": ensure the sandbox + clone ALL the project's repos, then
// drive a persistent Claude process over it (the agent can read AND edit; it pushes /
// opens a PR only if asked). Each ask() is a turn on the same long-lived conversation.
import type { RateLimitInfo } from './ratelimit.js';

// A memory mirror runs after the answer is out; a sandbox that stopped answering must not hold the turn's end.
const MIRROR_EXEC_TIMEOUT_S = 60;

// A host project's memory directory, asked of its machine (memory.ts hostMemoryDir). A failed read throws: the mirror's
// caller logs it and the answer stands, as for a failed listing.
async function hostMemoryDirOn(exec: MirrorExec, home: string, cwd: string): Promise<string> {
  const r = await exec(hostMemorySettingsScript(home, cwd));
  if (r.exitCode !== 0) throw new Error(`memory settings read failed (exit ${r.exitCode})`);
  return hostMemoryDir(r.result ?? '', home, cwd);
}

export interface ChatSession {
  // onStep receives a human-readable line per agent tool call (for live UI progress).
  // signal aborts the in-flight turn cleanly (→ throws 'canceled'). onQuestion is
  // invoked when the agent calls AskUserQuestion (→ render options as Slack buttons).
  // onLongRunning makes the turn's runtime limit SOFT: it fires once at the soft
  // deadline ("still working…" to the thread) and the turn keeps going to the hard cap
  // instead of erroring — without it the old kill-at-soft-deadline applies.
  // `uuid`: the message's id in a session with the message ledger (agent-messaging D13) — the
  // turn's inflight record keeps it, so a restart settles this turn on its own result.
  ask(
    prompt: string,
    onStep?: (step: string) => void,
    signal?: AbortSignal,
    onQuestion?: OnQuestion,
    onLongRunning?: () => void,
    uuid?: string,
  ): Promise<string>;
  // The Claude conversation id, known after the first turn. Persist it so a restarted
  // bot can resume the same thread via openChat({ resumeSessionId }).
  sessionId(): string | undefined;
  // The running session command's coordinates — persist so a restarted bot can REATTACH
  // (openChat({ attach })) to the still-running claude instead of spawning a duplicate.
  attachInfo(): { sessionKey: string; cmdId: string } | undefined;
  // Recover the turn that was in flight when the bot last restarted: reattach + return its
  // result (from the snapshot if it finished during downtime, else wait for the live
  // result). ok=false when it couldn't be recovered (timeout/error/dead).
  adoptInflight(
    onStep?: (step: string) => void,
    onLongRunning?: () => void,
    uuid?: string,
    signal?: AbortSignal, // ✖ Cancel: interrupts the adopted turn (status `canceled`)
  ): Promise<{ ok: boolean; status: string; text: string }>;
  // ── the message ledger (agent-messaging D11–D13; a session spawned with `ledger`) ──────────
  // Whether the live session has it, why it may not take a message into a running turn (the
  // per-session contract check), and the CLI's running background tasks. No live session yet →
  // no ledger, `session not open`, none.
  hasLedger(): boolean;
  // The session marks each turn with its message's id without a ledger (a Codex session: codexSession.ts send), so a
  // restart's recovery takes only that turn's result — the engine gives every turn an id then, as with the ledger.
  tagsTurns?(): boolean;
  injectRefusal(): string | undefined;
  backgroundTasks(): unknown[];
  // A pending turn the CLI has taken up (its echo came) — a turn a message may fold into.
  pendingTurnTakenUp(): boolean;
  // Write a message into the session without a turn of its own (ClaudeSession.inject).
  inject(text: string, o: { uuid: string; label?: string; onSlow?: () => void }): Promise<InjectOutcome>;
  // After a restart: what became of a message the previous bot injected (ClaudeSession.recoverInjected).
  recoverInjected(o: { uuid: string; writtenAt: number; label?: string; onSlow?: () => void }): Promise<InjectOutcome>;
  // One-shot flag: true once if a resume id was set but its transcript was gone (sandbox
  // rebuilt) so we started fresh — the caller should warn the user. Resets on read.
  contextLost(): boolean;
  // Token/cost accounting of the LAST settled ask/adoptInflight (from the CLI's result
  // event; undefined when the turn ended without one). Read by the usage metering.
  lastUsage(): TurnUsage | undefined;
  // Download inbound attachments (Slack files / YouTrack ticket files) with `bearer` and drop
  // them into this turn's sandbox inbox so the agent can Read them. Returns a prompt preamble
  // naming the saved paths (and any skipped files) — '' if there's nothing to add — plus the
  // structured skip list, which the turn engine turns into a deterministic user-facing notice
  // (skippedNotice) rather than trusting the agent to relay it.
  ingest(
    refs: AttachmentRef[],
    bearer: string,
    turnId: string,
  ): Promise<{ preamble: string; skipped: { name: string; reason: string }[] }>;
  // The mirror of ingest (outbox.ts, OpenSpec outbound-files): read the files the agent saved in this turn's
  // outbox — admission as inbound, text-typed files through the secrets scrub — and remove the directory. Never
  // throws; a listing or read failure is a `skipped` entry. The turn engine posts the files and the notice.
  collectOutbox(turnId: string): Promise<{ files: OutboundFile[]; skipped: { name: string; reason: string }[] }>;
  // Where this session's turn files live (driver.ts handleFilesRoot): /root in a sandbox, a host project's own
  // directory on its machine. The engine names the outbox under it (outbox.ts outboxPreamble). Absent → /root.
  filesRoot?(): string;
  // Company brain (memjournal.ts, OpenSpec company-brain): copy the memory records that differ from the host's
  // journal and commit them. Throws on a failed listing or read-back; the turn engine calls it after every turn.
  mirrorMemory?(message: string): Promise<MirrorResult>;
  // The memory record files the last turn's tool inputs named (a heuristic; company-brain's use log).
  memoryReads?(): string[];
  // Session journal (sessionjournal.ts, OpenSpec session-journal): copy what the conversation's transcript gained
  // to the host. Never throws. Only host projects omit this hook.
  mirrorTranscript?(): Promise<MirrorOutcome | undefined>;
  // Kill the sandbox-side persistent session-command and mark this object dead — an
  // explicit "forget this conversation" (vs. the LRU/prune paths, which only drop the
  // reference and leave the process to the sandbox's idle stop — the bot's, idlestop.ts).
  close(): Promise<void>;
  // What the idle stop must not cut short silently (ClaudeSession.idleState); none when no live
  // process. Read by the engine's sandboxUse (OpenSpec sandbox-idle-stop).
  idleState(): SessionIdleState;
  // The idle stop stopped the sandbox under this conversation's process: end it without a sandbox
  // call (ClaudeSession.markExited), so the next ask reopens with --resume. `notice` is given only to
  // a conversation whose process still listed background work or ran a turn of its own when the stop
  // was decided (the engine's sandboxUse in the stop's re-check); it is posted once through the
  // idle-notify target — where that work's 🔔 Background update would have gone (endStoppedSession).
  processEnded(notice?: string): void;
  // Point (or clear) the callback for a background Task/Agent that finishes AFTER its
  // owning turn already settled (see ClaudeSession.onIdleResult). Callers re-set this on
  // every turn so it always targets the CURRENT channel/thread — it self-heals across
  // session recreation (LRU eviction, the error-retry reopen, post-restart reattach).
  setIdleNotify(fn: ((text: string) => void) | undefined): void;
}

// Serialize per-sandbox preparation so two conversations sharing one project sandbox
// don't race on clone / auth-file writes / tooling install (a project = one sandbox).
// How many repos of a project prepareChat fetches (and reaps) at the same time.
const REPO_PREP_CONCURRENCY = 4;

const sandboxLocks = new Map<string, Promise<unknown>>();
export function withSandboxLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const prev = sandboxLocks.get(name) ?? Promise.resolve();
  const run = prev.then(fn, fn); // run fn after prev settles, regardless of outcome
  sandboxLocks.set(name, run.catch(() => {}));
  return run;
}

// Prepare a project's sandbox for the chat path: image present, sandbox started,
// tooling + auth seeded, and ALL the project's repos cloned side by side. The GitHub
// token is scoped to exactly these repos plus the dependency repos their manifests
// reference (deps scanner → facts). cwd is the single repo's dir when there's one repo,
// else the project root (so Claude sees every repo as a subdir).
async function prepareChat(
  cfg: Config,
  store: Store,
  slug: string,
  repos: string[],
  driverKind?: SandboxDriverKind,
  cliVersion?: string,
  upgradeCli?: boolean,
  sandboxOpts?: SandboxOptions,
  scanSkills = false,
  composerAuth?: ComposerAuthConfig,
  agent: AgentKind = 'claude',
) {
  if (repos.length === 0) throw new Error(`project ${slug} has no repos`);
  const driver = createDriver(cfg, driverKind);
  await driver.ensureImage(resolveSandboxOptions(sandboxOpts).image);

  const proj = store.upsertProject(slug, repos[0], cfg.sandbox.namePrefix);
  const sandbox = await driver.ensureSandbox(proj.sandboxName, slug, sandboxOpts);
  await provisionTooling(sandbox, { cliVersion, upgradeCli, where: proj.sandboxName });
  if (agent === 'codex') await provisionCodex(sandbox, { upgrade: upgradeCli, where: proj.sandboxName });
  // dockerd liveness guard: a dead daemon breaks Sail (php/composer/artisan shims) for
  // every turn until revived — catch it here rather than mid-conversation. A plain project
  // (no `"dind": true`) has no dockerd to guard — the probe would only ever "fail".
  if (resolveSandboxOptions(sandboxOpts).dind) await ensureDockerd(sandbox, slug);

  const scopeBefore = scopedRepos(slug, repos);
  let ghToken = await githubToken(cfg, store, slug, repos, scopeBefore);
  await seedGitHubAuth(sandbox, ghToken, gitIdentityOf(cfg));
  await seedBitbucket(sandbox, cfg, repos);
  await seedClaudeAuth(sandbox, cfg.credit);

  // Several repos at once (pool.ts says why at most REPO_PREP_CONCURRENCY): one after another, a project with 15 repos
  // spent ~30 s here before every new conversation, ~2 s of SSH round trips and fetch per repo.
  await eachLimit(repos, REPO_PREP_CONCURRENCY, (repo) => cloneRepo(sandbox, cfg, slug, repo));
  // Writer: scan the fresh checkouts' manifests → `depends_on_repos` fact. Readers: if the
  // token scope changed (first session, or a repo gained/lost a private package), re-mint
  // so this session's token already covers the packages; then mirror it into composer's
  // auth.json in every checkout that has a composer.json.
  const checkouts = repos.map((repo) => ({ repo, dir: repoCheckout(cfg, slug, repo) }));
  await scanDependencyRepos(sandbox, facts, slug, checkouts);
  // Writer: the project's own Claude Code skills → `project_skills` fact (agent-skills); reader: its agent
  // card. Only for a project whose card offers skills (`messaging.skills`): no other project runs it.
  if (scanSkills) await scanProjectSkills(sandbox, facts, slug, skillOrigins(cfg, slug, repos));
  const scopeAfter = scopedRepos(slug, repos);
  if (scopeAfter.join() !== scopeBefore.join()) {
    ghToken = await githubToken(cfg, store, slug, repos, scopeAfter);
    await seedGitHubAuth(sandbox, ghToken, gitIdentityOf(cfg));
  }
  await seedComposer(sandbox, cfg, repos, checkouts.map((c) => c.dir), composerAuth, ghToken);
  // Agents on the `pr` flow work in per-task worktrees (prompt.ts); reap finished/orphaned
  // ones — a no-op for a `direct` project, which never creates any.
  await eachLimit(repos, REPO_PREP_CONCURRENCY, (repo) => reapWorktrees(sandbox, repoCheckout(cfg, slug, repo)));
  const cwd = projectCwd(cfg, slug, repos);
  // Seed memory from the host journal only when this sandbox has none yet (a fresh rebuild) —
  // a warm sandbox is the newer source of truth and is left untouched.
  await restoreMemoryIfEmpty(sandbox, cfg, slug, repos);

  proj.clonedAt = proj.clonedAt ?? new Date().toISOString();
  store.setProject(proj);
  return { driver, sandbox, proj, cwd };
}

// A host project's preparation (OpenSpec host-driver): the machine answers and has a `claude`, the project's own
// directory exists there — and nothing else. No image, no clone, no token, no seeded file: the session runs on the
// machine user's own configuration. The working directory is the project's `hostDir` (the user's home without one).
async function prepareHost(cfg: Config, store: Store, slug: string, hostDir: string | undefined) {
  const driver = createDriver(cfg, 'host');
  const proj = store.upsertProject(slug, '', cfg.sandbox.namePrefix);
  const sandbox = await driver.ensureSandbox(proj.sandboxName, slug);
  const cwd = hostCwd(hostDir, handleHome(sandbox));
  proj.clonedAt = proj.clonedAt ?? new Date().toISOString();
  store.setProject(proj);
  return { driver, sandbox, proj, cwd };
}

/**
 * What every session openChat spawns or reattaches shares for agent skills: a multi-repo project's
 * checkouts as `--add-dir` (project.ts repoSkillDirs; only with REPO_SKILLS=1, never for a single repo), and, for
 * a project that offers skills, a recorder of the commands its `init` reports (skills.ts
 * recordSessionCommands). Exported for its test; both `new ClaudeSession` below spread it.
 */
// The extra GitHub permissions a sandbox token mint requests now: the project's active grants (OpenSpec
// project-grants). Asked at every mint — "active" is decided here, by the clock, so a turn that starts after a grant's
// end gets the ordinary token even before the pollers' sweep has announced the end. No grant → {} → today's request.
export const grantExtras = (store: Pick<Store, 'listGrants'>, slug: string, now = Date.now()): Record<string, string> =>
  githubExtras(store.listGrants(), slug, now);

export function sessionWiring(cfg: Config, opts: { slug: string; repos: string[]; scanSkills?: boolean }, store: FactStore): { addDirs?: string[]; onInitCommands?: (names: string[]) => void } {
  const addDirs = repoSkillDirs(cfg, opts.slug, opts.repos);
  return {
    ...(addDirs.length ? { addDirs } : {}),
    ...(opts.scanSkills ? { onInitCommands: (names: string[]) => recordSessionCommands(store, opts.slug, names) } : {}),
  };
}

// Claude stores a session's transcript at ~/.claude/projects/<normalised cwd>/<id>.jsonl.
// Resuming an id whose transcript isn't flushed/real fails silently — verify it first
// (file non-empty AND contains at least one real entry), else start fresh.
async function sessionTranscriptValid(
  sandbox: SandboxHandle,
  cwd: string,
  id: string,
): Promise<boolean> {
  // A host project's transcript is under its machine user's home, its directory named by the CLI's full rule.
  const path = sandbox.home !== undefined ? `'${hostClaudeProjectDir(sandbox.home, cwd)}/${id}.jsonl'` : sandboxTranscriptPath(cwd, id);
  const r = await sandbox.exec(`test -s ${path} && grep -ql '"uuid"' ${path} && echo ok || echo no`);
  return r.result.trim() === 'ok';
}

/**
 * ChatSession.processEnded (OpenSpec sandbox-idle-stop, design D7): the idle stop stopped the sandbox
 * under `session`'s process. End it here, without a sandbox call, unless its log stream's end already
 * did — usually it has: with --init the in-container tail dies with PID 1, so the stream closes before
 * `docker stop` returns. Then post `notice` when one is given, either way. Whether to give one is not
 * decided here: by now the process is ended and lists nothing; the engine decided it before the stop,
 * while the process still ran (sandboxUse in the stop's re-check, idlestop.ts stopCutWork). Exported
 * for its test (turn.idle.test.ts drives it over a real ClaudeSession).
 */
export function endStoppedSession(session: AgentSession | undefined, notify: ((text: string) => void) | undefined, notice?: string): void {
  if (session && !session.isDead()) session.markExited();
  if (notice) notify?.(notice);
}

/**
 * The model and effort a NEW session of the project starts with (OpenSpec operator-controls D3): what an operator
 * set for the project in chat, else the installation's CLAUDE_MODEL, else nothing (the CLI's own — then the model its
 * `system/init` names is recorded as the project's `cliModel`). Without
 * OPERATOR_CONTROLS the chat-set values are not read — exactly `{ model: cfg.claudeModel }`, as before.
 */
export function sessionModel(
  cfg: Pick<Config, 'claudeModel' | 'operatorControls'>,
  store: Pick<Store, 'getProjectSettings'> & Partial<Pick<Store, 'patchProjectSettings'>>,
  slug: string,
): { model: string | undefined; effort?: string; onInitModel?: (model: string) => void } {
  if (!cfg.operatorControls) return { model: cfg.claudeModel };
  const s = store.getProjectSettings(slug);
  // Only a value Claude Code accepts: one set while the project ran Codex is not in force (codex-agent-hardening D7).
  const effort = settingFor('claude', 'effort', s.effort);
  const model = settingFor('claude', 'model', s.model)?.value ?? cfg.claudeModel;
  return {
    model,
    ...(effort ? { effort: effort.value } : {}),
    // No model named anywhere: the CLI picks. Record what it reports, so "default" can be shown by its name.
    ...(!model && store.patchProjectSettings
      ? {
          onInitModel: (m: string) => {
            if (store.getProjectSettings(slug).cliModel !== m) store.patchProjectSettings!(slug, { cliModel: m });
          },
        }
      : {}),
  };
}

/**
 * The model and effort a NEW Codex session of the project starts with (OpenSpec codex-agent-hardening D7): what an
 * operator set for the project in chat — a value Codex accepts, read only with OPERATOR_CONTROLS —, else the
 * installation's CODEX_MODEL / CODEX_EFFORT, else the built-in defaults.
 */
export function codexSessionModel(cfg: Pick<Config, 'codexModel' | 'codexEffort' | 'operatorControls'>, store: Pick<Store, 'getProjectSettings'>, slug: string): { model: string; effort: string } {
  const s = cfg.operatorControls ? store.getProjectSettings(slug) : {};
  return {
    model: settingFor('codex', 'model', s.model)?.value ?? cfg.codexModel ?? CODEX_DEFAULT_MODEL,
    effort: settingFor('codex', 'effort', s.effort)?.value ?? cfg.codexEffort ?? CODEX_DEFAULT_EFFORT,
  };
}

export async function openChat(
  cfg: Config,
  store: Store,
  opts: {
    slug: string;
    repos: string[];
    resumeSessionId?: string;
    systemPrompt?: string;
    // Permalink to the Slack thread, woven into the system prompt so the agent can link a
    // PR back to the discussion. Set only for channel threads (DMs have no shareable link).
    slackUrl?: string;
    // ProjectConfig.gitFlow — worktree + PR (default) or commits on the checkout's branch; it
    // shapes the base prompt (prompt.ts). Read at open: a running conversation keeps its flow.
    gitFlow?: GitFlow;
    mcp?: McpServerSpec[];
    // Conversation id for the MCP gateway audit (x-aven-session via the headers helper).
    avenSession?: string;
    // The project's sandbox provider (ProjectConfig.driver); omitted → deployment default.
    driver?: SandboxDriverKind;
    // ProjectConfig.hostDir: a host project's working directory (hostproject.ts hostCwd).
    hostDir?: string;
    // ProjectConfig.agent (OpenSpec codex-agent): `codex` → a CodexSession; absent → Claude Code, as always.
    agent?: AgentKind;
    // A still-running session command from before a bot restart — reattach to it instead
    // of spawning a fresh process (tried once; falls back to --resume if it's gone).
    attach?: { sessionKey: string; cmdId: string };
    // Called whenever a session (re)opens, with its command coords — persist immediately
    // so even a mid-FIRST-turn crash leaves a reattachable record. `ledger`: the mode it was
    // spawned with (or reattached in), for the chat record.
    // `sessionId`: a Codex session's thread id, known at the open — kept at once, so a conversation whose first turn
    // never settled (canceled: its process is ended) still resumes its thread after a restart of the bot.
    onOpen?: (info: { sessionKey: string; cmdId: string; ledger: boolean; sessionId?: string }) => void;
    // The message ledger (agent-messaging D13): a fresh session is spawned with it when `ledger`
    // (the project has a `messaging` configuration); a reattach follows `attachLedger`, the mode the
    // running process was spawned with (the chat record), never the current configuration.
    ledger?: boolean;
    attachLedger?: boolean;
    // A result after echoes nobody wrote (ClaudeSession.onLedgerMismatch) — the caller logs it.
    onLedgerMismatch?: ClaudeSession['onLedgerMismatch'];
    // A call of an MCP server, by its name (ClaudeSession.onTool): the turn engine's activity (topology-map D5).
    onTool?: ClaudeSession['onTool'];
    // The CLI's per-turn quota signal (ratelimit.ts) — one shared subscription, so the
    // engine funnels every session's events into one tracker.
    onRateLimit?: (info: RateLimitInfo) => void;
    // Cost of a turn the CLI ran on its own (a background Task/Agent finishing after its
    // owning turn settled) — see ClaudeSession.onIdleUsage. Set once at open, like
    // onRateLimit, so it covers no-UI asks and tidies too.
    onIdleUsage?: ClaudeSession['onIdleUsage'];
    // Claude Code CLI pin for this sandbox and whether prep may install it now (false while
    // another turn runs on the project) — see provisionTooling / cliversion.ts.
    cliVersion?: string;
    upgradeCli?: boolean;
    // Per-project container options (ProjectConfig.sandbox) — creation-time flags + mounts.
    sandbox?: SandboxOptions;
    // ProjectConfig.scrubSecrets; undefined → on. See claudeSession.ts / scrub.ts.
    scrubSecrets?: boolean;
    // The session's surface delivers files and OUTBOUND_FILES is on (turn.ts decides per key): the base prompt
    // explains the outbox. A session opened from a surface without delivery (Teams, shadow) gets today's prompt.
    outbox?: boolean;
    // ProjectConfig.sources present → the system prompt explains the `sources` tools; the server
    // itself is one of `hostServers` (served by the bot over the control channel, hostrouter.ts).
    sources?: boolean;
    // The bot-served MCP servers this session registers (host tools, channel-served sources).
    // Empty/absent → nothing is registered and the session is byte-identical to today's.
    hostServers?: HostServerRoute[];
    // ProjectConfig.messaging.send: the system prompt explains the messaging tools (agent-messaging D9).
    messagingSend?: boolean;
    // ProjectConfig.messaging.skills set: prepare scans the project's skills for its card (agent-skills).
    scanSkills?: boolean;
    // ProjectConfig.composerAuth: the project's composer registries (bitbucket-repos D8).
    composerAuth?: ComposerAuthConfig;
    // ProjectConfig.githubReadOrg: every turn also gets a read-only token for that organisation (github-read-org).
    githubReadOrg?: string;
    // ProjectConfig.githubAuth: which of the bot's GitHub credentials the project uses (project-github-auth).
    githubAuth?: ProjectGitHubAuth;
  },
): Promise<ChatSession> {
  // From here on `cfg.github` (and the hand-named account) is the PROJECT's credential: the mint, the sandbox's git
  // config, composer, the prompt's flags and the session's identity all read it. No field → `cfg` itself.
  cfg = projectGitHub(cfg, opts.githubAuth);
  const sourcesEnabled = opts.sources === true;
  // The sandbox's own MCP list is exactly the project's: bot-served servers never appear in it.
  const mcp = opts.mcp;
  // A host project (OpenSpec host-driver) runs on its machine's own configuration: nothing below seeds it.
  const host = opts.driver === 'host';
  const prep = await withSandboxLock(opts.slug, () =>
    host
      ? prepareHost(cfg, store, opts.slug, opts.hostDir)
      : prepareChat(cfg, store, opts.slug, opts.repos, opts.driver, opts.cliVersion, opts.upgradeCli, opts.sandbox, opts.scanSkills === true, opts.composerAuth, opts.agent),
  );
  const { driver, proj, cwd } = prep;
  // What every session below shares for agent skills: --add-dir per repo, the init recorder (sessionWiring).
  const wiring = sessionWiring(cfg, opts, facts);
  let sandbox = prep.sandbox;
  let sessionId: string | undefined = opts.resumeSessionId;
  let session: AgentSession | undefined;
  // A Codex project's sessions (OpenSpec codex-agent): `codex app-server`, opened by openCodex below.
  const codex = opts.agent === 'codex' && !host;
  let lastIndex = '';
  let droppedResume = false;
  let lastUsage: TurnUsage | undefined;
  let attach = opts.attach; // consumed once: cleared after the first (re)open attempt
  // See ChatSession.setIdleNotify — re-applied to `session` every time one is (re)created,
  // so it survives LRU eviction, the error-retry reopen below, and restart reattach.
  let idleNotify: ((text: string) => void) | undefined;
  // The prompt is built when a session opens: a Codex prompt names the project's account in its attribution lines, known
  // only after seedRepoAuth has looked it up (github.ts ensureGitIdentity) — as Claude's --settings take it at spawn.
  const buildPrompt = (codexPrompt: boolean): string => host
    ? buildHostSystemPrompt({
        slug: opts.slug,
        cwd,
        filesRoot: handleFilesRoot(prep.sandbox),
        projectPrompt: opts.systemPrompt,
        slackUrl: opts.slackUrl,
        sourcesEnabled,
        ...(opts.messagingSend ? { messagingSend: true } : {}),
        ...(opts.outbox ? { outbox: true } : {}),
      })
    : buildSystemPrompt({
    slug: opts.slug,
    cwd,
    repos: opts.repos,
    projectPrompt: opts.systemPrompt,
    slackUrl: opts.slackUrl,
    packageRepos: reachableDependencyRepos(opts.repos, facts.dependsOnRepos(opts.slug)),
    sourcesEnabled,
    ...(opts.messagingSend ? { messagingSend: true } : {}),
    gitFlow: opts.gitFlow,
    ...(bitbucketRepos(opts.repos).length ? { bitbucketRepos: bitbucketRepos(opts.repos) } : {}),
    ...(cfg.github.kind === 'none' ? { noGitHub: true } : {}),
    ...(cfg.github.kind === 'app' ? { githubApp: true } : {}),
    ...(opts.outbox ? { outbox: true } : {}),
    // Resolved again here (loadProjects already validated it) so the prompt sees the same
    // dind answer as the dockerd guard in prepareChat.
    sandbox: resolveSandboxOptions(opts.sandbox),
    ...(codexPrompt ? { codex: attributionSettings(gitIdentityOf(cfg)) } : {}),
  });
  const systemPrompt = codex ? '' : buildPrompt(false);
  const emitOpen = () => {
    const a = session?.attachInfo();
    const thread = codex ? session!.sessionId() : undefined;
    if (a) opts.onOpen?.({ ...a, ledger: session!.hasLedger(), ...(thread ? { sessionId: thread } : {}) });
  };

  // Wake the sandbox (the bot's idle stop stops it when idle, idlestop.ts) + re-seed the CC
  // token, the GitHub token, & MCP config, then (re)open the persistent Claude process if we
  // don't have a live one.
  // Re-seeding the GitHub token EVERY turn is load-bearing: it's a ~1h installation token,
  // so a warm sandbox that handled the first message would otherwise hit "Bad credentials"
  // on a later `git push`/`gh pr create` (e.g. topping up commits on an open PR an hour on).
  // Sandbox-scoped lock: don't let siblings re-prepare the box concurrently.
  // The repo credentials of a turn: the GitHub token, the Bitbucket one (Bitbucket projects), composer's auth.json.
  async function seedRepoAuth(): Promise<void> {
    const gh = await githubToken(cfg, store, opts.slug, opts.repos, scopedRepos(opts.slug, opts.repos));
    await seedGitHubAuth(sandbox, gh, gitIdentityOf(cfg));
    await seedOrgRead(sandbox, cfg, opts.githubReadOrg);
    await seedBitbucket(sandbox, cfg, opts.repos);
    await seedComposer(sandbox, cfg, opts.repos, opts.repos.map((r) => repoCheckout(cfg, opts.slug, r)), opts.composerAuth, gh);
  }

  // A Codex session. The process a restarted bot left running is reattached to, once (OpenSpec codex-agent-hardening
  // D5): its running turn goes on and adoptInflight takes its end. When that process is gone, was started by the
  // version before this (no turn marks, the account's apps on: CODEX_REATTACH_PREFIX), or is not Codex's — the project
  // ran Claude before its `agent` field changed — it is ended and the conversation's thread resumes in a new one.
  // Called under the sandbox lock, seeded.
  async function openCodex(): Promise<AgentSession> {
    const authFile = codexAuthFile(process.env, process.env.HOME);
    let resumePath: string | undefined;
    const make = (reattach?: { sessionKey: string; cmdId: string }): CodexSession => {
      const s = new CodexSession(sandbox, {
        cwd,
        resumePath,
        ...(sessionId ? { resumeSessionId: sessionId } : {}),
        systemPrompt: buildPrompt(true),
        mcp,
        avenSession: opts.avenSession,
        ...codexSessionModel(cfg, store, opts.slug),
        scrubSecrets: opts.scrubSecrets,
        hostServers: opts.hostServers,
        identity: gitIdentityOf(cfg),
        // Read at every open and every token refresh: a login renewed on the bot's machine is used at once (D7).
        credit: () => resolveCodexCredit(process.env, process.env.HOME, (p) => readFileSync(p, 'utf8')),
        // Codex asks for a fresh token when OpenAI refused its own: the bot renews the login file (codexlogin.ts).
        renew: () => renewCodexLogin(authFile),
        loginHint: codexLoginHint(authFile),
        ...(reattach ? { attach: reattach } : {}),
      });
      s.onIdleResult = idleNotify;
      s.onIdleUsage = opts.onIdleUsage;
      s.onTool = opts.onTool;
      return s;
    };
    if (attach) {
      const old = attach;
      attach = undefined;
      if (old.sessionKey.startsWith(CODEX_REATTACH_PREFIX)) {
        try {
          const s = make(old);
          await s.open();
          session = s;
          emitOpen();
          return s;
        } catch {
          /* the process is gone or never opened a thread → end what is left of it, a new one below */
        }
      }
      await sandbox.deleteSession(old.sessionKey).catch(() => {});
    }
    // A reattached process already has a live rollout. Only restore after ruling it out.
    if (sessionId) {
      try {
        resumePath = await restoreCodexTranscript(sandbox, opts.slug, sessionId);
      } catch {
        log.warn(`session journal ${opts.slug}: Codex restore failed, trying native resume`);
      }
    }
    lastIndex = '';
    const s = make();
    await s.open();
    if (s.resumeDropped()) droppedResume = true;
    session = s;
    emitOpen();
    return s;
  }

  async function ensureSession(): Promise<AgentSession> {
    if (session && !session.isDead()) {
      await withSandboxLock(opts.slug, async () => {
        sandbox = await driver.ensureSandbox(proj.sandboxName, opts.slug, opts.sandbox);
        if (host) return;
        // A Codex session gets its MCP servers with its thread (codex.ts codexMcpServers): no file, no Claude token.
        if (!codex) await seedClaudeAuth(sandbox, cfg.credit);
        await seedRepoAuth();
        if (!codex) await seedMcpConfig(sandbox, mcp);
        await seedGatewayAuth(sandbox, opts.slug, mcp);
      });
      // The process may have ended while this warm-up waited — the idle stop ends a project's
      // sessions under the sandbox's lock, before the warm-up queued behind it runs. Reopen now
      // rather than hand ask() a dead session to fail and retry.
      if (session && !session.isDead()) return session;
    }
    return withSandboxLock(opts.slug, async () => {
      if (session && !session.isDead()) return session;
      sandbox = await driver.ensureSandbox(proj.sandboxName, opts.slug, opts.sandbox);
      // A container created anew under this conversation (removed by hand, a repair on the sandbox host) holds
      // no checkout, and a process started in a directory that is not there never answers. The project is
      // prepared again — tooling, clones, the memory from its journal — before anything opens in it; the
      // session's transcript follows below (OpenSpec session-journal).
      if (!host && (await sandbox.exec(`test -d '${cwd}' && echo there || echo gone`)).result.trim() === 'gone') {
        log.warn(`sandbox '${proj.sandboxName}' holds no checkout at ${cwd} — a new container; preparing ${opts.slug} again`);
        sandbox = (await prepareChat(cfg, store, opts.slug, opts.repos, opts.driver, opts.cliVersion, opts.upgradeCli, opts.sandbox, opts.scanSkills === true, opts.composerAuth, opts.agent)).sandbox;
      }
      let mcpConfigPath: string | undefined;
      if (!host) {
        if (!codex) await seedClaudeAuth(sandbox, cfg.credit);
        await seedRepoAuth();
        if (!codex) mcpConfigPath = await seedMcpConfig(sandbox, mcp);
        await seedGatewayAuth(sandbox, opts.slug, mcp);
      }
      if (codex) return openCodex();
      // Bot restarted while a command was still running? Reattach to it once, rather than
      // spawning a duplicate that would fight over the same working tree. If the command
      // already finished/vanished, attach throws → fall through to a fresh --resume open.
      // A Codex process (the project ran Codex before its `agent` field changed) is ended, never adopted.
      if (attach?.sessionKey.startsWith(CODEX_SESSION_PREFIX)) {
        await sandbox.deleteSession(attach.sessionKey).catch(() => {});
        attach = undefined;
      }
      if (attach) {
        const target = attach;
        attach = undefined;
        try {
          const reattached = new ClaudeSession(sandbox, {
            cwd,
            systemPrompt,
            mcpConfigPath,
            avenSession: opts.avenSession,
            scrubSecrets: opts.scrubSecrets,
            hostServers: opts.hostServers,
            attach: target,
            resumeSessionId: sessionId, // seed claudeSessionId; not used to relaunch
            // The kind only: the running process keeps the credit it was started with (api-key-credit D2);
            // this checks its init's apiKeySource and labels its usage.
            // A host session runs on the machine's own login and identity (claudeLaunch `host`).
            ...(host ? { host: true } : { credit: cfg.credit.kind, identity: gitIdentityOf(cfg) }),
            ...(opts.attachLedger ? { ledger: true } : {}),
            ...wiring,
          });
          await reattached.open();
          session = reattached;
          session.onIdleResult = idleNotify;
          session.onRateLimit = opts.onRateLimit;
          session.onIdleUsage = opts.onIdleUsage;
          session.onLedgerMismatch = opts.onLedgerMismatch;
          session.onTool = opts.onTool;
          emitOpen();
          return session;
        } catch {
          /* command gone → fresh open below */
        }
      }
      let resume: string | undefined;
      if (sessionId) {
        let valid = await sessionTranscriptValid(sandbox, cwd, sessionId);
        // The sandbox no longer holds the transcript (a container created anew): the host's copy, when there is
        // one, goes back first, and the conversation resumes where it was (OpenSpec session-journal).
        if (!valid && !host && isSessionId(sessionId)) {
          try {
            if (await restoreTranscript(sandbox, hostTranscriptPath(opts.slug, sessionId), sandboxTranscriptPath(cwd, sessionId))) {
              valid = await sessionTranscriptValid(sandbox, cwd, sessionId);
              log.info(`session journal ${opts.slug}: transcript ${sessionId} put back into the sandbox${valid ? '' : ' — but the CLI\'s check still fails'}`);
            }
          } catch (e) {
            log.warn(`session journal ${opts.slug}: transcript ${sessionId} not restored — ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        if (valid) resume = sessionId;
        else droppedResume = true; // had an id, and neither the sandbox nor the host holds its transcript → start fresh
      }
      session = new ClaudeSession(sandbox, {
        cwd,
        resumeSessionId: resume,
        systemPrompt,
        mcpConfigPath,
        avenSession: opts.avenSession,
        scrubSecrets: opts.scrubSecrets,
        hostServers: opts.hostServers,
        ...sessionModel(cfg, store, opts.slug),
        // The command's prefix (ccCreditEnv) + the apiKeySource check, and the project's account, known by now:
        // seedRepoAuth resolved its token (github.ts ensureGitIdentity). A host session has neither: it runs on the
        // machine's own login and identity (claudeLaunch `host`).
        ...(host ? { host: true } : { credit: cfg.credit.kind, identity: gitIdentityOf(cfg) }),
        ...(opts.ledger ? { ledger: true } : {}),
        ...wiring,
      });
      session.onIdleResult = idleNotify;
      session.onRateLimit = opts.onRateLimit;
      session.onIdleUsage = opts.onIdleUsage;
      session.onLedgerMismatch = opts.onLedgerMismatch;
      session.onTool = opts.onTool;
      await session.open();
      emitOpen();
      return session;
    });
  }

  return {
    sessionId: () => sessionId,
    attachInfo: () => session?.attachInfo(),
    close: async () => {
      await session?.close();
    },
    setIdleNotify: (fn) => {
      idleNotify = fn;
      if (session) session.onIdleResult = fn;
    },
    contextLost: () => {
      const v = droppedResume;
      droppedResume = false;
      return v;
    },
    ingest: async (refs: AttachmentRef[], bearer: string, turnId: string) => {
      if (!refs.length) return { preamble: '', skipped: [] };
      const { accept, skipped } = planIngest(refs);
      const kept: { path: string; name: string }[] = [];
      const warnings: string[] = [];
      if (accept.length) {
        // Ensure the sandbox is awake before writing (ask() does the same via ensureSession);
        // then create the per-turn inbox once and upload each downloaded file into it.
        await ensureSession();
        const root = handleFilesRoot(sandbox);
        await sandbox.exec(`mkdir -p '${inboxDir(turnId, root)}'`);
        for (let i = 0; i < accept.length; i++) {
          const ref = accept[i];
          try {
            const buf = await downloadAttachment(ref, bearer);
            if (!buf) {
              skipped.push({ name: ref.name, reason: 'download failed' });
              continue;
            }
            // Images: downscale to fit Claude Code's Read cap (2000×2000) BEFORE upload, so the
            // agent's first Read just works instead of hand-rolling a resizer. On decode failure
            // we still ship the original and warn — the sandbox `magick` tool is the fallback.
            let data = buf;
            if (isImage(ref.mime, ref.name)) {
              const norm = await normalizeImage(buf);
              data = norm.buf;
              if (norm.failed) warnings.push(`${ref.name} couldn't be pre-scaled; if Read says it's too big, resize it with \`magick\` first`);
            }
            const path = inboxPath(turnId, i + 1, ref.name, root);
            await sandbox.uploadFile(data, path);
            kept.push({ path, name: ref.name });
          } catch (e) {
            // The download or the sandbox write threw: journaled (and so in Sentry), the person sees the skip.
            log.warn(`attachments: ${ref.name} skipped — ${e instanceof Error ? e.message : String(e)}`);
            skipped.push({ name: ref.name, reason: 'download failed' });
          }
        }
      }
      return { preamble: attachmentPreamble(kept, skipped, warnings), skipped };
    },
    // The sandbox is awake: the turn that filled the outbox has just ended on it.
    collectOutbox: (turnId: string) => collectOutbox((c) => sandbox.exec(c), turnId, { scrub: opts.scrubSecrets !== false, root: handleFilesRoot(sandbox) }),
    filesRoot: () => handleFilesRoot(sandbox),
    // Both CLIs work in the same project memory directory. Only the raw sessions differ.
    mirrorMemory: async (message: string) => {
      const exec = (c: string) => sandbox.exec(c, { timeout: MIRROR_EXEC_TIMEOUT_S });
      return mirrorMemory(
        exec,
        memoryRepoDir(opts.slug),
        // A host project's auto memory is its machine user's, where that user's settings put it for the session's
        // directory (OpenSpec host-driver; memory.ts hostMemoryDir): read into the journal as a backup — never written
        // back — and shown only to who may drive the project. Asked at every mirror: a settings edit applies at once.
        host ? await hostMemoryDirOn(exec, handleHome(sandbox), cwd) : memoryDir(projectCwd(cfg, opts.slug, opts.repos)),
        message,
        // Each repository's CLAUDE.md on its default branch, for the tidy's "changed instructions" finding (company-brain D9).
        Object.fromEntries(opts.repos.map((r) => [`${repoName(r)}/CLAUDE.md`, repoCheckout(cfg, opts.slug, r)])),
      );
    },
    memoryReads: () => session?.memoryReads() ?? [],
    // The host driver runs on the machine user's own history and never exports it.
    ...(host ? {} : { mirrorTranscript: async () => {
      const id = session?.sessionId();
      if (!id || !isSessionId(id)) return undefined;
      try {
        const exec = (c: string) => sandbox.exec(c, { timeout: MIRROR_EXEC_TIMEOUT_S });
        const outcome = codex
          ? await mirrorCodexTranscript(exec, opts.slug, id)
          : await mirrorTranscript(exec, hostTranscriptPath(opts.slug, id), sandboxTranscriptPath(cwd, id));
        await pruneTranscripts(opts.slug, new Date());
        return outcome;
      } catch (e) {
        log.warn(`session journal ${opts.slug}: transcript ${id} not copied — ${e instanceof Error ? e.message : String(e)}`);
        return undefined;
      }
    } }),
    ask: async (
      prompt: string,
      onStep?: (step: string) => void,
      signal?: AbortSignal,
      onQuestion?: OnQuestion,
      onLongRunning?: () => void,
      uuid?: string,
    ): Promise<string> => {
      let s = await ensureSession();
      if (codex) {
        // Claude loads the index natively. Give Codex the same starting point and
        // refresh it when a peer changes it without repeating it on every turn.
        const index = memoryExcerpt(await readSnapshotFile(memoryRepoDir(opts.slug), 'MEMORY.md').catch(() => null));
        if (index && index !== lastIndex) prompt = index + prompt;
        lastIndex = index;
      }
      let r = await s.send(prompt, onStep, signal, onQuestion, onLongRunning, uuid);
      // Retry ONLY if the process died before the turn produced any output (started ===
      // false) — re-sending a turn that already ran tools could double-apply (duplicate
      // commits/PRs). A turn that began mutating is surfaced as an error instead.
      // A Codex turn the model refused (a usage limit, a stale login) ends `failed` with nothing done and a live process:
      // only a process that ended is reopened and the message sent again, and the old one is deleted first.
      if (r.status === 'error' && !r.started && !signal?.aborted && (!codex || s.isDead())) {
        if (codex) await s.close();
        session = undefined;
        s = await ensureSession();
        r = await s.send(prompt, onStep, signal, onQuestion, onLongRunning, uuid);
      }
      if (s.sessionId()) sessionId = s.sessionId(); // track from init/result (covers forks)
      lastUsage = r.usage; // recorded even for canceled/errored turns — tokens were burned

      if (r.status === 'canceled') throw new Error('canceled');
      if (r.status === 'timeout') throw new Error('timed out (no result within the time limit)');
      if (r.status === 'busy') throw new Error('the session is busy with another turn — try again');
      if (r.status === 'error' || r.isError) {
        const base = r.resultText?.trim() || 'claude error';
        throw new Error(
          r.started
            ? `${base}\n(the turn was interrupted mid-execution — check the repo state before resending)`
            : base,
        );
      }
      return r.resultText.trim() || '(no output)';
    },
    adoptInflight: async (onStep?: (step: string) => void, onLongRunning?: () => void, uuid?: string, signal?: AbortSignal) => {
      const s = await ensureSession(); // reattach (attach path) — parses the snapshot
      const r = await s.adoptInflight(onStep, signal, onLongRunning, uuid);
      if (s.sessionId()) sessionId = s.sessionId();
      lastUsage = r.usage;
      const ok = r.status === 'ok' && !r.isError;
      return { ok, status: r.status, text: r.resultText.trim() || '(no output)' };
    },
    lastUsage: () => lastUsage,
    hasLedger: () => session?.hasLedger() ?? false,
    tagsTurns: () => codex,
    injectRefusal: () => (session ? session.injectRefusal() : 'session not open'),
    backgroundTasks: () => session?.backgroundTasks() ?? [],
    idleState: () => session?.idleState() ?? { background: 0, injected: 0, selfTurn: false },
    processEnded: (notice) => endStoppedSession(session, idleNotify, notice),
    pendingTurnTakenUp: () => session?.pendingTurnTakenUp() ?? false,
    inject: (text, o) => (session ? session.inject(text, o) : Promise.resolve({ kind: 'refused', reason: 'session not open' } as InjectOutcome)),
    recoverInjected: async (o) => (await ensureSession()).recoverInjected(o),
  };
}
