import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { log } from './log.js';
import type { ConfigEdit } from './changes.js';
import type { Thing } from './rules.js';
import { statePath } from './paths.js';
import { splitTeam } from './teamkeys.js';
import { currentNeeds, mergeNeed, type Need, type ToolNeed } from './toolneeds.js';
import type { TeamAccess } from './access.js';
import type { GrantRecord } from './grants.js';
import type { ChatSetValue, OperatorEntry } from './operators.js';
import { countKeyDay, inTaskKey, isOpen, type DeliveryRecord, type HeldMessage, type InTask, type MessagingState, type OutTask } from './messaging/records.js';
import type { Marks } from './messaging/protocol.js';
import type { OutboxRecord, RecordStore } from './messaging/transport.js';
import type { NodeTable } from './messaging/nodes.js';
import type { Seen } from './messaging/link.js';

// MVP state store: a single JSON file mapping projects → their warm sandbox, plus
// chat-thread → Claude-session bindings. Swap for SQLite later if concurrency demands
// it. Writes are atomic-ish (write whole file each mutation; single-process for now).
//
// Multi-tenancy invariant (slice 2): EVERY tenant-owned record carries an explicit
// `teamId` (absent = home workspace), so per-tenant export/purge/sharding stays a
// mechanical filter — see exportTenant/purgeTenant. For records keyed by a session key
// (chats) the store STAMPS the field from the key's tenant prefix itself; keyless
// records get it from the caller's event context.

export interface ProjectRecord {
  slug: string;
  repo: string; // primary repo, "Org/name"
  sandboxName: string;
  clonedAt?: string;
}

// A chat thread (e.g. a Slack thread) bound to a project's Claude session. Lets a
// restarted bot resume the same conversation via `--resume <sessionId>`.
export interface ChatRecord {
  threadTs: string;
  slug: string;
  // Owning tenant; absent = home. Stamped by the store from the key's tenant prefix
  // (teamkeys.ts) — callers never pass it, so key and field cannot disagree.
  teamId?: string;
  // Owning chat surface; absent = the installation's default driver. Stamped from the key like
  // teamId (OpenSpec multi-driver-installation): a record saved before surfaces exist has none.
  surface?: string;
  // Whose session this is (OpenSpec session-authority D5): the person whose message opened it, as the rules name a
  // chat person — `<surface>:[<tenant>/]<user>` (turn.ts personOfKey). Set only on the write that creates the record
  // and never changed after (patchChat keeps it), so a restart of the session keeps it. None: nobody's session — a
  // routine's, a poller's, another agent's task — or a record from before this field.
  owner?: string;
  sessionId?: string; // Claude conversation id (for --resume)
  /** The latest process started for this chat. A reattach keeps the original stamp. */
  instructions?: import('./sessionprompt.js').SessionVersion;
  // The sandbox session command driving this thread's persistent claude process. Lets a
  // restarted bot REATTACH to it (it keeps running in the sandbox) instead of spawning a
  // duplicate — see ClaudeSession.attach.
  sessionKey?: string;
  cmdId?: string;
  // A turn whose Slack status message was still "Working…" when the bot last wrote state.
  // On startup the bot reattaches and finalizes this message with the recovered result —
  // see resumeInflightTurns. Cleared when the turn completes.
  inflight?: {
    channel: string;
    statusTs: string;
    msgThreadTs?: string;
    startedAt: string;
    // The turn's message uuid in a session with the message ledger (agent-messaging D13): the
    // restart's recovery settles the turn only on the result after its echo.
    uuid?: string;
    // The turn's id — its outbox directory (outbox.ts): the recovery posts what the agent saved there.
    turnId?: string;
    // The person's message this turn answers (absent on a turn nobody wrote: a routine, a poller): the
    // recovery settles its `working` mark as the live turn does. A record from before this field has none.
    msgTs?: string;
    // Who spoke this turn (OpenSpec session-authority D5): the platform's user id, as TurnOpts.asker gives it. Kept
    // while the turn runs and while a restart's recovery continues it, cleared with the marker. None: a turn nobody
    // wrote (a routine, a poller, another agent's task), or a record from before this field.
    speaker?: string;
  };
  // The session was spawned with the message ledger (agent-messaging D13). A reattach follows this,
  // not the current configuration. Absent on every session of a project without `messaging`.
  ledger?: true;
  // A one-way latch: set true the first turn whose answer contained a PR URL. Shown in the
  // session panel ("has this thread produced a PR?"). Never cleared.
  prCreated?: boolean;
  updatedAt: string;
}

// A scheduled "report" job bound to a project channel. A 60s scheduler tick (in slack.ts)
// matches `cron` against the wall-clock in `tz` and fires `prompt` as a read-only turn on
// session key `cron:<id>:<slug>`. Stored here so jobs survive bot restarts.
export interface RoutineRecord {
  id: string; // short, e.g. "r1"
  slug: string;
  teamId?: string; // owning tenant (absent = home); the poller posts with this team's token
  surface?: string; // owning chat surface (absent = the default driver) — a routine delivers where it was created
  channel: string; // where the digest is posted
  cron: string; // 5-field: "min hour dom mon dow"
  tz: string; // IANA tz the cron is evaluated in
  spec: string; // human-readable original, e.g. "weekdays 9:00"
  prompt: string; // the standing instruction
  enabled: boolean;
  createdBy: string; // Slack user id
  createdAt: string;
  lastRunAt?: string; // last fire (dedupes within a minute + across restarts)
  // undefined/'report' = scheduled digest;
  // 'task' = a scheduled turn that MAY edit/commit per the project's instructions (TASK_FRAMING)
  kind?: 'report' | 'task';
  // report/task under the delivery guard: the delivered answer's headline.
  lastSummary?: string;
  // ── routine delivery guard (ROUTINE_GUARD=1 — docs/runtime-config.md) ──────────────────
  // Written only while the guard is on (routineguard.ts); prod records never carry them. All
  // cleared at every fire and set when the run settles, so an absent lastOutcome with a
  // lastRunAt means "the bot restarted mid-run — outcome not recorded".
  lastOutcome?: 'ok' | 'error' | 'canceled' | 'skipped'; // how the last fire settled ('skipped' = empty-slot skip, no turn)
  lastReason?: string; // error: one line of the failure (≤ 200 chars)
  lastDeliveredAt?: string; // ok: ISO, when the answer landed in Slack
  lastFire?: 'scheduled' | 'late' | 'retry' | 'manual'; // what kind of fire the last run was
  // A pending one-shot retry of a failed scheduled run: fired by the scheduler at the first tick
  // ≥ `at` while `slot` is still inside the grace window; consumed by any fire of the routine.
  retry?: { at: string; slot: string };
  // Empty-slot skip (ROUTINE_SKIP_EMPTY=1): `skipEmpty: false` opts a routine out; the raw-record
  // count of the project's replica when the last run was delivered is the fingerprint a slot is
  // compared with (routineguard.ts emptySkipDecision).
  skipEmpty?: boolean;
  lastDeliveredRawCount?: number;
}

// Per-project runtime settings (mutable, unlike the read-once projects.config.json).
// Currently just the auto-review toggle for the PR-watcher.
export interface ProjectSettings {
  autoReview?: boolean;
  autoReviewSince?: string; // ISO; only auto-review PRs opened after this (skip the backlog on enable)
  autoReviewChannel?: string; // where the poller posts reviews (set when enabled)
  // Tenant whose token posts the reviews (absent = home). Settings stay keyed by slug
  // alone, so `review auto on|off` is restricted to the project's OWNER team — see
  // commands.ts; a per-(team,slug) split is deliberate non-scope while sharing is
  // a capability, not a feature.
  autoReviewTeam?: string;
  autoReviewSurface?: string; // the surface `review auto on` was typed on (absent = the default driver)
  autoReviewEffort?: 'low' | 'med' | 'high'; // effort for auto-reviews (default med)
  // The last housekeeping pass (OpenSpec nightly-housekeeping D3): when, and its one-line summary. The nightly
  // rule compares `at` with the project's newest turn; `/aven housekeeping` shows both.
  housekeeping?: { at: string; summary: string };
  // The model and the effort an operator set for this project in chat (OpenSpec operator-controls D3): read when
  // a session starts, so they reach new conversations only. Absent → the installation's setting.
  model?: ChatSetValue;
  effort?: ChatSetValue;
  // The model the CLI reported for this project's last session started WITHOUT a `--model` (operator-controls):
  // what "default" means here when neither chat nor CLAUDE_MODEL names one.
  cliModel?: string;
}

// An autofix subscription on one PR: the poller watches its CI + reviews and posts a Slack
// notification with a "Fix" button when something changes. Keyed by
// withTeam(tenant, "<Org/repo>#<number>") — the tenant prefix (absent = home) keeps two
// teams' watches on a shared repo from overwriting each other.
// The last* cursors are baselined at subscribe so only post-subscription changes notify.
export interface PrWatch {
  repo: string; // "Org/name"
  number: number;
  slug: string; // owning project
  teamId?: string; // owning tenant (absent = home); the poller posts with this team's token
  surface?: string; // owning chat surface (absent = the default driver)
  channel: string; // where notifications go
  createdBy: string;
  createdAt: string;
  lastCiSha?: string;
  lastCiConclusion?: string;
  lastReviewId?: number;
}

// One ticket's investigation (the ticket poller). The ticket id is the idempotency
// key; `rootTs` is the Slack thread the investigation runs in, so the ticket is durably linked
// to the thread and — via chats[`thread:<rootTs>`] — to the Claude session. This replaces the
// old boolean seen-set: the poller investigates a ticket once per time the tag is set (a new
// investigation replaces the record, the old thread stays), and the record is the hook future
// two-way sync (pull new comments into the thread / post findings back) will use.
export interface TicketInvestigation {
  tracker?: string; // whose ticket it is (absent = youtrack, the only one there was)
  slug: string; // owning project
  teamId?: string; // owning tenant (absent = home) — where the investigation thread lives
  surface?: string; // owning chat surface (absent = the default driver)
  channel: string; // Slack channel id the thread lives in
  rootTs?: string; // thread root ts → session key `thread:<rootTs>` (absent if the header failed)
  startedAt: string; // ISO, when the investigation was dispatched
  finishedAt?: string; // ISO, when the turn settled (step 1 has no failed/retry status yet)
}

interface StateShape {
  projects: Record<string, ProjectRecord>;
  chats?: Record<string, ChatRecord>;
  // Slack OAuth installations, keyed by enterpriseId ?? teamId (see installations.ts).
  // Stored opaquely (@slack/oauth Installation objects) — state.ts doesn't interpret them.
  // ⚠️ These carry live bot tokens, which is why save() writes state.json with mode 0600.
  installations?: Record<string, unknown>;
  // Teams installations: the Bot Connector base URL the tenant's activities come from — the
  // one thing a proactive send (routines, recovery) needs that no inbound activity provides.
  teams?: { serviceUrl?: string };
  // The web surface's people (OpenSpec web-chat-driver D5): the identity provider's subject → the name
  // and e-mail seen at login, so posts and `<@id>` mentions render a name after a restart too.
  webUsers?: Record<string, WebUser>;
  // Per-workspace actor access (who may drive the agent), keyed by raw tenant id.
  // Absent = the access.ts defaults (home open; client teams installer-allowlisted).
  teamAccess?: Record<string, TeamAccess>;
  routines?: Record<string, RoutineRecord>;
  // Temporary project grants (OpenSpec project-grants), keyed "<slug>:<capability>" — at most one per pair. Operator-
  // only, so always the home tenant's: exportTenant/purgeTenant (client tenants) have nothing to carry.
  grants?: Record<string, GrantRecord>;
  // Operators named in chat (OpenSpec operator-controls), with who added each and when. Read only with
  // OPERATOR_CONTROLS=1; the config-named ones are the driver's.
  operators?: OperatorEntry[];
  projectSettings?: Record<string, ProjectSettings>;
  // "<Org/repo>#<number>" → ISO timestamp it was auto-reviewed (dedup across restarts).
  reviewedPrs?: Record<string, string>;
  prWatches?: Record<string, PrWatch>; // key = "<Org/repo>#<number>"
  // Ticket id of any tracker ("ESET-42", an Asana gid) → its investigation. Supersedes seenYouTrackTickets.
  youtrackInvestigations?: Record<string, TicketInvestigation>;
  // Legacy pre-record dedup (ticket id → ISO). Still READ for dedup back-compat; not written.
  seenYouTrackTickets?: Record<string, string>;
  // Agent messaging (OpenSpec agent-messaging; shapes in messaging/records.ts): tasks both ways, marks,
  // held messages, learned domains, daily caps and the transports' records. Absent until first used.
  messaging?: MessagingState;
  // The project registry the bot loaded last (OpenSpec agent-inventory D5): written at start and after every
  // successful reload, read only by the inventory (`orch inventory`), which compares it with the files on disk.
  configLoaded?: ConfigLoaded;
  // Changes of the configuration waiting in a conversation for a person's Apply (OpenSpec chat-write-path D8), by id.
  // Not `proposals`: that key is the retired dispatch's, dropped at every load. Absent until the first proposal, which
  // only CONFIG_WRITES=1 makes.
  changeProposals?: Record<string, ChangeProposal>;
  toolNeeds?: ToolNeed[];
  // The link between nodes (OpenSpec node-login D5, D7, D10; src/messaging/nodelink.ts). Absent until the node first
  // holds an organisation: an installation in no organisation never writes it.
  link?: LinkState;
}

/**
 * A change of the configuration proposed in a conversation and held for a person's Apply (OpenSpec chat-write-path
 * D8): what a card shows and what its Apply asks, kept across a restart, so the edits never ride on a button a web
 * client could forge. `node` names the node that decides when it is not this one; `shown` is kept only for the
 * session's own project (D19): the tools the card showed and what they would become, which Apply holds the project to.
 */
export interface ChangeProposal {
  id: string;
  /** Optional, one line for local operators only. Never used to form an ask. */
  goal?: string;
  node?: string;
  /** The project the edits are about: the slug, on `node` when that is set. */
  project: string;
  /** The conversation key it waits in (tenant and surface included). */
  conversation: string;
  /** The conversation's tenant and surface, stamped by the store from `conversation` as a chat's are (absent: home, the default driver), so export and purge stay a filter. */
  teamId?: string;
  surface?: string;
  /** The asks Apply makes, each in the presser's name: a project's edits, or a definition on the node with its plug (D3). */
  asks: { on: Thing; edit: ConfigEdit }[];
  shown?: { before: string[]; after: string[] };
  /** Who asked: the platform's user id in the conversation's surface, as a turn's speaker is kept (`inflight.speaker`). None: nobody (a session nobody owns). */
  asker?: string;
  at: string; // ISO, when it was proposed: it expires seven days later (proposalExpired)
  /** The card that offers Apply and Dismiss, once posted: a driver's message reference, the chain included for Teams. */
  card?: { conv: string; id: string; thread?: string; marked?: true };
  /** The same card in the direct conversations of the node's operators (the inbox): each is marked when the proposal is decided. */
  copies?: { conv: string; id: string }[];
  state: ProposalState;
}
/** Pending until a person decides it; `expired` once an Apply came too late and marked the card. */
export type ProposalState = 'pending' | 'applied' | 'dismissed' | 'expired';

/** A proposal waits seven days (D8); after that it no longer applies. */
export const PROPOSAL_TTL_MS = 7 * 24 * 60 * 60_000;
export const proposalExpired = (p: Pick<ChangeProposal, 'at'>, now = Date.now()): boolean => now - Date.parse(p.at) > PROPOSAL_TTL_MS;

/**
 * What the link between nodes keeps across a restart (OpenSpec node-login): the table of nodes (`nodes.ts`: per name the
 * key it was first proved with, its box key, and per organisation until when its last proof holds; nothing about
 * people), the ids of the asks it acted on, each kept until its deadline (`link.ts` `Seen`: a `do` delivered again after
 * a restart is acted on once), and the organisation ids it last listed itself under at the hub, so that a node that
 * left its last organisation while the bot was down withdraws its listing at the next connection.
 */
export interface LinkState {
  nodes?: NodeTable;
  seen?: Seen;
  listed?: string[];
}

/** A load of the project registry: the files' fingerprint (inventory.ts configFingerprint), when, and for a reload who asked (the platform's user id). */
export interface ConfigLoaded {
  fingerprint: string;
  at: string; // ISO
  by?: string; // a reload's person; none: the bot's start
}

// A person who logged in on the web surface, keyed by the user id the driver derived from the OIDC subject.
export interface WebUser {
  id: string;
  name?: string;
  email?: string;
  seenAt: string; // ISO, the last login
  loggedOutAt?: string; // ISO, the last sign-out: every web session issued before it is dead
}

export class Store {
  private data: StateShape;

  // `path` is injectable so tests can use a throwaway file instead of the real state.json.
  constructor(private readonly path: string = statePath()) {
    this.data = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as StateShape) : { projects: {} };
    // The dispatch primitive is retired (OpenSpec `retire-agent-dispatch` D4): its records are dropped in
    // memory on load, and the bot's next normal save persists that. Never a save here: a read-only CLI
    // (`orch routines list`, `--from-install`) loads the store too and must not rewrite state.json under the bot.
    const legacy = this.data as StateShape & { proposals?: Record<string, unknown>; dispatches?: Record<string, number> };
    if (legacy.proposals !== undefined || legacy.dispatches !== undefined) {
      const proposals = Object.keys(legacy.proposals ?? {}).length;
      const dispatches = Object.keys(legacy.dispatches ?? {}).length;
      delete legacy.proposals;
      delete legacy.dispatches;
      log.info(`state: dropping the retired dispatch records — ${proposals} proposal(s), ${dispatches} daily count(s) — on the next save`);
    }
    // The dream and the housekeeping routine are removed (OpenSpec `company-brain` D9, `nightly-housekeeping`: the
    // night pass needs no routine): a stored one is dropped the same way — in memory on load, persisted by the
    // next normal save.
    const gone = Object.entries(this.data.routines ?? {}).filter(([, r]) => ['dream', 'housekeeping'].includes(r.kind as string));
    if (gone.length) {
      for (const [id] of gone) delete this.data.routines![id];
      log.info(`state: dropping ${gone.length} dream/housekeeping routine(s) (${gone.map(([id, r]) => `${id}:${r.slug}`).join(', ')}) — memory and sandboxes are kept clean at night without one — on the next save`);
    }
  }

  private save() {
    // Write-then-rename so a crash mid-write can't leave a truncated state.json — an
    // in-place write that dies half-way makes the NEXT boot fail at JSON.parse, losing
    // everything. rename() on the same filesystem is atomic.
    const tmp = `${this.path}.tmp`;
    // mode 0600: installations carry live per-workspace bot tokens, so the file is
    // owner-only. rename() gives state.json the tmp file's inode (and thus its mode).
    writeFileSync(tmp, JSON.stringify(this.data, null, 2) + '\n', { mode: 0o600 });
    renameSync(tmp, this.path);
  }

  getProject(slug: string): ProjectRecord | undefined {
    return this.data.projects[slug];
  }

  /**
   * The slugs a sandbox was ever named for here (a record is made when a project's first session builds its sandbox,
   * tasks.ts). A change of the configuration reads it: a new project may not take one of them, and the add of a
   * project whose sandbox exists is not undone (changes.ts `fits`).
   */
  projectSlugs(): string[] {
    return Object.keys(this.data.projects);
  }

  // namePrefix lets dev/prod share one Docker host without colliding on containers
  // (dev → `dev-proj-<slug>`). Only applied at creation; existing records keep their
  // stored name, so a prod state.json is never re-prefixed.
  upsertProject(slug: string, repo: string, namePrefix = 'proj-'): ProjectRecord {
    const existing = this.data.projects[slug];
    if (existing) {
      existing.repo = repo;
      this.save();
      return existing;
    }
    const rec: ProjectRecord = {
      slug,
      repo,
      sandboxName: `${namePrefix}${slug}`,
    };
    this.data.projects[slug] = rec;
    this.save();
    return rec;
  }

  setProject(rec: ProjectRecord) {
    this.data.projects[rec.slug] = rec;
    this.save();
  }

  getChat(threadTs: string): ChatRecord | undefined {
    return this.data.chats?.[threadTs];
  }

  allChats(): ChatRecord[] {
    return Object.values(this.data.chats ?? {});
  }

  setChat(rec: ChatRecord) {
    // teamId is derived from the key here (never trusted from the caller) — the one
    // writer keeps key and field permanently in agreement. Home records stay FIELD-LESS
    // (delete, not undefined), so both writers produce the same shape.
    const parts = splitTeam(rec.threadTs);
    const next = { ...rec, teamId: parts.tenantId, surface: parts.surface };
    if (!next.teamId) delete next.teamId;
    if (!next.surface) delete next.surface;
    (this.data.chats ??= {})[rec.threadTs] = next;
    this.save();
  }

  // Merge a partial update into a chat record (creating it if absent) without clobbering
  // fields written by a different code path. A key set to `undefined` is deleted. Several
  // concerns touch one record concurrently — sessionId (persist), sessionKey/cmdId (open),
  // inflight (turn start/end) — so they must merge, not overwrite.
  patchChat(threadTs: string, slug: string, patch: Partial<ChatRecord>) {
    const chats = (this.data.chats ??= {});
    const existing = chats[threadTs];
    const cur = existing ?? { threadTs, slug, updatedAt: '' };
    // teamId comes from the key, never from the patch — see setChat.
    const { tenantId: teamId, surface } = splitTeam(threadTs);
    const next = { ...cur, ...patch, threadTs, slug, teamId, surface, updatedAt: new Date().toISOString() };
    for (const k of Object.keys(patch) as (keyof ChatRecord)[]) {
      if (patch[k] === undefined) delete next[k];
    }
    if (!teamId) delete next.teamId; // home stays field-less (uniform with bare keys)
    if (!surface) delete next.surface; // the default surface too
    // The owner is named by the write that creates the record, and never changes after (session-authority D5): a
    // record that exists keeps its owner — or its lack of one, a nobody's session's or an older release's — whatever
    // a patch says.
    if (existing) {
      if (existing.owner === undefined) delete next.owner;
      else next.owner = existing.owner;
    }
    chats[threadTs] = next;
    this.save();
  }

  // The idle stop stopped this project's sandbox (OpenSpec sandbox-idle-stop, design D7): every
  // session process in it ended, so no chat of the project may be reattached by pid after a bot
  // restart. Drops `sessionKey`/`cmdId` from every chat of the slug that has them and no turn in
  // flight (recovery owns those), in ONE write, and nothing else: `sessionId` stays (the next turn
  // resumes the conversation), `ledger` stays, and `updatedAt` stays — patchChat would stamp it,
  // and every stop would then restart the 45-day retention of every conversation in the project.
  forgetSessionProcesses(slug: string): number {
    let n = 0;
    for (const rec of Object.values(this.data.chats ?? {})) {
      if (rec.slug !== slug || rec.inflight || (rec.sessionKey === undefined && rec.cmdId === undefined)) continue;
      delete rec.sessionKey;
      delete rec.cmdId;
      n++;
    }
    if (n) this.save();
    return n;
  }

  // ── the registry the bot loaded (inventory.ts; OpenSpec agent-inventory D5) ──
  getConfigLoaded(): ConfigLoaded | undefined {
    return this.data.configLoaded;
  }
  // A whole record each time: a start's names no person, even after a reload that did. Undefined removes it: a load
  // whose files could not be fingerprinted is unknown, never the earlier load's value read as its own.
  setConfigLoaded(rec: ConfigLoaded | undefined): void {
    if (rec) this.data.configLoaded = { ...rec };
    else if (this.data.configLoaded) delete this.data.configLoaded;
    else return;
    this.save();
  }

  // Method suggestions never become changes, even when marked as planned. Like proposals,
  // they belong to the conversation's workspace. The chat key itself is not retained here.
  listToolNeeds(now = Date.now()): ToolNeed[] {
    return currentNeeds(this.data.toolNeeds ?? [], now);
  }

  addToolNeed(key: string, need: Need, now = Date.now()): boolean {
    const next = mergeNeed(this.data.toolNeeds ?? [], need, splitTeam(key).tenantId, now, randomBytes(12).toString('hex'));
    if (!next) return false;
    this.data.toolNeeds = next;
    this.save();
    return true;
  }

  decideToolNeed(id: string, plan: boolean): boolean {
    const needs = this.listToolNeeds();
    if (!needs.some(n => n.id === id)) return false;
    this.data.toolNeeds = plan ? needs.map(n => n.id === id ? { ...n, planned: true } : n) : needs.filter(n => n.id !== id);
    this.save();
    return true;
  }

  // ── change proposals (OpenSpec chat-write-path D8): a change held in its conversation for a person's Apply ──
  // The store names the id (the buttons carry it alone), the time, the pending state and the tenant and surface of
  // the conversation; the rest is the proposer's.
  addProposal(rec: Omit<ChangeProposal, 'id' | 'at' | 'state' | 'teamId' | 'surface'>, now = Date.now()): ChangeProposal {
    const { tenantId, surface } = splitTeam(rec.conversation);
    const next: ChangeProposal = { ...rec, teamId: tenantId, surface, id: randomBytes(12).toString('hex'), at: new Date(now).toISOString(), state: 'pending' };
    if (!next.teamId) delete next.teamId; // as `stamped`: the key decides, never what a caller passed
    if (!next.surface) delete next.surface;
    (this.data.changeProposals ??= {})[next.id] = next;
    this.save();
    return next;
  }
  getProposal(id: string): ChangeProposal | undefined {
    return this.data.changeProposals?.[id];
  }

  /** Every proposal kept, the oldest first: what waits for a decision is read from them (changecommands.ts `waiting`). */
  listProposals(): ChangeProposal[] {
    return Object.values(this.data.changeProposals ?? {}).sort((a, b) => a.at.localeCompare(b.at));
  }
  /** The card once posted, and the state once decided; a key set to undefined is deleted. What it asks never changes. */
  patchProposal(id: string, patch: Partial<Pick<ChangeProposal, 'card' | 'copies' | 'state'>>): ChangeProposal | undefined {
    const cur = this.data.changeProposals?.[id];
    if (!cur) return undefined;
    const next = Store.patched<ChangeProposal>(cur, patch);
    this.data.changeProposals![id] = next;
    this.save();
    return next;
  }

  // ── the link between nodes (OpenSpec node-login): the table of nodes, the seen ids, the last listing ──
  // Written by src/messaging/nodelink.ts only, each BEFORE what depends on it is acted on (a seen id before the act).
  linkNodes(): NodeTable {
    return this.data.link?.nodes ?? {};
  }
  setLinkNodes(nodes: NodeTable): void {
    (this.data.link ??= {}).nodes = nodes;
    this.save();
  }
  linkSeen(): Seen {
    return this.data.link?.seen ?? {};
  }
  setLinkSeen(seen: Seen): void {
    (this.data.link ??= {}).seen = seen;
    this.save();
  }
  linkListed(): string[] {
    return [...(this.data.link?.listed ?? [])];
  }
  /** The organisation ids the node last listed itself under; none forgets them (a withdrawal sent). */
  setLinkListed(orgs: readonly string[]): void {
    if (!orgs.length && !this.data.link?.listed) return;
    const link = (this.data.link ??= {});
    if (orgs.length) link.listed = [...orgs];
    else delete link.listed;
    this.save();
  }

  // ── Teams: the service URL seen on the last inbound activity ──
  getTeamsServiceUrl(): string | undefined {
    return this.data.teams?.serviceUrl;
  }
  setTeamsServiceUrl(url: string): void {
    if (this.data.teams?.serviceUrl === url) return;
    (this.data.teams ??= {}).serviceUrl = url;
    this.save();
  }

  // ── Web: the people who logged in (name and e-mail by user id) ──
  getWebUser(id: string): WebUser | undefined {
    return this.data.webUsers?.[id];
  }
  putWebUser(rec: WebUser): void {
    const cur = this.data.webUsers?.[rec.id];
    if (cur && cur.name === rec.name && cur.email === rec.email && cur.seenAt === rec.seenAt && cur.loggedOutAt === rec.loggedOutAt) return;
    (this.data.webUsers ??= {})[rec.id] = rec;
    this.save();
  }
  listWebUsers(): WebUser[] {
    return Object.values(this.data.webUsers ?? {});
  }

  // ── Slack OAuth installations (keyed enterpriseId ?? teamId; see installations.ts) ──
  getInstallation(key: string): unknown | undefined {
    return this.data.installations?.[key];
  }

  setInstallation(key: string, install: unknown): void {
    (this.data.installations ??= {})[key] = install;
    this.save();
  }

  deleteInstallation(key: string): boolean {
    if (!this.data.installations?.[key]) return false;
    delete this.data.installations[key];
    this.save();
    return true;
  }

  allInstallations(): Record<string, unknown> {
    return { ...(this.data.installations ?? {}) };
  }

  // The user who installed the app in this workspace (from the OAuth installation
  // record) — seeds a client team's access allowlist/admins (access.ts).
  installerOf(key: string): string | undefined {
    const inst = this.data.installations?.[key] as { user?: { id?: string } } | undefined;
    return inst?.user?.id;
  }

  // ── per-workspace actor access (who may drive the agent — access.ts) ──────
  // Keyed by the RAW tenant id (T…/E…, including the home team's own id). Absent record
  // = the defaults in access.ts (home open, client teams allowlisted to the installer).
  getTeamAccess(tenantId: string): TeamAccess | undefined {
    return this.data.teamAccess?.[tenantId];
  }

  setTeamAccess(tenantId: string, access: TeamAccess): void {
    (this.data.teamAccess ??= {})[tenantId] = access;
    this.save();
  }

  // ── scheduled report jobs ───────────────────────────────────────────────
  listRoutines(filter?: { slug?: string; channel?: string }): RoutineRecord[] {
    let rs = Object.values(this.data.routines ?? {});
    if (filter?.slug) rs = rs.filter((r) => r.slug === filter.slug);
    if (filter?.channel) rs = rs.filter((r) => r.channel === filter.channel);
    return rs;
  }

  getRoutine(id: string): RoutineRecord | undefined {
    return this.data.routines?.[id];
  }

  // Add a routine, assigning a fresh "r<n>" id (n = highest existing + 1; single-process).
  addRoutine(rec: Omit<RoutineRecord, 'id' | 'createdAt'>): RoutineRecord {
    const routines = (this.data.routines ??= {});
    const maxN = Object.keys(routines).reduce((m, id) => {
      const n = Number(id.replace(/^r/, ''));
      return Number.isFinite(n) && n > m ? n : m;
    }, 0);
    const full: RoutineRecord = { ...rec, id: `r${maxN + 1}`, createdAt: new Date().toISOString() };
    routines[full.id] = full;
    this.save();
    return full;
  }

  // A key set to `undefined` is deleted (as in patchChat) — the delivery guard clears the
  // previous run's outcome fields at every fire.
  patchRoutine(id: string, patch: Partial<RoutineRecord>): RoutineRecord | undefined {
    const cur = this.data.routines?.[id];
    if (!cur) return undefined;
    const next = { ...cur, ...patch, id };
    for (const k of Object.keys(patch) as (keyof RoutineRecord)[]) {
      if (patch[k] === undefined) delete next[k];
    }
    (this.data.routines ??= {})[id] = next;
    this.save();
    return next;
  }

  deleteRoutine(id: string): boolean {
    if (!this.data.routines?.[id]) return false;
    delete this.data.routines[id];
    this.save();
    return true;
  }

  // ── temporary project grants (grants.ts) ─────────────────────────────────
  listGrants(): GrantRecord[] {
    return Object.values(this.data.grants ?? {});
  }

  getGrant(slug: string, capability: string): GrantRecord | undefined {
    return this.data.grants?.[`${slug}:${capability}`];
  }

  // Granting a held capability again replaces the record (its end moves), so there is never a second one.
  setGrant(rec: GrantRecord): void {
    (this.data.grants ??= {})[`${rec.slug}:${rec.capability}`] = rec;
    this.save();
  }

  deleteGrant(slug: string, capability: string): boolean {
    const key = `${slug}:${capability}`;
    if (!this.data.grants?.[key]) return false;
    delete this.data.grants[key];
    this.save();
    return true;
  }

  // ── operators named in chat (operators.ts) ───────────────────────────────
  listOperators(): OperatorEntry[] {
    return this.data.operators ?? [];
  }

  setOperators(list: OperatorEntry[]): void {
    this.data.operators = list;
    this.save();
  }

  // ── per-project settings + auto-review dedup ─────────────────────────────
  getProjectSettings(slug: string): ProjectSettings {
    return this.data.projectSettings?.[slug] ?? {};
  }

  patchProjectSettings(slug: string, patch: Partial<ProjectSettings>): ProjectSettings {
    const settings = (this.data.projectSettings ??= {});
    settings[slug] = { ...settings[slug], ...patch };
    this.save();
    return settings[slug];
  }

  // PRs already auto-reviewed (keys "<Org/repo>#<number>"), so the poller reviews each once.
  reviewedPrKeys(): Set<string> {
    return new Set(Object.keys(this.data.reviewedPrs ?? {}));
  }

  markPrReviewed(key: string): void {
    (this.data.reviewedPrs ??= {})[key] = new Date().toISOString();
    this.save();
  }

  // ── ticket investigations (the ticket poller) ────────────────────────────
  // Every ticket we've already investigated → when the last investigation started (ISO) — the
  // union of the new records and the legacy seen-set — so the poller dedups across both and a
  // state written by an older build still dedups after upgrade.
  investigatedTickets(): Map<string, string> {
    return new Map([
      ...Object.entries(this.data.seenYouTrackTickets ?? {}),
      ...Object.entries(this.data.youtrackInvestigations ?? {}).map(([id, r]): [string, string] => [id, r.startedAt]),
    ]);
  }

  getInvestigation(id: string): TicketInvestigation | undefined {
    return this.data.youtrackInvestigations?.[id];
  }

  // Record an investigation at dispatch (before the turn runs), so the ticket→thread link and
  // the dedup survive an immediate crash.
  recordInvestigation(id: string, rec: TicketInvestigation): void {
    (this.data.youtrackInvestigations ??= {})[id] = rec;
    this.save();
  }

  // Stamp finishedAt when the turn settles. No-op if the record is gone.
  finishInvestigation(id: string): void {
    const rec = this.data.youtrackInvestigations?.[id];
    if (!rec) return;
    rec.finishedAt = new Date().toISOString();
    this.save();
  }

  // ── autofix PR watches (keyed "<Org/repo>#<number>") ─────────────────────
  listPrWatches(filter?: { channel?: string }): PrWatch[] {
    const ws = Object.values(this.data.prWatches ?? {});
    return filter?.channel ? ws.filter((w) => w.channel === filter.channel) : ws;
  }

  getPrWatch(key: string): PrWatch | undefined {
    return this.data.prWatches?.[key];
  }

  setPrWatch(key: string, watch: PrWatch): void {
    (this.data.prWatches ??= {})[key] = watch;
    this.save();
  }

  patchPrWatch(key: string, patch: Partial<PrWatch>): void {
    const cur = this.data.prWatches?.[key];
    if (!cur) return;
    (this.data.prWatches ??= {})[key] = { ...cur, ...patch };
    this.save();
  }

  deletePrWatch(key: string): boolean {
    if (!this.data.prWatches?.[key]) return false;
    delete this.data.prWatches[key];
    this.save();
    return true;
  }

  // ── per-tenant export / purge (offboarding hooks; slice 2) ───────────────
  // Both operate on the explicit teamId field (undefined = home). For a project SHARED
  // across tenants this is deliberately records-only: purging tenant X removes X's
  // conversations/routines/watches, never the other tenant's records on the same slug.

  // A JSON-serializable snapshot of everything a tenant owns — "give the client their data".
  exportTenant(tenantId: string | undefined): {
    chats: ChatRecord[];
    routines: RoutineRecord[];
    prWatches: PrWatch[];
    investigations: Record<string, TicketInvestigation>;
    installation?: unknown;
    tasks: { out: OutTask[]; in: InTask[] };
    held: HeldMessage[];
    marks: Record<string, Marks>;
    changeProposals: ChangeProposal[];
    toolNeeds?: ToolNeed[];
  } {
    const mine = <T extends { teamId?: string }>(rs: T[]) => rs.filter((r) => r.teamId === tenantId);
    return {
      tasks: { out: mine(Object.values(this.data.messaging?.out ?? {})), in: mine(Object.values(this.data.messaging?.in ?? {})) },
      held: mine(Object.values(this.data.messaging?.held ?? {})),
      changeProposals: mine(Object.values(this.data.changeProposals ?? {})),
      ...(this.data.toolNeeds ? { toolNeeds: mine(this.listToolNeeds()) } : {}),
      marks: Object.fromEntries(Object.entries(this.data.messaging?.marks ?? {}).filter(([k]) => splitTeam(k).tenantId === tenantId)),
      chats: mine(Object.values(this.data.chats ?? {})),
      routines: mine(Object.values(this.data.routines ?? {})),
      prWatches: mine(Object.values(this.data.prWatches ?? {})),
      investigations: Object.fromEntries(
        Object.entries(this.data.youtrackInvestigations ?? {}).filter(([, r]) => r.teamId === tenantId),
      ),
      installation: tenantId ? this.data.installations?.[tenantId] : undefined,
    };
  }

  // Remove every record a tenant owns, INCLUDING its installation (tokens). State.json
  // only — sandboxes, queue.jsonl entries and usage logs are the caller's
  // TODO (documented in docs/multitenancy.md offboarding notes). Returns counts by class.
  purgeTenant(tenantId: string): Record<string, number> {
    const counts: Record<string, number> = { chats: 0, routines: 0, prWatches: 0, investigations: 0, installations: 0 };
    const m = this.data.messaging; // counted only where messaging was ever used
    if (m) {
      Object.assign(counts, { tasks: 0, held: 0, marks: 0 });
      for (const map of [m.out, m.in] as (Record<string, { teamId?: string }> | undefined)[]) {
        for (const [k, r] of Object.entries(map ?? {})) if (r.teamId === tenantId) { delete map![k]; counts.tasks!++; }
      }
      for (const [k, r] of Object.entries(m.held ?? {})) if (r.teamId === tenantId) { delete m.held![k]; counts.held!++; }
      for (const k of Object.keys(m.marks ?? {})) if (splitTeam(k).tenantId === tenantId) { delete m.marks![k]; counts.marks!++; }
    }
    if (this.data.toolNeeds) {
      const before = this.data.toolNeeds.length;
      this.data.toolNeeds = this.data.toolNeeds.filter(n => n.teamId !== tenantId);
      counts.toolNeeds = before - this.data.toolNeeds.length;
    }
    const proposals = this.data.changeProposals; // counted only where a proposal was ever made, as messaging's are
    if (proposals) {
      counts.changeProposals = 0;
      for (const [k, r] of Object.entries(proposals)) if (r.teamId === tenantId) { delete proposals[k]; counts.changeProposals++; }
    }
    for (const [k, r] of Object.entries(this.data.chats ?? {})) {
      if (r.teamId === tenantId) { delete this.data.chats![k]; counts.chats++; }
    }
    for (const [k, r] of Object.entries(this.data.routines ?? {})) {
      if (r.teamId === tenantId) { delete this.data.routines![k]; counts.routines++; }
    }
    for (const [k, r] of Object.entries(this.data.prWatches ?? {})) {
      if (r.teamId === tenantId) { delete this.data.prWatches![k]; counts.prWatches++; }
    }
    for (const [k, r] of Object.entries(this.data.youtrackInvestigations ?? {})) {
      if (r.teamId === tenantId) { delete this.data.youtrackInvestigations![k]; counts.investigations++; }
    }
    if (this.data.installations?.[tenantId]) { delete this.data.installations[tenantId]; counts.installations++; }
    this.save();
    return counts;
  }

  // ── retention (run at boot + daily; see slack.ts) ────────────────────────
  // Both maps otherwise grow by one record per thread / per PR forever — after months of
  // uptime that's a state.json rewritten wholesale on every patchChat, several times a turn.

  // Drop chat records idle for longer than maxAgeMs. Skips records with a turn in flight
  // (recovery needs them). Losing an old record only loses `--resume` of a long-dead
  // thread — whose transcript has usually been rebuilt away with its sandbox anyway.
  pruneChats(maxAgeMs: number, now = Date.now()): number {
    const chats = this.data.chats ?? {};
    let dropped = 0;
    for (const [key, rec] of Object.entries(chats)) {
      if (rec.inflight) continue;
      const t = Date.parse(rec.updatedAt);
      if (Number.isFinite(t) && now - t > maxAgeMs) {
        delete chats[key];
        // A conversation's marks end with its record (agent-messaging D14): never by age alone.
        if (this.data.messaging?.marks) delete this.data.messaging.marks[key];
        dropped++;
      }
    }
    if (dropped) this.save();
    return dropped;
  }

  // ── agent messaging (OpenSpec agent-messaging; shapes and rules in messaging/records.ts) ──────
  // Reads never create the block: an installation that never used messaging keeps a state.json
  // without it. Task, held and mark records are stamped with the tenant of their conversation key,
  // like chats, so export/purge stay a filter.
  private msg(): MessagingState {
    return (this.data.messaging ??= {});
  }
  private stamped<T extends { key: string; teamId?: string; surface?: string }>(rec: T): T {
    const parts = splitTeam(rec.key);
    const next = { ...rec, teamId: parts.tenantId, surface: parts.surface };
    if (!next.teamId) delete next.teamId;
    if (!next.surface) delete next.surface;
    return next;
  }
  private static patched<T extends object>(cur: T, patch: Partial<T>): T {
    const next = { ...cur, ...patch };
    for (const k of Object.keys(patch) as (keyof T)[]) if (patch[k] === undefined) delete next[k];
    return next;
  }

  getOutTask(id: string): OutTask | undefined {
    return this.data.messaging?.out?.[id];
  }
  putOutTask(rec: OutTask): OutTask {
    const next = this.stamped(rec);
    (this.msg().out ??= {})[rec.id] = next;
    this.save();
    return next;
  }
  /** Merge into a task (a key set to undefined is deleted). `updatedAt` moves only when the patch sets it: it means the last message. */
  patchOutTask(id: string, patch: Partial<Omit<OutTask, 'id' | 'key' | 'teamId'>>): OutTask | undefined {
    const cur = this.data.messaging?.out?.[id];
    if (!cur) return undefined;
    const next = Store.patched<OutTask>(cur, patch);
    this.msg().out![id] = next;
    this.save();
    return next;
  }

  getInTask(origin: string, id: string): InTask | undefined {
    return this.data.messaging?.in?.[inTaskKey(origin, id)];
  }
  putInTask(rec: InTask): InTask {
    const next = this.stamped(rec);
    (this.msg().in ??= {})[inTaskKey(rec.origin, rec.id)] = next;
    this.save();
    return next;
  }
  patchInTask(origin: string, id: string, patch: Partial<Omit<InTask, 'id' | 'origin' | 'key' | 'teamId'>>): InTask | undefined {
    const k = inTaskKey(origin, id);
    const cur = this.data.messaging?.in?.[k];
    if (!cur) return undefined;
    const next = Store.patched<InTask>(cur, patch);
    this.msg().in![k] = next;
    this.save();
    return next;
  }

  /** Every task record, both directions (a task inside one installation appears in both lists). */
  messagingTasks(): { out: OutTask[]; in: InTask[] } {
    return { out: Object.values(this.data.messaging?.out ?? {}), in: Object.values(this.data.messaging?.in ?? {}) };
  }

  /** Open tasks with no message for longer than `idleMs`: they end `failed: expired` on this side (D8, D10). */
  idleOpenTasks(idleMs: number, now = Date.now()): { out: OutTask[]; in: InTask[] } {
    const idle = (t: { state: OutTask['state']; updatedAt: string }) => isOpen(t) && now - Date.parse(t.updatedAt) > idleMs;
    const { out, in: inc } = this.messagingTasks();
    return { out: out.filter(idle), in: inc.filter(idle) };
  }

  /** A conversation's marks (D14); a copy, empty when it has none. */
  getMarks(key: string): Marks {
    const m = this.data.messaging?.marks?.[key];
    return m ? Object.fromEntries(Object.entries(m).map(([d, h]) => [d, [...h]])) : {};
  }
  setMarks(key: string, marks: Marks): void {
    const empty = !Object.keys(marks).length;
    if (empty && !this.data.messaging?.marks?.[key]) return;
    const all = (this.msg().marks ??= {});
    if (empty) delete all[key];
    else all[key] = marks;
    this.save();
  }

  /** The domain a peer agent's card or messages named (D14), when learned. */
  peerDomain(agent: string): string | undefined {
    return this.data.messaging?.domains?.[agent];
  }
  learnDomain(agent: string, domain: string): void {
    if (this.data.messaging?.domains?.[agent] === domain) return;
    (this.msg().domains ??= {})[agent] = domain;
    this.save();
  }

  getHeld(id: string): HeldMessage | undefined {
    return this.data.messaging?.held?.[id];
  }
  putHeld(rec: HeldMessage): HeldMessage {
    const next = this.stamped(rec);
    (this.msg().held ??= {})[rec.id] = next;
    this.save();
    return next;
  }
  patchHeld(id: string, patch: Partial<Pick<HeldMessage, 'card'>>): HeldMessage | undefined {
    const cur = this.data.messaging?.held?.[id];
    if (!cur) return undefined;
    const next = Store.patched<HeldMessage>(cur, patch);
    this.msg().held![id] = next;
    this.save();
    return next;
  }
  deleteHeld(id: string): boolean {
    if (!this.data.messaging?.held?.[id]) return false;
    delete this.data.messaging.held[id];
    this.save();
    return true;
  }
  listHeld(): HeldMessage[] {
    return Object.values(this.data.messaging?.held ?? {});
  }

  /** Messages on their way into a conversation (D11): recorded before the transport is acked. */
  putDelivery(rec: DeliveryRecord): DeliveryRecord {
    const next = this.stamped(rec);
    (this.msg().deliveries ??= {})[rec.uuid] = next;
    this.save();
    return next;
  }
  patchDelivery(uuid: string, patch: Partial<Pick<DeliveryRecord, 'injected' | 'at'>>): void {
    const cur = this.data.messaging?.deliveries?.[uuid];
    if (!cur) return;
    this.msg().deliveries![uuid] = Store.patched<DeliveryRecord>(cur, patch);
    this.save();
  }
  deleteDelivery(uuid: string): void {
    if (!this.data.messaging?.deliveries?.[uuid]) return;
    delete this.data.messaging.deliveries[uuid];
    this.save();
  }
  listDeliveries(): DeliveryRecord[] {
    return Object.values(this.data.messaging?.deliveries ?? {});
  }

  /** Daily caps (messaging/records.ts sendCountKey / acceptCountKey). */
  askCount(key: string): number {
    return this.data.messaging?.counts?.[key] ?? 0;
  }
  /** Count one more; counters of days before `oldestDay` (YYYY-MM-DD) are dropped on the way. */
  bumpAskCount(key: string, oldestDay: string): number {
    const counts = (this.msg().counts ??= {});
    const n = (counts[key] ?? 0) + 1;
    counts[key] = n;
    for (const k of Object.keys(counts)) if (countKeyDay(k) < oldestDay) delete counts[k];
    this.save();
    return n;
  }

  /** A transport's durable records (messaging/transport.ts RecordStore), kept in state.json. */
  messagingRecords(which: 'local' | 'hub'): RecordStore {
    return {
      load: (): OutboxRecord[] => [...(this.data.messaging?.outbox?.[which] ?? [])],
      save: (records: OutboxRecord[]): void => {
        if (!records.length && !this.data.messaging?.outbox?.[which]) return;
        (this.msg().outbox ??= {})[which] = [...records];
        this.save();
      },
    };
  }

  /**
   * Housekeeping (D17): drop ended tasks whose last message is older than `maxAgeMs` (30 days), and held
   * messages that old. Open tasks are never pruned here — they end by expiry first (idleOpenTasks).
   * Change proposals that old go with them (chat-write-path D8), whatever their state: one expires at seven days
   * (proposalExpired) and is kept past that, so an Apply that comes late still finds it, is told it expired and
   * marks its card with what it proposed (the scenario "Stale").
   */
  pruneMessaging(maxAgeMs: number, now = Date.now()): number {
    const m = this.data.messaging;
    let dropped = 0;
    const old = (iso: string) => now - Date.parse(iso) > maxAgeMs;
    for (const map of [m?.out, m?.in] as (Record<string, OutTask | InTask> | undefined)[]) {
      for (const [k, t] of Object.entries(map ?? {})) {
        if (!isOpen(t) && old(t.updatedAt)) {
          delete map![k];
          dropped++;
        }
      }
    }
    for (const [k, h] of Object.entries(m?.held ?? {})) {
      if (old(h.createdAt)) {
        delete m!.held![k];
        dropped++;
      }
    }
    if (this.data.toolNeeds) {
      const before = this.data.toolNeeds.length;
      this.data.toolNeeds = this.listToolNeeds(now);
      dropped += before - this.data.toolNeeds.length;
    }
    for (const [k, p] of Object.entries(this.data.changeProposals ?? {})) {
      if (old(p.at)) {
        delete this.data.changeProposals![k];
        dropped++;
      }
    }
    if (dropped) this.save();
    return dropped;
  }

  // Drop auto-review dedup entries older than maxAgeMs. A pruned entry could in principle
  // re-review a PR that's STILL open months later — rare, and a fresh review of such a
  // long-liver is arguably useful; keep the horizon long (90d) rather than track PR state.
  pruneReviewedPrs(maxAgeMs: number, now = Date.now()): number {
    const reviewed = this.data.reviewedPrs ?? {};
    let dropped = 0;
    for (const [key, iso] of Object.entries(reviewed)) {
      const t = Date.parse(iso);
      if (Number.isFinite(t) && now - t > maxAgeMs) {
        delete reviewed[key];
        dropped++;
      }
    }
    if (dropped) this.save();
    return dropped;
  }
}
