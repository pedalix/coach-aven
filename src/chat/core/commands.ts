// The /aven command router and its subcommand handlers (status, access, schedule, routines,
// memory, prompt, review, autofix, and the default private-answer path) —
// platform-neutral: a chat driver normalizes the typed command (ChatCommand) and every reply
// goes back through it. Moved verbatim from the Slack command handler (OpenSpec
// chat-driver-interface, PR 3); the heavy lifting lives in the turn engine, the pollers'
// fire* helpers, and the memory/journal modules.

import { DEFAULT_INTERVAL_MIN, statusLine } from '../../sources/sync.js';
import { sourcesViews } from '../../sources/daemonclient.js';
import { localDate } from '../../routineguard.js';
import type { Config } from '../../config.js';
import type { Store } from '../../state.js';
import { projectOwnerTeam, resolveBySlug, teamProjects, type ProjectConfig, type RegistryRef } from '../../projects.js';
import { splitTeam, normalizeTenant } from '../../teamkeys.js';
import { keyFor } from '../surfaces.js';
import type { ChatDriverName } from '../drivers.js';
import { statusQuotaLine } from '../../ratelimit.js';
import { effectiveAccess, mayDrive, isAdmin, deniedText, parseUsersCmd, applyUsersCmd, usersListText } from '../../access.js';
import type { TurnEngine } from '../../turn.js';
import type { Channels } from '../../channels.js';
import { ROUTINE_TZ, type Pollers } from '../../pollers.js';
import { parseSchedule, parseScheduleCommand, groupRoutinesBySlug } from '../../schedule.js';
import { parseTopics } from '../../format.js';
import { resolvePr } from '../../pr.js';
import { parseEffort, type ReviewEffort } from '../../prompts.js';
import { createDriver, handleHome } from '../../driver.js';
import { projectCwd } from '../../project.js';
import { memoryDir, memoryFilePath } from '../../memory.js';
import { hostCwd, isHostProject } from '../../hostproject.js';
import { snapshotLog, memoryRepoDir, readSnapshotFile } from '../../memjournal.js';
import { lastPassText } from '../../housekeeping.js';
import { countOpenPRs, getPrMeta, ciStatusForSha, listReviews } from '../../github.js';
import { projectGitHub } from '../../githubaccess.js';
import { githubRepos } from '../../repohost.js';
import { activeGrants, grantListText, parseGrantCmd } from '../../grants.js';
import { CMD, MAX_SLACK_TEXT, info, errText, shortRepo, notConfiguredText } from '../slack/blocks.js';
import type { Actor, ChatCommand, ChatDriver } from '../driver.js';
import type { PrivateView, ProjectStatus, StatusReport } from '../views.js';
import { applyOperatorsCmd, isOperatorNow, operatorsListText, parseOperatorsCmd, parseSettingCmd } from '../../operators.js';
import { createOperate, type Operate } from './operate.js';
import { chatRules, isRulesVerb, type RulesChat } from './rulescommands.js';
import { orgCommand } from '../../org/chat.js';
import { personOf } from '../../ruletable.js';
import { chatChange, isChangeVerb, type ChangesChat } from './changecommands.js';
import { log } from '../../log.js';

const THINKING = ':hourglass_flowing_sand: thinking…';

export interface CommandDeps {
  cfg: Config;
  store: Store;
  reg: RegistryRef;
  engine: TurnEngine;
  channels: Channels;
  pollers: Pick<Pollers, 'fireRoutine' | 'runHousekeeping' | 'fireReview' | 'endGrant'>;
  // The home tenant id (resolved at boot). Every subcommand scopes to the CALLING
  // workspace's project subset; operator commands (reload, usage) are home-only.
  homeTeamId?: string;
  // The surface these commands arrive on (undefined = the default surface; its keys keep today's shapes).
  // Records a command creates (routines, watches, review settings) carry it, so their deliveries return there.
  surface?: ChatDriverName;
  // Who, on the home tenant, is an operator: may run the operator verbs and manage access.
  // Absent (Slack): everyone in the home workspace, as always. Teams sets it from
  // TEAMS_OPERATORS — the one tenant is "home" there, and a client's whole tenant must not
  // hold the operator keys.
  isOperator?: (user: string | undefined) => boolean;
  // The config's operator names as written (Teams ids, the web's e-mails), for `/aven operators`: shown to
  // operators, and counted by the rule that the last operator cannot be removed. Absent (Slack) = none.
  configuredOperators?: readonly string[];
  // The operator's actions, shared with the interactions' controls (operate.ts). Absent → built from these deps.
  operate?: Operate;
  // `/aven home` → the driver's Home surface for the caller. Slack has the App Home tab and
  // leaves this unset (the verb stays a question to the agent, as today); Teams has no tab, so
  // the Home card is posted into the 1:1 chat on demand.
  home?: (who: Actor & { user: string }, d: ChatDriver) => Promise<void>;
  // After `/aven reload` swapped the registry: what else changed (agent messaging re-reads its
  // peers and the acceptance of open tasks), in words — appended to the reply when there is any.
  onReload?: () => string[];
  // `/aven asks` (agent-messaging D17): the operators' audit of tasks between agents. The verb
  // exists only while `enabled()` (a project has a `messaging` block, or HUB_URL is set) —
  // elsewhere `/aven asks …` stays a question to the agent.
  asks?: { enabled(): boolean; list(): string; transcript(taskId: string): string; cancel(taskId: string, by: string): string };
  // `/aven allow|revoke|rules` (OpenSpec session-authority): the node's authority, built with RULES=1 only. Absent,
  // the three verbs take today's road — a question to the agent.
  rules?: RulesChat;
  // `/aven plug|unplug|undo|add` (OpenSpec chat-write-path D8): built only where the installation lets the bot write its
  // configuration (CONFIG_WRITES in force). Absent, the four verbs take today's road — a question to the agent.
  changes?: ChangesChat;
}

// Read a file from a project's Claude Code auto-memory dir (the sandbox copy). By default
// we do NOT wake a stopped sandbox — this box can't run the whole fleet warm, so forcing a
// start just to read can fail under resource pressure (and it's slow). `wake` (only set by
// `/aven memory live`) opts into starting it. `filePath` is already sanitized. A failed wake or
// read is logged with the driver's own words (ssh's, docker's) and the user gets a friendly message.
export async function readMemory(
  cfg: Config,
  project: ProjectConfig,
  filePath: string,
  wake: boolean,
): Promise<string> {
  const driver = createDriver(cfg, project.driver);
  const name = `${cfg.sandbox.namePrefix}${project.slug}`;
  let sandbox = await driver.getSandbox(name);
  if (!sandbox) throw new Error('No sandbox for this project yet — nothing remembered.');
  if (!sandbox.started) {
    if (!wake) {
      throw new Error(
        `💤 The *${project.slug}* sandbox is asleep, so I can't read its live memory right now. ` +
          `Use \`${CMD} memory live\` to wake it, or just @-mention me — after the next turn ` +
          `\`${CMD} memory\` serves the host's copy without waking it.`,
      );
    }
    try {
      // The sandbox exists (checked above), so ensure = wake it, not create.
      sandbox = await driver.ensureSandbox(name, project.slug, project.sandbox);
    } catch (e) {
      log.error(`readMemory start ${name}: ${e instanceof Error ? e.message : String(e)}`);
      throw new Error(`Couldn't wake the *${project.slug}* sandbox just now — try again in a moment.`);
    }
  }
  // A host project's memory is under its machine user's home, for its working directory (OpenSpec host-driver): the
  // same file name (MEMORY.md or a checked topic) in the directory only the handle can name.
  if (isHostProject(project)) {
    const home = handleHome(sandbox);
    filePath = `'${memoryDir(hostCwd(project.hostDir, home), home)}/${filePath.split('/').pop()}'`;
  }
  let r;
  try {
    r = await sandbox.exec(`cat ${filePath} 2>/dev/null || true`);
  } catch (e) {
    log.error(`readMemory exec ${name}: ${e instanceof Error ? e.message : String(e)}`);
    throw new Error(`Couldn't read memory from the *${project.slug}* sandbox just now — try again in a moment.`);
  }
  const out = (r.result ?? '').trim().slice(0, MAX_SLACK_TEXT);
  if (!out) throw new Error('Nothing remembered yet for this project.');
  return out;
}

/** `/aven status`'s sources line: local sync state, or the project's daemon's (and whether it answers). */
function sourcesStatus(p: ProjectConfig, intervalMin: number): string {
  const now = new Date();
  const v = sourcesViews.view(p, localDate(ROUTINE_TZ, now));
  if (!p.sources?.daemon) return statusLine(v.sync, intervalMin, now, ROUTINE_TZ);
  if (!v.reachable) return `sources: daemon ${p.sources.daemon.url} not answering${v.unreachableSince ? ` since ${v.unreachableSince.slice(11, 16)}Z` : ''}${v.error ? ` (${v.error})` : ''}`;
  return `${statusLine(v.sync, intervalMin, now, ROUTINE_TZ)} (daemon)`;
}

export function createCommands(deps: CommandDeps) {
  const { cfg, store, reg, engine, channels, pollers, homeTeamId, isOperator, home, surface } = deps;
  const operate = deps.operate ?? createOperate({ cfg, store, reg, pollers, ...(homeTeamId ? { homeTeamId } : {}), ...(surface ? { surface } : {}), ...(isOperator ? { isOperator } : {}), ...(deps.configuredOperators ? { configuredOperators: deps.configuredOperators } : {}), ...(deps.onReload ? { onReload: deps.onReload } : {}) });

  // Gather a live snapshot for `/aven status`, scoped to ONE tenant (tid: undefined =
  // home): its projects, its sessions/turns (a shared slug must not reveal the other
  // tenant's activity), its routine counts. Every external call is best-effort so a
  // single failing dependency degrades to a ⚠️ rather than erroring the whole command.
  async function collectStatus(tid: string | undefined, myProjects: ProjectConfig[]): Promise<StatusReport> {
    const activeBySlug = new Map<string, number>();
    for (const key of engine.activeKeys()) {
      if (splitTeam(key).tenantId !== tid) continue; // other tenants' turns are invisible here
      const slug = engine.slugForKey(key);
      if (slug) activeBySlug.set(slug, (activeBySlug.get(slug) ?? 0) + 1);
    }
    const sessionsBySlug = new Map<string, number>();
    for (const c of store.allChats()) {
      if (c.teamId !== tid) continue;
      sessionsBySlug.set(c.slug, (sessionsBySlug.get(c.slug) ?? 0) + 1);
    }

    let states = new Map<string, string>();
    let sandboxesOk = true;
    try {
      // One listing per driver kind in use (per-project `driver`, else SANDBOX_DRIVER: today
      // only ssh-docker), merged. A listing that cannot answer throws — an unreachable host
      // or a stopped Docker daemon — and degrades to the ⚠️ flag with every project's sandbox
      // "unknown", never to "not created" (OpenSpec retire-daytona-driver D4). The journal gets
      // the reason (the listing's stderr tail); the user only needs the flag.
      const kinds = new Set(myProjects.map((p) => p.driver ?? cfg.sandboxDriver));
      for (const kind of kinds) {
        for (const [n, s] of await createDriver(cfg, kind).listStates()) states.set(n, s);
      }
    } catch (e) {
      log.warn(`/aven status: the sandbox listing failed: ${e instanceof Error ? e.message : String(e)}`);
      sandboxesOk = false;
    }

    const prCounts = await Promise.all(
      // GitHub repos only (bitbucket-repos): a Bitbucket-only project has no PR count, and asks GitHub nothing.
      // Each through its own GitHub credential (project-github-auth); one the bot lost reads as unknown, like a failure.
      myProjects.map((p) =>
        githubRepos(p.repos).length
          ? Promise.resolve()
              .then(() => countOpenPRs(projectGitHub(cfg, p.githubAuth), githubRepos(p.repos)))
              .catch(() => undefined)
          : Promise.resolve(undefined),
      ),
    );
    const githubOk = prCounts.some((n) => n !== undefined);

    // Routine counts per project for the status line.
    const jobsBySlug = new Map<string, { jobs: number }>();
    for (const r of store.listRoutines()) {
      if (r.teamId !== tid) continue;
      const c = jobsBySlug.get(r.slug) ?? { jobs: 0 };
      c.jobs++;
      jobsBySlug.set(r.slug, c);
    }

    const projects: ProjectStatus[] = myProjects.map((p, i) => ({
      slug: p.slug,
      repos: p.repos.length,
      state: sandboxesOk ? states.get(`${cfg.sandbox.namePrefix}${p.slug}`) : 'unknown',
      sessions: sessionsBySlug.get(p.slug) ?? 0,
      active: activeBySlug.get(p.slug) ?? 0,
      openPRs: prCounts[i],
      jobs: jobsBySlug.get(p.slug)?.jobs ?? 0,
      ...(p.sources
        ? { sources: sourcesStatus(p, p.sources.intervalMinutes ?? DEFAULT_INTERVAL_MIN) }
        : {}),
    }));
    return {
      projects,
      turnsInFlight: engine.runningCount(),
      sandboxesOk,
      githubOk,
      claudeQuota: tid === undefined ? statusQuotaLine(engine.quotaTracked?.() !== false, engine.claudeQuota()) : undefined,
    };
  }

  // ── /aven access → show what this channel's project exposes (repos + MCP) ────
  async function handleAccess(
    d: ChatDriver,
    channelId: string,
    tenant: string | undefined,
    myProjects: ProjectConfig[],
  ): Promise<PrivateView> {
    const { project } = await channels.pickProject(d, channelId, '', tenant);
    if (!project) {
      return {
        kind: 'text',
        text: `:information_source: This channel isn't bound to a project. Use a \`${channels.prefixFor(tenant)}<slug>\` channel, or ask in one of: ${myProjects.map((p) => p.slug).join(', ')}.`,
      };
    }
    return { kind: 'access', project };
  }

  // ── /aven schedule → create a read-only report job bound to this channel ─────
  // Returns an ephemeral payload (text + optional blocks). The project is resolved from
  // the channel binding only (not the text), so a job can't be created in an unbound chat.
  async function handleSchedule(
    d: ChatDriver,
    channelId: string,
    userId: string,
    cmdText: string,
    tenant: string | undefined,
    tid: string | undefined,
    myProjects: ProjectConfig[],
  ): Promise<PrivateView> {
    const usage =
      `Usage: \`${CMD} schedule <when> | <what to report>\` (read-only digest) or ` +
      `\`${CMD} schedule task <when> | <what to do>\` (may edit/commit per the project's instructions)\n` +
      '`<when>` = `daily 9:00`, `weekdays 9:00`, `weekly mon 9:00`, or `cron 0 9 * * 1-5`' +
      ` (times in ${ROUTINE_TZ}).`;
    const parsed = parseScheduleCommand(cmdText.slice('schedule'.length));
    if ('error' in parsed) return { kind: 'text', text: `:information_source: ${usage}` };
    const { kind, when, prompt } = parsed;

    const sched = parseSchedule(when);
    if ('error' in sched) return { kind: 'text', text: `:x: ${sched.error}` };

    const { project } = await channels.pickProject(d, channelId, '', tenant);
    if (!project) {
      return {
        kind: 'text',
        text: ':x: Schedule a job from a project channel (e.g. `' + `${channels.prefixFor(tenant)}${myProjects[0]?.slug ?? 'my-project'}` + '`).',
      };
    }
    const rec = store.addRoutine({
      slug: project.slug,
      teamId: tid,
      ...(surface ? { surface } : {}),
      channel: channelId,
      cron: sched.cron,
      tz: ROUTINE_TZ,
      spec: sched.spec,
      prompt,
      enabled: true,
      createdBy: userId,
      ...(kind === 'task' ? { kind: 'task' as const } : {}),
    });
    return {
      kind: 'text',
      text:
        `:white_check_mark: Scheduled *${rec.id}* — \`${rec.spec}\` (${ROUTINE_TZ}) for *${project.slug}*. ` +
        (kind === 'task'
          ? `I'll run it as a task — it may edit and commit as the project's instructions say, and posts one summary here.`
          : `I'll post the digest here. Read-only — I won't change code or open PRs.`) +
        `\n_Manage:_ \`${CMD} routines\``,
    };
  }

  // ── /aven routines [on|off|rm <id>] → list/manage this channel's report jobs ──
  function handleRoutines(channelId: string, cmdText: string, tid: string | undefined): PrivateView {
    const args = cmdText.split(/\s+/).slice(1); // drop the "routines" verb
    const sub = args[0]?.toLowerCase();
    if (!sub) {
      // Channel AND tenant filtered: in a Slack Connect shared channel the other side's
      // routines must not be listed (channel ids are shared across the Connect boundary).
      const here = store.listRoutines({ channel: channelId }).filter((r) => r.teamId === tid);
      return { kind: 'routines', routines: here };
    }
    if (sub === 'all') {
      // Workspace-wide view: every job across the CALLING tenant's projects, grouped by
      // project (works from any of its channels) — never the fleet's.
      const mine = store.listRoutines().filter((r) => r.teamId === tid);
      return { kind: 'allRoutines', groups: groupRoutinesBySlug(mine) };
    }
    const id = args[1];
    if (!id) return { kind: 'text', text: `:information_source: Usage: \`${CMD} routines all | run|on|off|rm <id>\`` };
    const r = store.getRoutine(id);
    // Ownership = channel AND tenant: a Connect-channel neighbor must not toggle/rm
    // the other tenant's job even though the channel id matches.
    if (!r || r.channel !== channelId || r.teamId !== tid) return { kind: 'text', text: `:x: No job \`${id}\` in this channel.` };
    if (sub === 'off') {
      store.patchRoutine(id, { enabled: false });
      return { kind: 'text', text: `:white_check_mark: Paused *${id}*.` };
    }
    if (sub === 'on') {
      store.patchRoutine(id, { enabled: true });
      return { kind: 'text', text: `:white_check_mark: Resumed *${id}*.` };
    }
    if (sub === 'rm' || sub === 'remove' || sub === 'delete') {
      store.deleteRoutine(id);
      return { kind: 'text', text: `:white_check_mark: Deleted *${id}*.` };
    }
    return { kind: 'text', text: `:information_source: Usage: \`${CMD} routines all | run|on|off|rm <id>\`` };
  }

  // ── /aven housekeeping [now] → the sandbox janitor (OpenSpec nightly-housekeeping) ──
  // It runs by itself at night for every project, so there is nothing to switch: the bare verb shows the last
  // pass, `now` (in the command handler, through the pollers) runs one, and the former `on`/`off` get one line.
  function handleHousekeeping(slug: string | undefined, cmdText: string): PrivateView {
    if (!slug) return { kind: 'text', text: `:x: Use \`${CMD} housekeeping\` from a project channel.` };
    const sub = cmdText.split(/\s+/)[1]?.toLowerCase();
    if (sub === 'on' || sub === 'off') {
      return { kind: 'text', text: `:information_source: Housekeeping needs no switch: it runs by itself at night for every project that had a turn since its last pass. \`${CMD} housekeeping\` shows the last pass, \`${CMD} housekeeping now\` runs one.` };
    }
    return { kind: 'text', text: lastPassText(slug, store.getProjectSettings(slug).housekeeping, CMD) };
  }

  // ── /aven grant [<capability> [<duration>|off]] → temporary project grants (OpenSpec project-grants) ──
  // Listing is a read surface; granting and ending are operator verbs (the `/aven reload` check), so a client
  // workspace never widens the App's tokens. The start is posted to this channel (the private reply alone would leave
  // the rest of it unaware); an early end and the end at its time both go through the pollers' end path, which posts
  // where the grant was made.
  async function handleGrant(
    d: ChatDriver,
    cmd: ChatCommand,
    cmdText: string,
    tenant: string | undefined,
    tid: string | undefined,
    operator: boolean,
    myProjects: ProjectConfig[],
  ): Promise<PrivateView> {
    const parsed = parseGrantCmd(cmdText.slice('grant'.length), CMD);
    if (parsed.action === 'error') return { kind: 'text', text: `:x: ${parsed.message}` };
    const { project } = await channels.pickProject(d, cmd.conv, '', tenant);
    if (!project) {
      return {
        kind: 'text',
        text: ':x: Use `' + CMD + ' grant` from a project channel (e.g. `' + `${channels.prefixFor(tenant)}${myProjects[0]?.slug ?? 'my-project'}` + '`).',
      };
    }
    const now = Date.now();
    if (parsed.action === 'list') return { kind: 'text', text: grantListText(project.slug, activeGrants(store.listGrants(), project.slug, now), ROUTINE_TZ) };
    if (!operator) return { kind: 'text', text: ':lock: Granting is operator-only.' };
    if (parsed.action === 'off') return { kind: 'text', text: await operate.endGrant(project, parsed.capability, cmd.actor.user) };
    return { kind: 'text', text: await operate.grant(d, project, parsed.capability, parsed.ms, cmd.actor.user, cmd.conv, tid) };
  }

  // ── /aven → private answer in the user's DM (per project) ───────────────────
  async function run(cmd: ChatCommand, d: ChatDriver): Promise<void> {
    // Every reply is private to the caller; `replace` rewrites the previous private reply.
    const say = (v: PrivateView | string, replace?: boolean) =>
      d.reply(cmd, typeof v === 'string' ? { kind: 'text', text: v } : v, replace === undefined ? undefined : { replace });

    // The calling tenant's scope: `tenant` is the raw id, `tid` the storage-normalized
    // one (undefined = home), `myProjects` the subset every branch below resolves within.
    const tenant = cmd.actor.tenant;
    const tid = normalizeTenant(tenant, homeTeamId);
    const myProjects = teamProjects(reg.current, tenant, homeTeamId);
    const isHome = tid === undefined;
    // OPERATOR_CONTROLS: the config's operators and the list kept in chat (operators.ts); off → the earlier rule.
    const opCtx = operate.ctx(tenant);
    const operator = isOperatorNow(opCtx, cmd.actor.user);
    // guardTeam (the ack-capable half of the tenant gate): an installed-but-unmapped
    // workspace gets one clear ephemeral instead of Slack's dispatch timeout.
    // FAIL CLOSED when home is unresolved (first OAuth boot, empty store): teamProjects
    // would otherwise treat EVERY caller as home and hand a stranger the whole fleet.
    if (!homeTeamId || (!isHome && myProjects.length === 0)) {
      await say(notConfiguredText());
      return;
    }

    const cmdText = cmd.text.trim();
    const verb = cmdText.split(/\s+/)[0]?.toLowerCase();

    // `/aven allow|revoke|rules` (session-authority 4.3, 4.4; rulescommands.ts): with RULES=1 only. Who may is the
    // node's authority's to decide, not the drive gate's; the answer, a refusal included, is the caller's alone.
    if (deps.rules && isRulesVerb(verb)) {
      const project = verb === 'rules' ? (await channels.pickProject(d, cmd.conv, '', tenant)).project : undefined;
      const caller = { user: cmd.actor.user, ...(tenant ? { tenant } : {}), home: homeTeamId, ...(project ? { project: project.slug } : {}) };
      await say(chatRules(verb, cmdText.slice(verb.length), caller, deps.rules, { tz: ROUTINE_TZ, cmd: CMD }).text);
      return;
    }

    // `/aven login|logout <org>` (organisation-membership D9, D13; src/org/chat.ts), only where the node holds an
    // organisation, and the one sentence `/aven org …` gets in a chat. Who someone is at their organisation's provider
    // is theirs to prove, whether or not this workspace lets them drive; every answer is the caller's alone. A
    // sign-in is answered twice: its address, then, within ten minutes, how it ended.
    if (deps.rules?.orgs) {
      const person = personOf(deps.rules.surface, tenant, cmd.actor.user, homeTeamId);
      if (await orgCommand(cmdText, person, deps.rules.orgs, say, { tz: ROUTINE_TZ, cmd: CMD })) return;
    }

    // `/aven plug|unplug|undo|add` (chat-write-path 4.1, 4.8; changecommands.ts): with CONFIG_WRITES in force only. Made
    // at once for somebody the node's rules let make it, else refused with who can (proposal-inbox: only a project's
    // agent proposes); the answer is the typist's alone. As for the rules' verbs, who may is the authority's to decide,
    // not the drive gate's.
    if (deps.changes && isChangeVerb(verb)) {
      const { project } = await channels.pickProject(d, cmd.conv, '', tenant);
      const conversation = keyFor(surface, tenant, homeTeamId, `cmd:${cmd.actor.user}:${project?.slug ?? ''}`);
      const caller = { user: cmd.actor.user, ...(tenant ? { tenant } : {}), home: homeTeamId, ...(project ? { project: project.slug } : {}), conversation };
      await say(await chatChange(cmdText, caller, deps.changes));
      return;
    }

    // ── actor gate (slice 4 §7.3) ────────────────────────────────────────────
    // Who inside this (served) workspace may DRIVE the agent. Viewers keep the read
    // surfaces below; everything that runs turns or mutates settings needs clearance.
    const access = effectiveAccess(
      tenant ? store.getTeamAccess(tenant) : undefined,
      isHome,
      tenant ? store.installerOf(tenant) : undefined,
    );
    const canDrive = mayDrive(access, cmd.actor.user);

    // `/aven users` → view/manage this workspace's access policy. Listing is open to
    // everyone (transparency beats guessing why you're denied); mutations are admin-only
    // (home: any home-workspace user; client team: its admins, seeded with the installer).
    if (verb === 'users') {
      const parsed = parseUsersCmd(cmdText.slice(verb.length).trim());
      if (parsed.action === 'list') {
        await say(usersListText(access, isHome, isOperator ? 'the installation’s operators' : undefined));
        return;
      }
      if (parsed.action === 'error') {
        await say(parsed.message);
        return;
      }
      if (!isAdmin(access, cmd.actor.user, operator)) {
        await say('🔒 Only this workspace’s admins can change agent access.');
        return;
      }
      if (!tenant) {
        await say(errText(new Error('no tenant id on this command')));
        return;
      }
      const applied = applyUsersCmd(access, parsed);
      if ('error' in applied) {
        await say(`⚠️ ${applied.error}`);
        return;
      }
      store.setTeamAccess(tenant, applied.next);
      await say(applied.note);
      return;
    }

    // Read-only surfaces stay open to viewers; everything else needs drive clearance.
    const VIEWER_VERBS = new Set(['status', 'usage', 'users', 'access', 'memory', 'prompt', 'home', 'grant', ...(cfg.operatorControls ? ['operators', 'model', 'effort'] : [])]);
    if (!canDrive && !VIEWER_VERBS.has(verb ?? '')) {
      await say(deniedText(access));
      return;
    }

    // `/aven home` → the Home surface where the platform has no tab of its own (Teams).
    if (verb === 'home' && home) {
      await home(cmd.actor, d);
      return;
    }

    // `/aven status` → a live ops snapshot (sandboxes, sessions, in-flight turns, PRs).
    // Reserved keyword, intercepted before project resolution so it works in ANY channel;
    // scoped to the calling workspace's projects and activity.
    if (verb === 'status') {
      await say(':bar_chart: Gathering status…');
      try {
        const report = await collectStatus(tid, myProjects);
        await say({ kind: 'statusReport', report }, true);
      } catch (err) {
        await say(errText(err), true);
      }
      return;
    }

    // `/aven usage [days]` → token/cost/turn attribution per project/workspace over the
    // last N days (default 30, max 90). OPERATOR data (fleet-wide costs) → home-only.
    if (verb === 'usage') {
      if (!operator) {
        await say(':lock: Usage reporting is operator-only.');
        return;
      }
      const days = Math.min(90, Math.max(1, Math.floor(Number(cmdText.split(/\s+/)[1])) || 30));
      try {
        await say(engine.usageReport(days));
      } catch (err) {
        await say(errText(err));
      }
      return;
    }

    // `/aven asks [<task id> | cancel <task id>]` → the tasks between agents (agent-messaging D17):
    // every tenant, both directions, held first. Operators of the home workspace only.
    if (verb === 'asks' && deps.asks?.enabled()) {
      if (!operator) {
        await say(':lock: `/aven asks` is for operators.');
        return;
      }
      const [, sub, arg] = cmdText.trim().split(/\s+/);
      try {
        if (!sub) await say(deps.asks.list());
        else if (sub === 'cancel') await say(arg ? deps.asks.cancel(arg, cmd.actor.user ?? 'an operator') : `Usage: \`${CMD} asks cancel <task id>\``);
        else await say(deps.asks.transcript(sub));
      } catch (err) {
        await say(errText(err));
      }
      return;
    }

    // `/aven reload` → re-read projects.config.json + projects.d/*.md and swap the live
    // registry (see docs/runtime-config.md "Hot-reload"). No restart: everything holds the
    // RegistryRef and reads `.current` per use. Scope honesty: prompts/MCP are baked into a
    // session at openChat, so running conversations keep their current setup until their
    // persistent claude process ends — new sessions pick up the new config immediately.
    // A parse/validation failure leaves the old registry in place.
    if (verb === 'reload') {
      // Swaps the GLOBAL registry — strictly an operator action, never a client team's.
      if (!operator) {
        await say(':lock: Config reload is operator-only.');
        return;
      }
      await say(operate.reload(tenant, cmd.actor.user)); // who asked is kept with the loaded configuration (agent-inventory)
      return;
    }

    // `/aven operators [add|remove @person]` → who may run the operator verbs (OpenSpec operator-controls). Operators
    // only, listing included: the list names people and the config's own values.
    if (verb === 'operators' && cfg.operatorControls) {
      if (!operator) {
        await say(':lock: `' + CMD + ' operators` is for operators.');
        return;
      }
      const parsed = parseOperatorsCmd(cmdText.slice(verb.length), CMD);
      const names = deps.configuredOperators ?? [];
      if (parsed.action === 'list') {
        await say(operatorsListText({ ...opCtx, configuredNames: names }, CMD));
        return;
      }
      if (parsed.action === 'error') {
        await say(parsed.message);
        return;
      }
      if (!cmd.actor.user) {
        await say(errText(new Error('no user id on this command')));
        return;
      }
      const applied = applyOperatorsCmd({ ...opCtx, configuredCount: names.length }, parsed, cmd.actor.user, new Date());
      if ('error' in applied) {
        await say(`⚠️ ${applied.error}`);
        return;
      }
      store.setOperators(applied.next);
      log.info(`operators: ${parsed.action} ${parsed.userId} by ${cmd.actor.user} → ${applied.next.length} listed`);
      await say(applied.note);
      return;
    }

    // `/aven model|effort [<value>|default]` → what a NEW session of this channel's project starts with (OpenSpec
    // operator-controls D3). Reading is open to viewers, like `/aven grant`; changing is the operators'.
    if ((verb === 'model' || verb === 'effort') && cfg.operatorControls) {
      // A value neither agent accepts is refused at once, as it always was — before any project is looked up.
      const anyAgent = parseSettingCmd(verb, cmdText.slice(verb.length), CMD);
      if (anyAgent.action === 'error' && parseSettingCmd(verb, cmdText.slice(verb.length), CMD, 'codex').action === 'error') {
        await say(`:x: ${anyAgent.message}`);
        return;
      }
      const { project } = await channels.pickProject(d, cmd.conv, '', tenant);
      if (!project) {
        await say(':x: Use `' + CMD + ' ' + verb + '` from a project channel (e.g. `' + `${channels.prefixFor(tenant)}${myProjects[0]?.slug ?? 'my-project'}` + '`).');
        return;
      }
      // The names accepted are those of the project's agent (Claude Code's, or Codex's).
      const parsed = parseSettingCmd(verb, cmdText.slice(verb.length), CMD, project.agent);
      if (parsed.action === 'error') {
        await say(`:x: ${parsed.message}`);
        return;
      }
      if (parsed.action === 'show') {
        await say(operate.showSetting(verb, project.slug));
        return;
      }
      if (!operator || !cmd.actor.user) {
        await say(`:lock: Changing a project's ${verb} is operator-only.`);
        return;
      }
      await say(operate.setSetting(verb, project.slug, parsed.action === 'set' ? parsed.value : undefined, cmd.actor.user));
      return;
    }

    // `/aven grant …` → temporary project grants; listing for viewers, the rest for operators (handleGrant).
    if (verb === 'grant') {
      await say(await handleGrant(d, cmd, cmdText, tenant, tid, operator, myProjects));
      return;
    }

    // `/aven access` → what this channel's project gives me (repos + MCP tools).
    if (verb === 'access') {
      await say(await handleAccess(d, cmd.conv, tenant, myProjects));
      return;
    }

    // `/aven schedule <when> | <prompt>` → create a read-only report job in this channel.
    if (verb === 'schedule') {
      await say(await handleSchedule(d, cmd.conv, cmd.actor.user, cmdText, tenant, tid, myProjects));
      return;
    }
    // `/aven routines [run|on|off|rm <id>]` → list/manage this channel's report jobs.
    if (verb === 'routines') {
      const rargs = cmdText.split(/\s+/).slice(1);
      if (rargs[0]?.toLowerCase() === 'run') {
        // Fire a job on demand (testing / "run the digest now") — goes through the pollers,
        // so it's handled here rather than in the pure handleRoutines.
        const id = rargs[1];
        const r = id ? store.getRoutine(id) : undefined;
        // Channel AND tenant ownership — see handleRoutines; also keeps the firing
        // workspace (this command's) aligned with the routine's own tenant key.
        if (!r || r.channel !== cmd.conv || r.teamId !== tid) {
          await say(`:x: No job \`${id ?? ''}\` in this channel.`);
          return;
        }
        const ok = pollers.fireRoutine(d, r);
        await say(ok ? `:rocket: Running *${r.id}* now…` : `:hourglass_flowing_sand: *${r.id}* is already running.`);
        return;
      }
      await say(handleRoutines(cmd.conv, cmdText, tid));
      return;
    }
    // `/aven housekeeping [now]` → the sandbox janitor (docs/housekeeping.md): the last pass, or run one.
    if (verb === 'housekeeping' || verb === 'hk') {
      const { project } = await channels.pickProject(d, cmd.conv, '', tenant);
      const sub = cmdText.split(/\s+/)[1]?.toLowerCase();
      if (sub === 'now' && project) {
        const ok = pollers.runHousekeeping(project);
        await say(ok
            ? ':broom: Housekeeping running… (silent — check `' + CMD + ' housekeeping` for the summary)'
            : ':hourglass_flowing_sand: A turn is in flight for this project — try again shortly.');
        return;
      }
      await say(handleHousekeeping(project?.slug, cmdText));
      return;
    }

    // `/aven memory [topic|log|live]` → read the agent's learned memory (read-only, private).
    // Default reads the journaled host snapshot (no sandbox wake); `live` forces the sandbox's
    // current state, `log` shows the snapshot history. (`/aven prompt` shows the deliberate layer.)
    if (verb === 'memory') {
      const { project, error } = await channels.pickProject(d, cmd.conv, '', tenant);
      if (error || !project) {
        await say(info(error ?? 'No project bound to this channel.'));
        return;
      }
      // A host project's memory is the machine user's own Claude Code memory (OpenSpec host-driver): the bot keeps a
      // copy in its journal, and shows it only to a person who may drive the project.
      const hostDenied = isHostProject(project) && engine.hostRefusal(keyFor(surface, tenant, homeTeamId, `cmd:${cmd.actor.user}:${project.slug}`), project, cmd.actor.user);
      if (hostDenied) {
        await say(`🔒 ${hostDenied}`);
        return;
      }
      const args = cmdText.split(/\s+/);
      const sub = args[1]?.toLowerCase();

      if (sub === 'log') {
        try {
          const lines = await snapshotLog(memoryRepoDir(project.slug));
          const body = lines.length
            ? lines.map((l) => `• ${l}`).join('\n')
            : '_No snapshots yet — memory is journaled after each turn that changes it._';
          await say(`*Memory journal — ${project.slug}*\n${body}`.slice(0, MAX_SLACK_TEXT));
        } catch (err) {
          await say(errText(err));
        }
        return;
      }

      const liveRead = sub === 'live';
      const topic = liveRead ? args[2] : args[1];
      const file = memoryFilePath(projectCwd(cfg, project.slug, project.repos), topic);
      if (!file) {
        await say(':x: Invalid topic name (use letters, digits, `_` or `-`).');
        return;
      }
      const fileName = file.split('/').pop() as string;

      // Render: the index (no topic) gets a drill-down button per topic file it links; a
      // specific topic is just text. `note` is an optional footer (e.g. the snapshot caveat).
      const deliver = async (content: string, note: string) => {
        const topics = topic ? [] : parseTopics(content);
        if (topics.length) await say({ kind: 'memoryIndex', slug: project.slug, markdown: content, note, topics }, true);
        else await say({ kind: 'markdown', markdown: content, note }, true);
      };

      // Prefer the journaled host copy (no sandbox wake) unless `live` was requested.
      if (!liveRead) {
        try {
          const snap = await readSnapshotFile(memoryRepoDir(project.slug), fileName);
          if (snap) {
            await deliver(snap, `\n\n_(the host's copy from the last turn — \`${CMD} memory live\` for the sandbox's current state)_`);
            return;
          }
        } catch {
          /* no journal yet → fall through to the live read */
        }
      }

      await say(':brain: Reading memory…');
      try {
        await deliver(await readMemory(cfg, project, file, liveRead), '');
      } catch (err) {
        await say(errText(err), true);
      }
      return;
    }

    // `/aven prompt` → show this project's system prompt (the deliberate layer). Read-only;
    // editing it from Slack is a separate runtime-config feature (see docs/runtime-config.md).
    if (verb === 'prompt') {
      const { project, error } = await channels.pickProject(d, cmd.conv, '', tenant);
      if (error || !project) {
        await say(info(error ?? 'No project bound to this channel.'));
        return;
      }
      const body = project.systemPrompt?.trim()
        ? project.systemPrompt.trim()
        : "_No project-specific prompt set — the orchestrator base prompt and each repo's CLAUDE.md still apply._";
      await say({ kind: 'markdown', title: `System prompt — ${project.slug}`, markdown: body });
      return;
    }

    // `/aven review <PR url|#num>` → on-demand, read-only PR review. The PR's repo picks
    // the project, so this works in DMs and any channel (not just a project-bound one).
    if (verb === 'review') {
      const arg = cmdText.slice('review'.length).trim();

      // `/aven review auto [on|off]` → per-project auto-review toggle (channel-bound).
      // OWNER-team only: settings are slug-keyed (one auto-review per project fleet-wide),
      // so a non-owner tenant flipping them would hijack where the owner's reviews post.
      if (arg.split(/\s+/)[0]?.toLowerCase() === 'auto') {
        const { project, error } = await channels.pickProject(d, cmd.conv, '', tenant);
        if (error || !project) {
          await say(info(error ?? 'Run `review auto` in a project channel.'));
          return;
        }
        const owner = projectOwnerTeam(reg.current, project.slug, homeTeamId);
        if (normalizeTenant(owner, homeTeamId) !== tid) {
          await say(`:lock: Auto-review for *${project.slug}* is managed by the project's owner workspace.`);
          return;
        }
        const words = arg.split(/\s+/);
        const onoff = words[1]?.toLowerCase();
        if (onoff === 'on') {
          store.patchProjectSettings(project.slug, {
            autoReview: true,
            autoReviewSince: new Date().toISOString(),
            autoReviewChannel: cmd.conv,
            autoReviewTeam: tid,
            ...(surface ? { autoReviewSurface: surface } : {}),
            autoReviewEffort: parseEffort(words[2]) ?? 'med',
          });
          const eff = store.getProjectSettings(project.slug).autoReviewEffort;
          await say(`:white_check_mark: Auto-review *ON* (${eff}) for *${project.slug}* — I'll review new (non-bot) PRs here as they open.`);
        } else if (onoff === 'off') {
          store.patchProjectSettings(project.slug, { autoReview: false });
          await say(`:white_check_mark: Auto-review *OFF* for *${project.slug}*.`);
        } else {
          const s = store.getProjectSettings(project.slug);
          await say(`Auto-review for *${project.slug}*: ${s.autoReview ? `:large_green_circle: ON (${s.autoReviewEffort ?? 'med'})` : ':white_circle: OFF'}. Toggle: \`${CMD} review auto on|off [low|med|high]\`.`);
        }
        return;
      }

      if (!arg) {
        await say(`:information_source: Usage: \`${CMD} review <PR url or #number> [low|med|high]\` (or \`${CMD} review auto on|off\`)`);
        return;
      }
      // An optional trailing low|med|high token sets the effort; the rest is the PR ref.
      const tokens = arg.split(/\s+/);
      const effort: ReviewEffort = parseEffort(tokens[tokens.length - 1]) ?? 'med';
      const refText = parseEffort(tokens[tokens.length - 1]) ? tokens.slice(0, -1).join(' ') : arg;
      // Resolve the PR ref within the CALLING tenant's projects only — a client team
      // can't review (or even probe) another tenant's repos.
      const channelSlug = (await channels.pickProject(d, cmd.conv, '', tenant)).project?.slug;
      const t = resolvePr(refText, myProjects, channelSlug);
      if ('error' in t) {
        await say(`:x: ${t.error}`);
        return;
      }
      const project = resolveBySlug({ projects: myProjects }, t.slug);
      if (!project) {
        await say(`:x: Unknown project ${t.slug}.`);
        return;
      }
      const fired = pollers.fireReview(d, project, t.repo, t.number, cmd.conv, effort, tid, surface);
      await say(fired
          ? `:eyes: Reviewing ${shortRepo(t.repo)}#${t.number} (${effort})…`
          : `:hourglass_flowing_sand: Already reviewing ${shortRepo(t.repo)}#${t.number}.`);
      return;
    }

    // `/aven autofix <PR>` → watch a PR's CI + reviews and ping here with a Fix button.
    //   `/aven autofix off <PR>` unsubscribes; `/aven autofix list` lists this channel's.
    if (verb === 'autofix') {
      const arg = cmdText.slice('autofix'.length).trim();
      const first = arg.split(/\s+/)[0]?.toLowerCase();

      if (first === 'list') {
        // Channel AND tenant filtered — a Connect-channel neighbor's watches stay invisible.
        const ws = store.listPrWatches({ channel: cmd.conv }).filter((w) => w.teamId === tid);
        const body = ws.length
          ? ws.map((w) => `• *${shortRepo(w.repo)}#${w.number}*`).join('\n')
          : `_No PRs watched here._ Subscribe: \`${CMD} autofix <PR url or #number>\``;
        await say(`*Watched PRs*\n${body}`);
        return;
      }

      const channelSlug = (await channels.pickProject(d, cmd.conv, '', tenant)).project?.slug;
      const refText = first === 'off' ? arg.slice('off'.length).trim() : arg;
      if (!refText) {
        await say(`:information_source: Usage: \`${CMD} autofix <PR url or #number>\` (\`off <PR>\`, \`list\`)`);
        return;
      }
      const t = resolvePr(refText, myProjects, channelSlug);
      if ('error' in t) {
        await say(`:x: ${t.error}`);
        return;
      }
      // Tenant-prefixed store key: two teams watching the same PR of a shared repo keep
      // independent subscriptions (a bare field would last-write-win).
      const watchKey = keyFor(surface, tenant, homeTeamId, `${t.repo}#${t.number}`);

      if (first === 'off') {
        const removed = store.deletePrWatch(watchKey);
        await say(removed ? `:white_check_mark: Stopped watching ${shortRepo(t.repo)}#${t.number}.` : `:information_source: Not watching ${shortRepo(t.repo)}#${t.number}.`);
        return;
      }

      // Subscribe: baseline the cursors off the PR's current CI + reviews so only changes ping — read with the owning
      // project's GitHub credential (project-github-auth), as the autofix poller will.
      const gh = projectGitHub(cfg, myProjects.find((p) => p.slug === t.slug)?.githubAuth);
      const meta = await getPrMeta(gh, t.repo, t.number);
      if (!meta) {
        await say(`:x: Couldn't read ${shortRepo(t.repo)}#${t.number} — check the number.`);
        return;
      }
      if (meta.state === 'closed') {
        await say(`:information_source: ${shortRepo(t.repo)}#${t.number} is already ${meta.merged ? 'merged' : 'closed'}.`);
        return;
      }
      const ci = await ciStatusForSha(gh, t.repo, meta.headSha);
      const reviews = await listReviews(gh, t.repo, t.number);
      store.setPrWatch(watchKey, {
        ...(surface ? { surface } : {}),
        repo: t.repo,
        number: t.number,
        slug: t.slug,
        teamId: tid,
        channel: cmd.conv,
        createdBy: cmd.actor.user,
        createdAt: new Date().toISOString(),
        lastCiSha: meta.headSha,
        lastCiConclusion: ci,
        lastReviewId: reviews.reduce((m, r) => Math.max(m, r.id), 0),
      });
      await say(`:eye: Watching *${shortRepo(t.repo)}#${t.number}* — I'll ping here on CI failures or new reviews, with a *Fix* button. (CI now: ${ci})`);
      return;
    }

    const { project, question, error } = await channels.pickProject(d, cmd.conv, cmd.text, tenant);
    if (error) {
      await say(info(error));
      return;
    }
    if (!question) {
      await say(`Ask me something: \`${CMD} <your question>\``);
      return;
    }
    const key = keyFor(surface, tenant, homeTeamId, `cmd:${cmd.actor.user}:${project!.slug}`);
    const dm = await d.openDirect(cmd.actor.user); // undefined: no im:write — private fallback below

    if (dm) {
      await say(':envelope_with_arrow: Answering you in DM…');
      await engine.liveTurn(d, dm, undefined, undefined, key, project!, question);
      return;
    }
    // Fallback: a private answer right here in the conversation (the driver renders it as
    // text — see the Slack driver's 'markdown' view).
    await say(THINKING);
    try {
      const answer = await engine.runAsk(key, project!, question);
      await say({ kind: 'markdown', markdown: answer }, true);
    } catch (err) {
      await say(errText(err), true);
    }
  }

  return { run };
}
