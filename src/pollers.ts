// The bot's background work: the routine scheduler (reports, tasks), the nightly memory tidy, the auto-review
// and autofix PR pollers, the ticket pollers (one per tracker, src/trackers/) and the sources poller (per-project
// mail/chat/calendar pulls, docs/sources.md) — plus the fire*
// helpers they share with the /aven command router (run a routine/review on demand).
// Socket Mode has no webhooks, so GitHub and tracker state is polled.

import { mkdirSync, watch } from 'node:fs';
import { consumeRunRequests, controlDir } from './control.js';
import type { Config } from './config.js';
import type { Store, RoutineRecord } from './state.js';
import { resolveBySlug, projectOwnerTeam, teamProjects, type ProjectConfig, type RegistryRef } from './projects.js';
import { normalizeTenant } from './teamkeys.js';
import { keyFor } from './chat/surfaces.js';
import type { ChatDriverName } from './chat/drivers.js';
import type { TurnEngine } from './turn.js';
import type { ChatDriver, DriverFor, DriverRef } from './chat/driver.js';
import type { Channels } from './channels.js';
import {
  routineGuard,
  plannedFires,
  routinePrompt,
  emptySkipDecision,
  fireLabel,
  fireNote,
  firePatch,
  localDate,
  skipPatch,
  type SourceFreshness,
  settlePatch,
  MANUAL_FIRE,
  type Fire,
  type RoutineOutcome,
  type SettleInfo,
} from './routineguard.js';
import { prsToReview, autofixEvents } from './pr.js';
import { reviewPrompt, routineFraming, investigationPrompt, type ReviewEffort } from './prompts.js';
import { trackersOf } from './trackers/index.js';
import { dueTickets, headerExtras, type Ticket, type Tracker } from './trackers/tracker.js';
import { listOpenPRs, getPrMeta, ciStatusForSha, listReviews, gitIdentityOf } from './github.js';
import { projectGitHub, type ProjectGitHubAuth } from './githubaccess.js';
import { createDriver, type SandboxDriver } from './driver.js';
import { isHostProject } from './hostproject.js';
import type { SandboxDriverKind } from './config.js';
import { STREAM_HARD_MAX_MS, STREAM_MAX_MS } from './claudeSession.js';
import { resolveSandboxOptions } from './sandboxopts.js';
import { candidateList, createIdleSweep, housekeepingSandboxStep, idleStopPlan, monoNow, sandboxActivity, SWEEP_EVERY_MS } from './idlestop.js';
import { projectCwd, reapWorktrees, repoCheckout } from './project.js';
import { housekeepingScript, lastTurnBySlug, parseHousekeepingReport, passDue, pruneThreshold, serialRounds } from './housekeeping.js';
import { cliUpgradeNotice, cliPinDrift, fetchCliDistTags } from './cliversion.js';
import { nightlyTidy } from './brain/night.js';
import type { TicketState } from './brain/tickets.js';
import { tidyDay } from './brain/tidy.js';
import { memoryDir } from './memory.js';
import { nowParts } from './schedule.js';
import { UsageLog } from './metering.js';
import { routineLabel, startRoutineTurn } from './routinerun.js';
import { endNotice, expiredGrants, type GrantRecord } from './grants.js';
import { shortRepo, alertOps } from './chat/slack/blocks.js';
import { log } from './log.js';
import { captureError } from './sentry.js';
import path from 'node:path';
import { FactStore } from './facts.js';
import { authCheck, configuredKinds, pullProject } from './sources/run.js';
import { authCheckDue, createSourcesTicker, type SourcesSyncState } from './sources/sync.js';
import { sourcesViews } from './sources/daemonclient.js';
import { acquireLock, describeLock } from './sources/lock.js';
import { replicaDir } from './sources/paths.js';
// The bot's GitHub login (the PRs it opens), so the auto-review skips its own: read at each use, after
// the PR listing has resolved a token and with it the identity (gitidentity.ts).
import { githubRepos } from './repohost.js';

// Timezone the cron schedules are evaluated in. Set AVEN_TZ (IANA, e.g. Europe/Zurich)
// in the runtime .env for local times; defaults to UTC.
export const ROUTINE_TZ = process.env.AVEN_TZ || 'UTC';

// How often the PR pollers check (Socket Mode → poll, no webhooks).
const AUTO_REVIEW_POLL_MS = 180_000; // 3 min
const AUTOFIX_POLL_MS = 120_000; // 2 min
const TICKET_POLL_MS = 120_000; // 2 min — ticket investigations
const RETAG_WINDOW_MS = 24 * 3_600_000; // how far back a tag set again is looked for: longer than a bot is ever down
const CLI_PIN_POLL_MS = 24 * 3_600_000; // daily — is the Claude Code pin behind npm stable?
const SOURCES_POLL_MS = 60_000; // 1 min tick; each project's own interval/backoff decides (sources/sync.ts)
/** SOURCES_DAEMON=1: a sources daemon on this host ingests every project; the bot pulls and builds none (OpenSpec sources-daemon). */
const sourcesDaemonOn = process.env.SOURCES_DAEMON === '1';

export interface Pollers {
  startAll(): void;
  // End the project grants whose time has passed (OpenSpec project-grants): the minute sweep's body, exposed for
  // the recorded tests. Resolves to how many it ended.
  endExpiredGrants(now?: number): Promise<number>;
  // End one grant now — the sweep and `/aven grant … off` (`by` = who ended it). The notice goes where the grant was
  // made, with that record's tenant and surface, whichever surface `off` was typed on. False when the stored record
  // is no longer this one (ended meanwhile, or granted again).
  endGrant(g: GrantRecord, by?: string): Promise<boolean>;
  // `fire` says why this fire happens (scheduled/late/retry — the scheduler's business); the
  // command and CLI paths leave it out and get a manual run.
  fireRoutine(chat: ChatDriver, r: RoutineRecord, fire?: Fire): boolean;
  // `/aven housekeeping now` (OpenSpec nightly-housekeeping): start one pass; false while a turn or a pass runs.
  runHousekeeping(project: ProjectConfig): boolean;
  fireReview(
    chat: ChatDriver,
    project: ProjectConfig,
    repo: string,
    number: number,
    channel: string,
    effort?: ReviewEffort,
    tenant?: string,
    surface?: ChatDriverName,
  ): boolean;
  // A post no conversation started (a hook's answer, OpenSpec hooks): the project's default surface — `channel` there
  // when given, else the project's channel — plus a copy per `deliverTo` surface. Resolves to how many posts went out.
  deliver(project: ProjectConfig, title: string, markdown: string, channel?: string): Promise<number>;
}

/** What the pollers need from an installation with several chat surfaces (multi-driver-installation). */
export interface PollerSurfaces {
  /** The channel directory of a surface; undefined for one the installation does not run. */
  channelsFor?: (surface: ChatDriverName) => Channels | undefined;
  /** The default surface's name: a `deliverTo` entry naming it is the default, not an extra delivery. */
  defaultSurface?: ChatDriverName;
}

// Pollers are per-tenant since slice 2: every stored record (routine, watch, settings,
// investigation) carries its owning tenant, and each fire resolves THAT tenant's chat
// driver via `driverFor` — a tenant with no live installation is logged and skipped,
// never silently posted to with the home credentials. `home()` late-binds the home tenant id
// (needed for the owner-team rule on shared projects).
export function createPollers(
  cfg: Config,
  store: Store,
  reg: RegistryRef,
  driverFor: DriverFor,
  engine: TurnEngine,
  channels: Channels,
  home: () => string | undefined,
  surfaces: PollerSurfaces = {},
): Pollers {
  // Surfaces (multi-driver-installation): a record's own surface, as `undefined` when it is the default
  // (the key shapes of a single-driver installation), and where a project's conversation-less
  // deliveries go — its default surface first, then every surface `deliverTo` names.
  const asSurface = (s: string | undefined): ChatDriverName | undefined => (s && s !== surfaces.defaultSurface ? (s as ChatDriverName) : undefined);
  const deliverySurfaces = (project: ProjectConfig): (ChatDriverName | undefined)[] => {
    const out: (ChatDriverName | undefined)[] = [undefined];
    for (const d of project.deliverTo ?? []) if (!out.includes(asSurface(d))) out.push(asSurface(d));
    return out;
  };
  const channelsOf = (s: ChatDriverName | undefined): Channels | undefined => (s === undefined ? channels : surfaces.channelsFor?.(s));
  // Resolve a tenant's driver, or undefined with a log line (the per-record skip rule).
  // A record's driver: its surface (absent = default) and tenant (absent = home).
  const refOf = (r: { teamId?: string; surface?: string }): DriverRef => ({ ...(r.surface ? { surface: r.surface as DriverRef['surface'] } : {}), ...(r.teamId ? { tenantId: r.teamId } : {}) });
  const driverOrSkip = (ref: DriverRef, what: string): ChatDriver | undefined => {
    try {
      return driverFor(ref);
    } catch (e) {
      log.warn(`${what}: ${e instanceof Error ? e.message : String(e)} — skipped`);
      return undefined;
    }
  };

  // Does the record's tenant STILL have this project? Removing a tenant from the
  // workspaces block must stop its scheduled work too (an installation outlives a
  // revocation) — a live token alone is not authorization.
  const tenantHasProject = (tenantId: string | undefined, slug: string): boolean =>
    teamProjects(reg.current, tenantId ?? home(), home()).some((p) => p.slug === slug);
  // The idle stop's setting (OpenSpec sandbox-idle-stop), read once: the sweep (startIdleStop) and
  // housekeeping's wake of an asleep sandbox both run only while it is on.
  const idleStop = idleStopPlan(cfg.sandbox.autoStopMinutes);
  // An error that escapes a poller tick is unexpected (the GitHub helpers degrade quietly on
  // their own), so it means a real bug or a systemic outage — log it AND raise a Sentry issue
  // rather than swallowing it. Used for both the first tick and every interval tick so a broken
  // poller never fails silently.
  const pollFail = (poller: string) => (e: unknown) => {
    log.error(`${poller} poll: ${e instanceof Error ? e.message : String(e)}`);
    captureError(e, { subsystem: 'poller', poller });
  };

  // A rejected fire-and-forget liveTurn (a turn that failed OUTSIDE doTurn's own try/catch —
  // rare, since doTurn renders its errors via errText) should raise a Sentry issue, not just
  // log. Mirrors pollFail; `context` identifies the turn (routine id, PR, ticket).
  const turnFail = (context: string) => (e: unknown) => {
    log.error(`${context}: ${e instanceof Error ? e.message : String(e)}`);
    captureError(e, { subsystem: 'turn', context });
  };

  // Scheduled report jobs: dedupe a routine to one fire per matched wall-clock minute
  // (overlapping ticks / a quick restart shouldn't double-post). Maps routine id → the
  // "month-day hh:mm" it last fired on.
  const firedThisMinute = new Map<string, string>();

  // Fire one routine now. A report posts a read-only digest turn (a task: a turn that may
  // commit, per the project's instructions) via the normal turn
  // machinery. Shared by the
  // scheduler and the manual run triggers. Returns false if it can't run right now — every
  // skip is logged with its reason (the "no driver" one by driverOrSkip at the call sites).
  //
  // Routine delivery guard (ROUTINE_GUARD=1, routineguard.ts): the prompt gets the bot-rendered
  // "previous run" line, a late run / retry is labelled as such, and the run's outcome lands on
  // the routine record when the turn settles — an error rewrites the parent (routinerun.ts) and
  // may schedule the one retry the scheduler fires later. With the guard off, prompt, label,
  // stamp and engine call are the historical ones.
  const routinesInFlight = new Set<string>();
  function fireRoutine(c: ChatDriver, r: RoutineRecord, fire: Fire = MANUAL_FIRE): boolean {
    const project = resolveBySlug(reg.current, r.slug);
    if (!project) {
      log.warn(`routine ${r.id}: project ${r.slug} is no longer in the registry — skipped`);
      return false;
    }
    if (!tenantHasProject(r.teamId, r.slug)) {
      log.warn(`routine ${r.id}: tenant ${r.teamId ?? 'home'} no longer has ${r.slug} — skipped`);
      return false;
    }
    const legacyKey = keyFor(asSurface(r.surface), r.teamId, home(), `cron:${r.id}:${r.slug}`);
    if (routinesInFlight.has(r.id)) {
      log.info(`routine ${r.id} (${r.slug}): skipped — the previous run is still in flight`);
      return false; // don't stack
    }
    routinesInFlight.add(r.id);
    const now = new Date();
    const base = routineLabel(r.kind, r.prompt);
    // Empty-slot skip (ROUTINE_SKIP_EMPTY=1, routineguard.ts): nothing new in the sources since
    // the last delivered run and nothing due in the tenant ledgers → one line, no turn, no cost.
    // Every input is read here, deterministically; the decision itself is pure and tested.
    if (routineGuard.skipEmpty && fire.mode !== 'manual' && project.sources) {
      // Local files, or the project's sources daemon's last status (sources/daemonclient.ts) — an
      // unreachable daemon reads as "unreadable", so the slot fires.
      const view = sourcesViews.view(project, localDate(r.tz, now));
      const decision = emptySkipDecision(
        {
          fire,
          routine: r,
          hasSources: true,
          ...(view.rawRecords !== undefined ? { rawCount: view.rawRecords } : {}),
          ...(view.due ? { due: view.due } : {}),
          sources: sourceFreshness(view.sync, project, now),
          intervalMinutes: project.sources.intervalMinutes ?? 15,
        },
        routineGuard,
        now,
        r.tz,
      );
      if (decision.skip) {
        store.patchRoutine(r.id, skipPatch(now, fire));
        log.info(`routine ${r.id} (${r.slug}): skipped-empty — ${decision.message}`);
        c.post({ conv: r.channel }, { kind: 'text', text: `${base} — ${decision.message}` })
          .catch((e: unknown) => log.warn(`routine ${r.id} (${r.slug}): skip line not posted: ${e instanceof Error ? e.message : String(e)}`))
          .finally(() => routinesInFlight.delete(r.id));
        return true;
      }
      log.info(`routine ${r.id} (${r.slug}): not skipped — ${decision.reason}`);
    }
    // Derived from the record BEFORE the fire stamp below clears the previous run's fields.
    const prompt = routinePrompt(routineFraming(r.kind), r, fire, routineGuard, now);
    const label = fireLabel(base, fire, r.tz, now);
    store.patchRoutine(r.id, firePatch(now, fire, routineGuard));
    log.info(`routine ${r.id} (${r.slug}): fired — ${fireNote(fire, r.tz, now)}`);
    // Settle recorder (guard only). Idempotent: the engine calls it once, but the catch below
    // may also reach it for a run that died before the engine took over (parent post failed).
    let settled = false;
    const onSettle = routineGuard.enabled
      ? async (outcome: RoutineOutcome, info: SettleInfo): Promise<void> => {
          if (settled) return;
          settled = true;
          // Tasks the run sent to other agents (agent-messaging D15): a failed run that sent any is not retried.
          const startedTasks = info.key ? store.messagingTasks().out.filter((t) => t.key === info.key).length : 0;
          const { patch, note } = settlePatch(fire, outcome, { ...info, ...(startedTasks ? { startedTasks } : {}) }, new Date(), routineGuard);
          // The delivered run's fingerprint for the empty-slot skip: the replica's raw-record count now.
          if (outcome === 'ok' && routineGuard.skipEmpty && project.sources) {
            const raw = sourcesViews.view(project, localDate(r.tz, new Date())).rawRecords;
            if (raw !== undefined) patch.lastDeliveredRawCount = raw;
          }
          store.patchRoutine(r.id, patch);
          log.info(`routine ${r.id} (${r.slug}): ${note}`);
        }
      : undefined;
    // One top-level parent per run, the turn in its thread under thread:<ts> — replies there
    // continue the same (fresh-per-run) session. See routinerun.ts.
    void startRoutineTurn(
      {
        restartSession: engine.restartSession,
        liveTurn: (k, threadTs, p, prompt, onAnswer, onTurnSettle) =>
          engine.liveTurn(c, r.channel, undefined, threadTs, k, p, prompt, undefined, {
            onAnswer,
            routine: { id: r.id, label: base },
            ...(onTurnSettle ? { onSettle: onTurnSettle } : {}),
          }),
      },
      {
        postParent: async (text) => (await c.post({ conv: r.channel }, { kind: 'text', text })).id,
        updateParent: async (ts, text) => {
          await c.update({ conv: r.channel, id: ts }, { kind: 'line', text });
        },
      },
      { legacyKey, threadKey: (ts) => keyFor(asSurface(r.surface), r.teamId, home(), `thread:${ts}`), label },
      project,
      prompt,
      onSettle ? { onSettle } : undefined,
    )
      .catch(async (e: unknown) => {
        turnFail(`routine ${r.id}`)(e);
        if (onSettle) await onSettle('error', { reason: e instanceof Error ? e.message.split('\n')[0]!.slice(0, 200) : String(e) });
      })
      .finally(() => routinesInFlight.delete(r.id));
    return true;
  }

  // Per configured source kind: did its last pass succeed and how old is it (the sync state: local facts or the daemon's).
  function sourceFreshness(state: SourcesSyncState, project: ProjectConfig, now: Date): SourceFreshness[] {
    return configuredKinds(project).map((kind) => {
      const s = state.lastSummary[kind];
      const at = s ? Date.parse(s.finishedAt) : NaN;
      return { kind, ok: s?.ok ?? false, ...(Number.isFinite(at) ? { ageMinutes: (now.getTime() - at) / 60_000 } : {}) };
    });
  }

  // The nightly memory tidy (OpenSpec company-brain, design D9; src/brain/tidy.ts) — the one upkeep pass, for
  // every project, with no routine and no switch. During the tidy hour the host reads each project's lint (no
  // sandbox): nothing due → nothing starts and a stopped sandbox stays stopped; otherwise ONE memory-only turn
  // gets the night's share, the mirror runs while the sandbox is still up, and the counts for the three-run rule
  // are written (brain/night.ts). Silent: the trace is the journal commit, the log line and the usage record
  // (key `cron:tidy:<slug>`).
  const tidying = new Set<string>();
  // What the project's own trackers say about a ticket a record names (brain/tickets.ts): the first tracker
  // that serves the project, knows the id and owns the ticket for this project answers. The same reads, with
  // the same credentials and for the same tickets, as the investigation poller's — nothing new is reached.
  const ticketStateOf = (project: ProjectConfig): ((ticket: string) => Promise<TicketState>) | undefined => {
    const mine = trackersOf(cfg).filter((t) => t.serves(project));
    if (!mine.length) return undefined;
    return async (id) => {
      for (const tracker of mine) {
        const ticket = await tracker.ticket(id);
        if (ticket && tracker.owns(project, ticket)) return ticket.resolvedAt ? { resolvedAt: ticket.resolvedAt } : {};
      }
      return null;
    };
  };
  const tidyProject = (project: ProjectConfig, day: string): Promise<unknown> => {
    const ticketState = ticketStateOf(project);
    return nightlyTidy(
      {
        projectBusy: (slug) => engine.projectBusy(slug),
        fresh: (key) => engine.restartSession(key, project),
        runAsk: (key, prompt, after) => engine.runAsk(key, project, prompt, after),
        key: keyFor(undefined, undefined, home(), `cron:tidy:${project.slug}`),
        memoryDir: memoryDir(projectCwd(cfg, project.slug, project.repos)),
        tidying,
        ...(ticketState ? { ticketState } : {}),
      },
      project.slug,
      day,
    );
  };
  // One nightly pass per project (OpenSpec nightly-housekeeping D1, D5): housekeeping when the project had a turn
  // since its last pass, then the memory tidy in the same awake sandbox. A busy project is left for the next
  // minute of the hour; a failed janitor does not stop the tidy.
  async function nightPass(project: ProjectConfig, day: string, lastTurnAt: string | undefined): Promise<void> {
    // A host project (OpenSpec host-driver) has no pass: the janitor prunes Docker and pins a CLI on a sandbox — on a
    // person's own machine it would do both to theirs — and the tidy is a turn nobody spoke, which its gate refuses.
    if (isHostProject(project)) return;
    if (passDue({ lastPassAt: store.getProjectSettings(project.slug).housekeeping?.at, lastTurnAt })) {
      if ((await housekeepProject(project)) === 'busy') return;
    }
    await tidyProject(project, day);
  }
  const usage = new UsageLog();
  const TURN_LOOKBACK_MS = 62 * 24 * 60 * 60 * 1000; // two month files: a project quiet for longer has no pass anyway
  function startNightlyTidy(): void {
    // One project at a time (housekeeping.ts serialRounds): a round reads the usage log once and walks the
    // projects in order; the next minute's tick starts a new round only when this one is over.
    let round: { day: string; lastTurn: Map<string, string> } | undefined;
    const startRound = serialRounds<ProjectConfig>((project) => nightPass(project, round!.day, round!.lastTurn.get(project.slug)), pollFail('night'));
    const tick = (): void => {
      const now = new Date();
      const day = tidyDay(nowParts(ROUTINE_TZ, now));
      if (!day) return;
      const next = { day, lastTurn: lastTurnBySlug(usage.read(TURN_LOOKBACK_MS, now.getTime())) };
      const before = round;
      round = next;
      if (!startRound(reg.current.projects)) round = before;
    };
    tick();
    setInterval(tick, 60_000);
  }

  // Housekeeping: the deterministic sandbox janitor (docs/housekeeping.md) — dockerd
  // guard, threshold-gated docker prune, proactive worktree reap, the CLI pin. No LLM, silent (log +
  // the project's last-pass record). For every project, with no routine and no switch (OpenSpec
  // nightly-housekeeping): the night pass below runs it for a project that had a turn since its last
  // pass, and `/aven housekeeping now` runs one. Never over a live turn (never reap state out from
  // under one). An asleep sandbox (housekeepingSandboxStep): where the
  // bot owns the idle stop (the driver has stopSandbox — ssh-docker; OpenSpec sandbox-idle-stop
  // D13) and it is on, it is woken for the pass — the prune matters more where every container
  // shares the host's disk — and the idle sweep stops it again. With the stop off
  // (SANDBOX_AUTOSTOP_MINUTES=0) nothing would stop it again, so it is skipped — as it is on a
  // driver whose provider stops its sandboxes itself. A missing sandbox is never created here.
  // A skipped or failed pass is recorded like a finished one: it is not tried again that night.
  const housekeepingNow = new Set<string>();
  async function housekeepProject(project: ProjectConfig): Promise<'busy' | 'ran' | 'asleep' | 'failed'> {
    const slug = project.slug;
    if (isHostProject(project)) {
      store.patchProjectSettings(slug, { housekeeping: { at: new Date().toISOString(), summary: 'a host project — nothing to tidy on its machine' } });
      return 'asleep';
    }
    if (housekeepingNow.has(slug) || engine.projectBusy(slug)) return 'busy';
    housekeepingNow.add(slug);
    const done = (summary: string): void => void store.patchProjectSettings(slug, { housekeeping: { at: new Date().toISOString(), summary } });
    try {
      const driver = createDriver(cfg, project.driver);
      const name = `${cfg.sandbox.namePrefix}${slug}`;
      let sandbox = await driver.getSandbox(name);
      const step = housekeepingSandboxStep({
        exists: !!sandbox,
        started: !!sandbox?.started,
        driverStops: !!driver.stopSandbox,
        idleStopOn: idleStop.minutes > 0,
      });
      const woke = step === 'wake';
      if (woke) sandbox = await driver.ensureSandbox(name, slug, project.sandbox);
      if (!sandbox?.started) {
        done(sandbox ? 'sandbox asleep — skipped' : 'no sandbox yet — skipped');
        return 'asleep';
      }
      let reaped = 0;
      for (const repo of project.repos) {
        reaped += await reapWorktrees(sandbox, repoCheckout(cfg, slug, repo));
      }
      const pin = project.cliVersion ?? cfg.claudeCliVersion;
      const res = await sandbox.exec(housekeepingScript(pruneThreshold(), pin, resolveSandboxOptions(project.sandbox).dind), {
        timeout: 900,
      });
      const report = parseHousekeepingReport(res.result ?? '', reaped);
      const digest = woke ? `woke · ${report.digest}` : report.digest;
      done(digest);
      log.info(`housekeeping ${slug}: ${digest}`);
      // A CLI upgrade (or its failure) is fleet news, not just a digest line.
      const notice = cliUpgradeNotice(report.cli, name);
      if (notice) alertOps(notice.text, notice.level);
      if (notice?.level === 'warning') captureError(new Error(notice.text), { subsystem: 'cli-upgrade', slug });
      return 'ran';
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      log.error(`housekeeping ${slug}: ${why}`);
      done(`failed — ${why.slice(0, 160)}`);
      return 'failed';
    } finally {
      housekeepingNow.delete(slug);
    }
  }
  // `/aven housekeeping now`: false when a turn (or a pass) is running for the project.
  function runHousekeeping(project: ProjectConfig): boolean {
    if (housekeepingNow.has(project.slug) || engine.projectBusy(project.slug)) return false;
    void housekeepProject(project).catch(pollFail('housekeeping'));
    return true;
  }

  // Fire a PR review (on-demand or auto): a read-only review turn keyed per PR (standing →
  // re-review keeps context). Returns false if a review for this PR is already in flight.
  function fireReview(
    c: ChatDriver,
    project: ProjectConfig,
    repo: string,
    number: number,
    channel: string,
    effort: ReviewEffort = 'med',
    tenant?: string,
    surface?: ChatDriverName,
  ): boolean {
    const own = asSurface(surface);
    const key = keyFor(own, tenant, home(), `review:${repo}:${number}:${project.slug}`);
    if (engine.hasKey(key)) return false;
    // The review runs once, in the conversation it was asked from (or the auto-review's channel); the
    // project's other delivery surfaces get its answer posted, not a second turn (multi-driver-installation
    // D4 — "appears in the project's channel on each surface").
    const mirrors = deliverySurfaces(project).filter((s) => s !== own);
    const title = `🔍 Review of ${repo}#${number}`;
    const onAnswer = mirrors.length
      ? async (text: string) => {
          for (const s of mirrors) await mirror(s, project, tenant, title, text);
        }
      : undefined;
    // automatic: a poller's turn — an agent-messaging answer never folds into it (D11).
    void engine
      .liveTurn(c, channel, undefined, undefined, key, project, reviewPrompt(repo, number, effort), undefined, { automatic: true, ...(onAnswer ? { onAnswer } : {}) })
      .catch(turnFail(`review ${repo}#${number}`));
    return true;
  }

  // A delivery's copy on another surface of the project: that surface's driver and the project's channel
  // there; a surface without either is logged and skipped (as a tenant without a driver is). True when it was posted.
  async function mirror(surface: ChatDriverName | undefined, project: ProjectConfig, tenant: string | undefined, title: string, markdown: string): Promise<boolean> {
    const what = `${title} → ${surface ?? 'the default surface'}`;
    const d = driverOrSkip({ ...(surface ? { surface } : {}), ...(tenant ? { tenantId: tenant } : {}) }, what);
    if (!d) return false;
    const dir = channelsOf(surface);
    const conv = dir ? await dir.channelIdForSlug(d, project, tenant) : undefined;
    if (!conv) {
      log.warn(`${what}: no channel for ${project.slug} there — not delivered`);
      return false;
    }
    return d
      .post({ conv }, { kind: 'text', text: `*${title}*\n\n${markdown}` })
      .then(() => true)
      .catch((e) => {
        log.warn(`${what}: ${e instanceof Error ? e.message : String(e)}`);
        return false;
      });
  }

  // A delivery no conversation started and no turn posts itself (a hook's answer, OpenSpec hooks D8): ONE top-level
  // post on the project's default surface — in `channel` when the caller names one there, else the project's channel —
  // for the workspace that owns the project (as an investigation's), and a copy on each other delivery surface
  // (`deliverTo`), as a review's answer is mirrored. Resolves to how many posts went out. The default surface's own
  // post failing throws, so the caller can say the answer was lost; a copy's failure is logged. The default surface's
  // post is an answer view (the model writes Markdown, rendered as a turn's answer is, without a turn's controls).
  async function deliver(project: ProjectConfig, title: string, markdown: string, channel?: string): Promise<number> {
    const tenant = normalizeTenant(projectOwnerTeam(reg.current, project.slug, home()), home());
    let posted = 0;
    const d = driverOrSkip(tenant ? { tenantId: tenant } : {}, `${title} → the default surface`);
    const conv = d ? (channel ?? (await channels.channelIdForSlug(d, project, tenant))) : undefined;
    if (d && conv) {
      await d.post({ conv }, { kind: 'answer', markdown: `**${title}**\n\n${markdown}` });
      posted += 1;
    } else if (d) {
      log.warn(`${title} → the default surface: no channel for ${project.slug} there — not delivered`);
    }
    for (const s of deliverySurfaces(project).slice(1)) if (await mirror(s, project, tenant, title, markdown)) posted += 1;
    return posted;
  }

  // Scheduler: every 60s, fire any routine due this wall-clock minute (see dueRoutines).
  // Routines live in state.json, so they need no separate restart recovery.
  // Operator-requested runs (`orch routines run <id>` writes data/control/run-<id>.json):
  // fs.watch for promptness, a 5 s poll because watch events are lossy on some filesystems
  // (WSL, network mounts). Claiming is atomic in control.ts, so the two never double-fire.
  function startControlWatcher(): void {
    const dir = controlDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const drain = (): void => {
      try {
        consumeRunRequests(dir, (id) => {
          const r = store.getRoutine(id);
          if (!r) {
            log.warn(`control: run requested for unknown routine ${id} — ignored`);
            return;
          }
          const c = driverOrSkip(refOf(r), `routine ${r.id}`);
          const ok = c ? fireRoutine(c, r) : false;
          log.info(`control: routine ${id} run requested from the CLI → ${ok ? 'fired' : 'not fired (busy, disabled tenant or no client)'}`);
        });
      } catch (e) {
        pollFail('control')(e);
      }
    };
    try {
      watch(dir, () => drain());
    } catch (e) {
      log.warn(`control: fs.watch unavailable (${e instanceof Error ? e.message : String(e)}) — polling only`);
    }
    drain();
    setInterval(drain, 5_000);
  }

  // The tick's decision is plannedFires (routineguard.ts): with ROUTINE_GUARD off exactly the
  // current-minute dueRoutines; with it on also the missed slots inside the grace window (as
  // late runs — the first tick at boot is what catches a slot the bot slept through) and the
  // due retries, plus the skips to log (and stale retry records to drop).
  function startScheduler(): void {
    const tick = (): void => {
      const { fires, skips } = plannedFires(store.listRoutines(), new Date(), firedThisMinute, routineGuard);
      for (const sk of skips) {
        log.info(`routine ${sk.routine.id} (${sk.routine.slug}): skipped — ${sk.reason}`);
        if (sk.clearRetry) store.patchRoutine(sk.routine.id, { retry: undefined });
      }
      for (const f of fires) {
        if (f.key) firedThisMinute.set(f.routine.id, f.key);
        const c = driverOrSkip(refOf(f.routine), `routine ${f.routine.id}`);
        if (c) fireRoutine(c, f.routine, f);
      }
    };
    tick();
    setInterval(tick, 60_000);
  }

  // Auto-review poller: every few minutes, review new non-bot PRs in projects with
  // auto-review enabled (see prsToReview). Posts to the channel auto-review was enabled in.
  // The `since` cursor + reviewedPrs dedup live in state.json, so a restart neither
  // re-reviews the backlog nor floods.
  // A project's GitHub access (githubaccess.ts) for a poller: one whose credential the bot lost since the load is
  // skipped with a warning, not allowed to stop the tick for every other project. A watch whose project is gone from
  // the config reads with the default credential, as every watch did before.
  function githubAccessOrSkip(project: { slug: string; githubAuth?: ProjectGitHubAuth } | undefined, what: string): Config | undefined {
    try {
      return projectGitHub(cfg, project?.githubAuth);
    } catch (err) {
      log.warn(`${what} ${project?.slug}: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  }

  function startAutoReviewPoller(): void {
    const tick = async (): Promise<void> => {
      for (const project of reg.current.projects) {
        const s = store.getProjectSettings(project.slug);
        if (!s.autoReview || !s.autoReviewChannel) continue;
        // Settings are slug-keyed (one auto-review per project fleet-wide) — the enabling
        // tenant's token posts. Old records carry no team → home. A dead installation
        // skips the project rather than leaking home-token posts into a foreign channel.
        const c = driverOrSkip({ ...(asSurface(s.autoReviewSurface) ? { surface: asSurface(s.autoReviewSurface) } : {}), ...(s.autoReviewTeam ? { tenantId: s.autoReviewTeam } : {}) }, `auto-review ${project.slug}`);
        if (!c) continue;
        const reviewed = store.reviewedPrKeys();
        // The project's GitHub credential (project-github-auth): its reads, and its account as "the bot's own".
        const gh = githubAccessOrSkip(project, 'auto-review');
        if (!gh) continue;
        // GitHub repos only (bitbucket-repos): a Bitbucket repo has no pull requests the bot can see.
        for (const repo of githubRepos(project.repos)) {
          const prs = await listOpenPRs(gh, repo);
          const due = prsToReview(
            prs.map((p) => ({ repo, number: p.number, author: p.author, createdAt: p.createdAt, draft: p.draft })),
            { since: s.autoReviewSince, botLogin: gitIdentityOf(gh).login, reviewed },
          );
          for (const p of due) {
            const k = `${repo}#${p.number}`;
            store.markPrReviewed(k);
            reviewed.add(k);
            if (fireReview(c, project, repo, p.number, s.autoReviewChannel, s.autoReviewEffort ?? 'med', s.autoReviewTeam, asSurface(s.autoReviewSurface)))
              log.info(`auto-review ${k} (${project.slug})`);
          }
        }
      }
    };
    void tick().catch(pollFail('auto-review'));
    setInterval(() => void tick().catch(pollFail('auto-review')), AUTO_REVIEW_POLL_MS);
  }

  // Autofix watcher: every couple of minutes, check each subscribed PR's CI + reviews and
  // post a notification (with a "Fix" button) when something changed (see autofixEvents).
  // A merged/closed PR auto-unsubscribes. Tier 1: notify + one-click fix, never auto-push.
  function startAutofixPoller(): void {
    const tick = async (): Promise<void> => {
      for (const w of store.listPrWatches()) {
        // The store key carries the surface and tenant prefixes (keyFor) — recompute it the same way
        // the subscribe path did, so patch/delete hit the right record.
        const key = keyFor(asSurface(w.surface), w.teamId, home(), `${w.repo}#${w.number}`);
        if (!tenantHasProject(w.teamId, w.slug)) continue; // revoked tenant — stay silent
        const c = driverOrSkip(refOf(w), `autofix ${w.repo}#${w.number}`);
        if (!c) continue;
        const gh = githubAccessOrSkip(reg.current.projects.find((p) => p.slug === w.slug), 'autofix');
        if (!gh) continue;
        const meta = await getPrMeta(gh, w.repo, w.number);
        if (!meta) continue; // transient read failure — try again next tick
        if (meta.state === 'closed') {
          store.deletePrWatch(key);
          await c
            .post({ conv: w.channel }, { kind: 'text', text: `:checkered_flag: ${shortRepo(w.repo)}#${w.number} ${meta.merged ? 'merged' : 'closed'} — stopped watching.` })
            .catch(() => {});
          continue;
        }
        const ci = await ciStatusForSha(gh, w.repo, meta.headSha);
        const reviews = await listReviews(gh, w.repo, w.number);
        const { notes, next } = autofixEvents(w, { sha: meta.headSha, conclusion: ci }, reviews, gitIdentityOf(gh).login);
        store.patchPrWatch(key, next);
        if (notes.length) {
          await c.post({ conv: w.channel }, { kind: 'autofixNotice', watch: w, notes }).catch(() => {});
        }
      }
    };
    void tick().catch(pollFail('autofix'));
    setInterval(() => void tick().catch(pollFail('autofix')), AUTOFIX_POLL_MS);
  }

  // Ticket ids with an investigation being fired right now. The durable dedup is the
  // state.json seen-set (marked by the poller on success), but that's marked only AFTER this
  // returns; this in-memory guard covers the gap so an overlapping poller tick (one running
  // longer than the interval) can't start a second investigation for the same ticket. Added
  // before the first await, cleared in finally.
  const investigating = new Set<string>();
  // Fire a ticket investigation (a tag on the ticket asked for it). A read-only turn keyed
  // per ticket, posted as a thread under a compact header in the project's `aven-<slug>`
  // channel. Awaits channel resolution + the ticket's comments, then hands off to the normal
  // turn machinery. Returns false if it can't even start (channel unknown, or already
  // investigating) so the poller leaves the ticket unseen and retries next tick.
  async function fireInvestigation(project: ProjectConfig, tracker: Tracker, ticket: Ticket): Promise<boolean> {
    if (investigating.has(ticket.id)) return false; // an overlapping tick is already firing this ticket
    investigating.add(ticket.id);
    try {
      // Owner-team dispatch: a shared project's investigations land in ONE workspace —
      // the first tenant listing the slug (projectOwnerTeam). teamId normalizes to
      // undefined for home (the store convention).
      const owner = projectOwnerTeam(reg.current, project.slug, home());
      const teamId = normalizeTenant(owner, home());
      // The investigation thread lives on ONE surface — the project's default, or the first of its delivery
      // surfaces with a driver and a channel (the ticket dialogs belong to that thread; a copy elsewhere
      // would not open them). Changed from the spec's "every surface named" for that reason.
      let chat: ChatDriver | undefined;
      let channel: string | undefined;
      let surface: ChatDriverName | undefined;
      for (const s of deliverySurfaces(project)) {
        const d = driverOrSkip({ ...(s ? { surface: s } : {}), ...(teamId ? { tenantId: teamId } : {}) }, `${tracker.name} ${ticket.id}`);
        if (!d) continue;
        const dir = channelsOf(s);
        const ch = dir ? await dir.channelIdForSlug(d, project, teamId) : undefined;
        if (!ch) continue;
        chat = d;
        channel = ch;
        surface = s;
        break;
      }
      if (!chat || !channel) {
        log.error(`${tracker.name} ${ticket.id}: channel ${channels.prefixFor(teamId)}${project.slug} not found on any delivery surface — create it and invite the bot`);
        return false;
      }
      const comments = await tracker.comments(ticket.id);
      // Keep the comment dates (day precision) — the agent needs the chronology to tell a
      // stale workaround from the latest report.
      const commentsText = comments
        .map((c) => `[${c.author || 'unknown'}${c.createdAt ? `, ${c.createdAt.slice(0, 10)}` : ''}] ${c.text}`)
        .join('\n\n');
      // Ticket file attachments (screenshots/PDFs) — downloaded into the sandbox for the agent to
      // Read, with the tracker's own token. None on any failure; the investigation still proceeds.
      const files = await tracker.attachments(ticket.id);
      const attachments = files.refs.length ? files : undefined;
      const mentions = tracker.ping.map((u) => `<@${u}>`).join(' ');
      // Who flagged the ticket may decide the answer's language (trackers/youtrack.ts); unknown → the ticket's own.
      const flagger = await tracker.flaggedBy(ticket.id);
      const flaggedBy = flagger?.name;
      const prompt = investigationPrompt({ ...ticket, comments: commentsText }, mentions, {
        tracker: tracker.title,
        audience: tracker.audience,
        flaggedBy,
        replyLanguage: flagger?.replyLanguage,
      });
      // Post a compact header FIRST, then run the whole investigation as a reply under it, so
      // each ticket is one tidy line in the channel with the live status + findings collapsed in
      // its own thread (unlike the other pollers, which post top-level).
      const ticketUrl = ticket.url;
      const extras = headerExtras(ticket, Date.now());
      let rootTs: string | undefined;
      try {
        const root = await chat.post({ conv: channel }, { kind: 'ticketHeader', ticket, url: ticketUrl, extras });
        rootTs = root.id;
      } catch (e) {
        log.error(`${tracker.name} ${ticket.id}: header post failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      // Ticket card as the thread's first reply — description, fields, links, files — so the
      // thread is self-contained. Best-effort: a card failure must not sink the investigation.
      if (rootTs) {
        try {
          await chat.post(
            { conv: channel, thread: rootTs },
            { kind: 'ticketCard', ticket, url: ticketUrl, attachmentNames: files.refs.map((a) => a.name), flaggedBy },
          );
        } catch (e) {
          log.error(`${tracker.name} ${ticket.id}: card post failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      // Key the turn like a normal channel thread (`thread:<rootTs>`) instead of a one-shot: that
      // single choice makes the thread CONTINUABLE — a later reply in it resumes THIS Claude
      // session (the bot "owns" the thread via store.getChat) — and gives the finished answer its
      // follow-up buttons (answerBlocks attaches them only for `thread:` keys). Falls
      // back to a ticket-scoped key + top-level post if the header couldn't be sent (no rootTs).
      const key = keyFor(surface, teamId, home(), rootTs ? `thread:${rootTs}` : `${tracker.name}:${ticket.id}:${project.slug}`);
      // Persist the investigation BEFORE dispatch so the ticket→thread link and the dedup
      // survive an immediate crash; stamp finishedAt when the turn settles. `rootTs` ties the
      // ticket to `thread:<rootTs>` → chats → the Claude session.
      store.recordInvestigation(ticket.id, { tracker: tracker.name, slug: project.slug, teamId, ...(surface ? { surface } : {}), channel, rootTs, startedAt: new Date().toISOString() });
      void engine.liveTurn(chat, channel, undefined, rootTs, key, project, prompt, attachments, { automatic: true }) // a poller's turn (D11)
        .catch(turnFail(`${tracker.name} ${ticket.id}`))
        .finally(() => store.finishInvestigation(ticket.id));
      return true;
    } finally {
      investigating.delete(ticket.id);
    }
  }

  // Ticket poller: every couple of minutes, ask each tracker the installation has credentials for (trackers/) which
  // tickets carry the trigger tag, and start a read-only investigation in the project that owns each — once each time the
  // tag is set (the records in state.json survive restarts). One loop per tracker: one that fails never holds up another.
  function startTicketPollers(): void {
    for (const tracker of trackersOf(cfg)) {
      const tick = async (): Promise<void> => {
        // Nothing to route to → don't even hit the API (the common pre-mapping state).
        const mapped = reg.current.projects.filter((p) => tracker.serves(p));
        if (!mapped.length) return;
        const tickets = await tracker.flagged();
        if (!tickets.length) return;
        const investigated = store.investigatedTickets();
        const known = tickets.filter((t) => investigated.has(t.id));
        // A history that cannot be read is reported, and holds up no ticket that is new.
        const taggedAt = known.length
          ? await tracker.taggedSince(known, new Date(Date.now() - RETAG_WINDOW_MS)).catch((e: unknown) => {
              pollFail(tracker.name)(e);
              return new Map<string, string>();
            })
          : new Map<string, string>();
        for (const project of mapped) {
          for (const t of dueTickets(tickets, { investigated, taggedAt, owns: (x) => tracker.owns(project, x) })) {
            if (await fireInvestigation(project, tracker, t)) {
              investigated.set(t.id, new Date().toISOString()); // the record is stored; keep this tick's copy current
              log.info(`${tracker.name} investigate ${t.id} (${project.slug})`);
            }
          }
        }
      };
      void tick().catch(pollFail(tracker.name));
      setInterval(() => void tick().catch(pollFail(tracker.name)), TICKET_POLL_MS);
    }
  }

  // Daily: is the Claude Code PIN itself stale against npm's `stable` dist-tag (cliversion.ts)?
  // The sandboxes converge to the pin on their own; this is the nudge to move the pin. One
  // alert per distinct message — a stale pin nags once, not every morning.
  let lastPinDriftAlert: string | undefined;
  function startCliPinCheck(): void {
    const tick = async (): Promise<void> => {
      const tags = await fetchCliDistTags();
      const drift = cliPinDrift(cfg.claudeCliVersion, tags?.stable);
      if (!drift) lastPinDriftAlert = undefined;
      else if (drift !== lastPinDriftAlert) {
        lastPinDriftAlert = drift;
        alertOps(drift, 'warning');
      }
    };
    setTimeout(() => void tick().catch(pollFail('cli-pin')), 60_000);
    setInterval(() => void tick().catch(pollFail('cli-pin')), CLI_PIN_POLL_MS);
  }

  // Sources poller: every minute ask sync.ts which projects are due (per-project interval,
  // doubling backoff on failure, 2-hourly probes of kinds awaiting re-auth) and run
  // pull → store build → replica for them, one project at a time. State is the `sources_sync`
  // facts predicate, so a restart neither re-pulls early nor forgets a dead grant. Pulls never
  // touch the sandbox: they run on this host with tokens the sandbox must not see, and the
  // replica swap is an atomic rename, so an in-flight turn is unaffected (docs/sources.md).
  //
  // Not here (OpenSpec sources-daemon): a project with `sources.daemon` — its data lives with that
  // daemon — and every project when SOURCES_DAEMON=1 (a daemon on this host ingests). Before a pass
  // the bot takes the project's data lock, so a daemon started by mistake beside it refuses to run,
  // and a project a live daemon holds is skipped (logged once).
  const facts = new FactStore();
  const lockSkipLogged = new Set<string>();
  const ingestedHere = (p: ProjectConfig): boolean => !!p.sources && !p.sources.daemon && !sourcesDaemonOn;
  function startSourcesPoller(): void {
    const ticker = createSourcesTicker({
      projects: () =>
        reg.current.projects.filter((p) => {
          if (!ingestedHere(p)) return false;
          const holder = acquireLock(p.slug, 'bot');
          if (!holder) {
            lockSkipLogged.delete(p.slug);
            return true;
          }
          if (!lockSkipLogged.has(p.slug)) {
            lockSkipLogged.add(p.slug);
            log.warn(`[sources:${p.slug}] not pulling: the data is held by ${describeLock(holder)}`);
          }
          return false;
        }),
      facts,
      now: () => new Date(),
      alert: (text) => alertOps(text, 'warning'),
      log: (line) => log.info(line),
      pull: async (p, kinds) => (await pullProject(p, { only: kinds, build: true })).summaries,
    });
    // First pass after the bot has settled (channels resolved, recovery done), then every minute.
    setTimeout(() => void ticker.tick().catch(pollFail('sources')), 30_000);
    setInterval(() => void ticker.tick().catch(pollFail('sources')), SOURCES_POLL_MS);
  }

  // Daily 06:00 (AVEN_TZ): run each configured kind's `check` (the same action the operator
  // runs by hand) and alert once per failing kind with the checker's last lines. Catches a
  // revoked grant or a blocked refresh path before the 2-hourly probe trips over it.
  let lastAuthCheckDay: string | undefined;
  function startSourcesAuthCheck(): void {
    const tick = async (): Promise<void> => {
      const due = authCheckDue(new Date(), ROUTINE_TZ, lastAuthCheckDay);
      if (!due) return;
      lastAuthCheckDay = due;
      for (const p of reg.current.projects.filter(ingestedHere)) {
        for (const kind of configuredKinds(p)) {
          const r = await authCheck(p.slug, kind, p);
          if (r.code === 0) continue;
          const tail = r.lines.filter((l) => !l.startsWith('  ')).slice(-4).join('\n');
          alertOps(`sources auth check *${p.slug}/${kind}* failed (exit ${r.code}):\n${tail}`, 'warning');
        }
      }
    };
    setInterval(() => void tick().catch(pollFail('sources-auth')), SOURCES_POLL_MS);
  }

  // Projects whose sources live with a daemon: refresh its status every minute (the views read it
  // synchronously) and pass on what the operator should hear — its own alerts, silence, recovery.
  function startDaemonWatcher(): void {
    const tick = async (): Promise<void> => {
      for (const p of reg.current.projects) {
        if (!p.sources?.daemon) continue;
        for (const n of await sourcesViews.refresh(p)) alertOps(n.text, n.level);
      }
    };
    setTimeout(() => void tick().catch(pollFail('sources-daemon')), 5_000);
    setInterval(() => void tick().catch(pollFail('sources-daemon')), SOURCES_POLL_MS);
  }

  // The idle stop (OpenSpec sandbox-idle-stop, idlestop.ts): once a minute, stop each project
  // container whose provider has no idle stop of its own (ssh-docker) once it has been idle for
  // SANDBOX_AUTOSTOP_MINUTES — floor 10 there, 0 = off (idleStopPlan). Started only here, i.e. only in
  // a chat bot process once recovery and the queue replay are under way (both hold their
  // sandboxes): never in tests, the CLI probe, the sources daemon or a one-off CLI command. The
  // sweep's start is the floor of every idle clock, so a restart never counts as idleness. Wiring
  // only: the candidates (candidateList), the rule and the sweep are idlestop.ts's, with tests.
  function startIdleStop(): void {
    if (idleStop.warn) log.warn(idleStop.warn);
    if (idleStop.minutes <= 0) {
      log.info(idleStop.info);
      return;
    }
    sandboxActivity.start();
    const drivers = new Map<SandboxDriverKind, SandboxDriver | null>();
    const driverOf = (kind: SandboxDriverKind): SandboxDriver | null => {
      if (!drivers.has(kind)) {
        try {
          drivers.set(kind, createDriver(cfg, kind));
        } catch (e) {
          // Info, not a warning: a driver missing its settings already fails its project's turns
          // (driver.ts: at first use, not at boot), and a provider without stopSandbox needs none here.
          log.info(`idle stop: the ${kind} driver is not available (${e instanceof Error ? e.message : String(e)}) — its projects are not checked`);
          drivers.set(kind, null);
        }
      }
      return drivers.get(kind) ?? null;
    };
    const sweep = createIdleSweep({
      candidates: candidateList({
        projects: () => reg.current.projects,
        defaultKind: cfg.sandboxDriver,
        driverStops: (kind) => !!driverOf(kind as SandboxDriverKind)?.stopSandbox,
        storedName: (slug) => store.getProject(slug)?.sandboxName,
        namePrefix: cfg.sandbox.namePrefix,
        warn: (l) => log.warn(l),
      }),
      stopper: (kind) => {
        const d = driverOf(kind as SandboxDriverKind);
        return d?.stopSandbox ? (req) => d.stopSandbox!(req) : undefined;
      },
      use: (slug) => engine.sandboxUse(slug),
      stopped: (slug, idleMinutes, cut) => engine.sandboxStopped(slug, idleMinutes, cut),
      activity: sandboxActivity,
      now: monoNow,
      autoStopMs: idleStop.minutes * 60_000,
      hardCapMs: Math.max(STREAM_MAX_MS, STREAM_HARD_MAX_MS),
      log: { info: (l) => log.info(l), warn: (l) => log.warn(l) },
    });
    log.info(idleStop.info);
    setInterval(() => void sweep.tick().catch(pollFail('idle-stop')), SWEEP_EVERY_MS);
  }

  // Temporary project grants (OpenSpec project-grants D8): end the ones whose time has passed — remove the record and
  // post the end notice where the grant was made, with that record's tenant and surface (as a routine delivers).
  // Nothing touches the sandbox: every mint decides "active" by the clock (tasks.ts grantExtras), so new turns are
  // already ordinary before this runs; tokens minted during the grant are not revoked and expire within the hour.
  // The stored record is re-read before it is removed: the sweep's list is a snapshot, and while an earlier notice
  // posts an operator may grant the same capability again — that new grant must survive.
  async function endGrant(g: GrantRecord, by?: string): Promise<boolean> {
    if (store.getGrant(g.slug, g.capability)?.until !== g.until) return false;
    store.deleteGrant(g.slug, g.capability);
    log.info(`grant: ${g.slug} ${g.capability} ${by ? `ended early by ${by}` : `ended (until ${g.until})`}`);
    const c = driverOrSkip(refOf(g), `grant ${g.slug}:${g.capability}`);
    if (c) {
      await c
        .post({ conv: g.channel }, { kind: 'text', text: endNotice(g, by) })
        .catch((e: unknown) => log.warn(`grant ${g.slug}:${g.capability}: end notice not posted: ${e instanceof Error ? e.message : String(e)}`));
    }
    return true;
  }

  async function endExpiredGrants(now = Date.now()): Promise<number> {
    let ended = 0;
    for (const g of expiredGrants(store.listGrants(), now)) if (await endGrant(g)) ended++;
    return ended;
  }

  // The first tick at boot ends what expired while the bot was down.
  function startGrantSweep(): void {
    const tick = (): void => void endExpiredGrants().catch(pollFail('grants'));
    tick();
    setInterval(tick, 60_000);
  }

  return {
    startAll: () => {
      startScheduler();
      startNightlyTidy();
      startGrantSweep();
      startControlWatcher();
      startAutoReviewPoller();
      startAutofixPoller();
      startTicketPollers();
      startCliPinCheck();
      startSourcesPoller();
      startSourcesAuthCheck();
      startDaemonWatcher();
      startIdleStop();
    },
    fireRoutine,
    runHousekeeping,
    fireReview,
    deliver,
    endExpiredGrants,
    endGrant,
  };
}
