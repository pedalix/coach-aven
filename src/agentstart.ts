// An operator's view of an ordinary new session. All runtime input comes from the
// caller. No delivery, ticket, chat, identity, repository or MCP is fetched here.
import { sourcesInstructions } from '../snapshot/plain/sources-mcp.mjs';
import { hookFrame } from './hooks.js';
import { PROPOSE_INSTRUCTIONS } from './hosttools.js';
import { outboxPreamble } from './outbox.js';
import { promptSource, type ProjectConfig } from './projects.js';
import { investigationPrompt, reviewPrompt, routineFraming } from './prompts.js';
import { githubRepos } from './repohost.js';
import { routinePrompt, type RoutineGuard } from './routineguard.js';
import { scrubText } from './scrub.js';
import { instructionVersion, sessionPrompt, type PromptContext, type SessionVersion } from './sessionprompt.js';
import type { RoutineRecord } from './state.js';

export interface StartContext {
  session: PromptContext;
  web: boolean;
  slack: boolean;
  teams: boolean;
  whatsapp: boolean;
  pollers: boolean;
  hookListener: boolean;
  ready: ReadonlySet<string>;
  asana?: string;
  youtrack?: string;
  defaultSurface?: string;
  fileSurfaces: string[];
  autoReview?: { surface?: string; effort: 'low' | 'med' | 'high'; since?: string };
  englishTaggers: boolean;
  proposes: boolean;
  sourcesZone?: string;
  outbox: boolean;
  guard: RoutineGuard;
  routines: RoutineRecord[];
  hostRoutines?: ReadonlySet<string>;
  /** A process's most recent open. Older records have no version. No conversation or person goes to the page. */
  versions: (SessionVersion | undefined)[];
  now: Date;
}

type Kind = 'web' | 'slack' | 'teams' | 'whatsapp' | 'hook' | 'asana' | 'youtrack' | 'review' | 'task' | 'report';
export interface StartRoute {
  id: string;
  kind: Kind;
  title: string;
  state: 'configured' | 'off' | 'template';
  condition: string;
  result: string;
  source: string;
  /** A field operators can draft. No URL, secret variable or delivery destination. */
  field?: string;
}
const isChat = (k: Kind) => k === 'web' || k === 'slack' || k === 'teams' || k === 'whatsapp';
const isTicket = (k: Kind) => k === 'asana' || k === 'youtrack';

export function startRoutes(p: ProjectConfig, ctx: StartContext): StartRoute[] {
  // A team assignment has a per-member prompt, a different model and different tools.
  if (p.ensemble) return [];
  const host = p.driver === 'host';
  const chat = (kind: 'web' | 'slack' | 'teams' | 'whatsapp', title: string): StartRoute => ({
    id: kind, title, kind, state: ctx[kind] ? 'configured' : 'off',
    condition: (ctx[kind] ? 'Message in a project conversation. Access and write rules are checked on arrival.' : 'No project room on this surface.') +
      (host ? ' A host session requires a node operator.' : ''),
    result: 'Reply in the conversation. The request, project instructions and permissions govern actions.',
    source: 'src/turn.ts · doTurn',
  });
  const result: StartRoute[] = [chat('web', 'Web chat')];
  if (ctx.slack) result.push(chat('slack', 'Slack'));
  if (ctx.teams) result.push(chat('teams', 'Teams'));
  if (ctx.whatsapp) result.push(chat('whatsapp', 'WhatsApp'));
  if (!host) {
    if (!p.hooks?.length) result.push({
      id: 'hook', kind: 'hook', title: 'Webhook', state: 'template',
      condition: 'No webhook configured. A hook needs a project entry, a signing secret and a running listener.',
      result: 'A separate session reads the signed payload as data. NOTHING_TO_REPORT suppresses delivery of the reply.',
      source: 'src/hooks.ts · hookFrame', field: 'hooks[example].prompt',
    });
    for (const hook of p.hooks ?? []) {
      const ready = ctx.ready.has(hook.name);
      const why = !ctx.hookListener ? 'Listener inactive. ' : !ready ? 'Signing secret unavailable. ' : '';
      result.push({
        id: 'hook/' + hook.name, kind: 'hook', title: 'Webhook · ' + hook.name,
        state: ctx.hookListener && ready ? 'configured' : 'off',
        condition: why + 'POST /hooks/' + p.slug + '/' + hook.name + ' with a valid signature, recent timestamp, unique delivery and room in the queue.',
        result: 'One separate session per delivery. Only requested changes. NOTHING_TO_REPORT suppresses delivery of the reply.',
        source: 'src/hooks.ts · hookFrame', field: 'hooks[' + hook.name + '].prompt',
      });
    }
    for (const kind of ['asana', 'youtrack'] as const) {
      const asana = kind === 'asana';
      const mapped = asana ? p.asanaProjects : p.youtrackProjects;
      const why = !ctx.pollers ? 'Pollers inactive. ' : !ctx[kind] ? 'Tracker not connected. ' :
        !mapped?.length ? 'Project mapping missing. ' : '';
      result.push({
        id: kind, kind, title: asana ? 'Asana' : 'YouTrack', state: why ? 'off' : 'configured',
        condition: why + (asana ? 'An incomplete task on a mapped Asana board.' :
          'An unresolved issue with a mapped YouTrack prefix.') +
          (ctx[kind] ? ' Tag “' + scrubText(ctx[kind]).text + '”.' : '') +
          (mapped?.length ? ' ' + (asana ? 'Boards' : 'Prefixes') + ' · ' + mapped.map(s => scrubText(s).text).join(', ') + '.' : '') +
          ' A new flag or re-tag needs an available delivery channel.',
        result: asana ? 'Read-only analysis for developers. Verify the cause and propose a minimal fix.' :
          'Read-only explanation and next step for support. Use the ticket language.' + (ctx.englishTaggers ? ' Selected taggers request English.' : ''),
        source: 'src/prompts.ts · investigationPrompt',
      });
    }
    if (githubRepos(p.repos).length) result.push({
      id: 'review', kind: 'review', title: 'PR review', state: 'template',
      condition: 'Manual review of a GitHub pull request in this project. The example uses #42 at medium effort.',
      result: 'Read-only review. Report verified findings in chat without posting on the PR.',
      source: 'src/prompts.ts · reviewPrompt',
    });
    if (ctx.autoReview && githubRepos(p.repos).length) result.push({
      id: 'review/auto', kind: 'review', title: 'Automatic PR review', state: ctx.pollers ? 'configured' : 'off',
      condition: (!ctx.pollers ? 'Pollers inactive. ' : '') + 'New open GitHub pull requests' +
        (ctx.autoReview.since ? ' after ' + ctx.autoReview.since : '') + '. Skips drafts, previous reviews and the bot’s own PRs.',
      result: 'Read-only review at ' + ctx.autoReview.effort + ' effort. Findings go to the configured chat.',
      source: 'src/prompts.ts · reviewPrompt',
    });
  }
  for (const r of ctx.routines) {
    if (r.slug !== p.slug || (r.kind && r.kind !== 'report' && r.kind !== 'task')) continue;
    const task = r.kind === 'task';
    const ownerAllowed = !host || !!ctx.hostRoutines?.has(r.id);
    result.push({
      id: 'routine/' + r.id, kind: task ? 'task' : 'report', title: (task ? 'Task · ' : 'Report · ') + r.id,
      state: ctx.pollers && r.enabled && ownerAllowed ? 'configured' : 'off',
      condition: r.cron + ' · ' + r.tz + (ctx.pollers ? r.enabled ? '' : ' · paused' : ' · scheduler inactive') +
        (!ownerAllowed ? '. A host routine requires a named operator in the home workspace.' : '') +
        (ctx.guard.enabled ? '. Delivery guard enabled.' : ''),
      result: task ? 'The task may edit or commit when instructed.' : 'Post a read-only digest.',
      source: 'src/prompts.ts · routineFraming', field: 'Routine ' + r.id + ' · prompt',
    });
  }
  return result;
}

export interface StartInput {
  slug: string;
  route?: string;
  sample?: string;
  projectDraft?: string;
  routeDraft?: string;
  english?: boolean;
}

/** Never accept an arbitrary server, template, path, config object or destination from the browser. */
export function startInput(body: unknown): StartInput | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  const b = body as Record<string, unknown>;
  if (Object.keys(b).some(k => !['slug', 'route', 'projectDraft', 'routeDraft', 'sample', 'english'].includes(k))) return;
  if (typeof b.slug !== 'string' || !b.slug || b.slug.length > 255) return;
  if (b.english !== undefined && typeof b.english !== 'boolean') return;
  for (const k of ['route', 'projectDraft', 'routeDraft', 'sample']) {
    const s = b[k];
    if (s !== undefined && (typeof s !== 'string' || !s.trim() || s.includes('\0') || s.length > (k === 'route' ? 350 : 48_000))) return;
  }
  return b as unknown as StartInput;
}

function example(kind: Kind) {
  if (kind === 'hook') return JSON.stringify({ event: 'payment.pending', order: 1038, minutes: 24 }, null, 2);
  if (isTicket(kind)) return 'Payment was confirmed but order 1038 still shows “Awaiting payment”.';
  if (isChat(kind)) return 'Why does order 1038 still show “Awaiting payment”? Explain the next step for support.';
  return '';
}

/** The inputs for the sample are fixtures. A ticket's text and a webhook body are never taken from the journals. */
function firstMessage(route: StartRoute, p: ProjectConfig, ctx: StartContext, sample: string, instruction: string, english: boolean) {
  const { kind } = route;
  if (kind === 'hook') return hookFrame({
    slug: p.slug, hook: route.id.slice(5) || 'example', prompt: instruction,
    delivery: 'example-1038', receivedAt: ctx.now.toISOString(), body: sample,
  });
  if (isTicket(kind)) {
    const asana = kind === 'asana';
    return investigationPrompt({
      id: asana ? '12001038' : 'SHOP-1038', summary: 'Order still pending after payment',
      description: sample, comments: '[Customer] Refreshing did not help.',
    }, '', {
      tracker: asana ? 'Asana' : 'YouTrack', audience: asana ? 'developers' : 'support',
      ...(!asana && english && ctx.englishTaggers ? { flaggedBy: 'Example reviewer', replyLanguage: 'English' } : {}),
    });
  }
  if (kind === 'review') return reviewPrompt(githubRepos(p.repos)[0], 42, route.id === 'review/auto' ? ctx.autoReview?.effort : 'med');
  if (kind === 'task' || kind === 'report') {
    const r = ctx.routines.find(r => r.slug === p.slug && route.id === 'routine/' + r.id)!;
    // The guard normally adds the previous run's failure or summary. Those belong to its own conversation.
    return routinePrompt(routineFraming(kind), { ...r, prompt: instruction, lastReason: undefined, lastSummary: undefined },
      { mode: 'scheduled', slot: ctx.now }, ctx.guard, ctx.now);
  }
  return sample;
}

export function recentVersions(versions: StartContext['versions'], current: string) {
  const known = versions.filter((v): v is SessionVersion => !!v).sort((a, b) => b.at.localeCompare(a.at));
  return {
    matching: known.filter(v => v.project === current).length,
    previous: known.filter(v => v.project !== current).length,
    unknown: versions.length - known.length,
    latest: known.slice(0, 10).map(v => ({ at: v.at, project: v.project.slice(0, 12), system: v.system.slice(0, 12), current: v.project === current })),
  };
}

export function previewStart(p: ProjectConfig, ctx: StartContext, input: StartInput) {
  if (input.slug !== p.slug) return;
  const routes = startRoutes(p, ctx);
  const route = input.route === undefined ? routes.find(r => r.state === 'configured') ?? routes[0] : routes.find(r => r.id === input.route);
  if (!route || (input.routeDraft !== undefined && !route.field)) return;
  const sample = example(route.kind);
  if (input.sample !== undefined && !sample) return;
  const hook = p.hooks?.find(h => 'hook/' + h.name === route.id);
  const routine = ctx.routines.find(r => r.slug === p.slug && 'routine/' + r.id === route.id);
  const configured = hook?.prompt ?? routine?.prompt ?? (route.id === 'hook' ? 'Report delayed payments. Do not retry the transaction.' : '');
  // Ticket delivery falls back to another configured chat if the primary room cannot
  // be reached. This is a sample on the first configured surface, never a channel lookup.
  const primary = ctx.defaultSurface ?? 'web';
  const delivery = [primary, ...(p.deliverTo ?? [])].find(s => ctx[s as 'web' | 'slack' | 'teams' | 'whatsapp']);
  const surface = isChat(route.kind) ? route.kind : route.kind === 'hook' ? undefined :
    isTicket(route.kind) ? delivery ?? primary : route.id === 'review/auto' ? ctx.autoReview?.surface ?? primary : routine?.surface ?? primary;
  const session: PromptContext = { ...ctx.session, outbox: ctx.outbox && !!surface && ctx.fileSurfaces.includes(surface) };
  // The built-in Git example contains this literal placeholder. Preserve that literal
  // only. Real credentials still pass through the same detectors as all other input.
  const placeholder = 'x-access-token:<token>@github.com';
  const masked = scrubText(placeholder).text;
  const clean = (s: string) => scrubText(s).text.replaceAll(masked, placeholder);
  const project = p.systemPrompt?.trim() ?? '';
  const text = sessionPrompt({ ...p, systemPrompt: input.projectDraft ?? project }, session);
  const base = sessionPrompt({ ...p, systemPrompt: undefined }, session);
  const question = firstMessage(route, p, ctx, input.sample ?? sample, input.routeDraft ?? configured, !!input.english);
  const message = (session.outbox ? outboxPreamble('example-turn', session.hostFilesRoot) + '\n\n' : '') + question;
  const version = instructionVersion(project);
  const system = clean(text), turn = clean(message);
  return {
    routes, route: route.id, slug: p.slug, surface, files: !!session.outbox,
    // Source comes from loadProjects. Do not reopen an edited file and call its contents the live prompt.
    project: { source: promptSource(p), value: clean(project), version: version.slice(0, 12) },
    ...(route.field ? { instruction: clean(configured) } : {}),
    ...(sample ? { sample: clean(input.sample ?? sample) } : {}),
    ...(route.kind === 'youtrack' && ctx.englishTaggers ? { english: !!input.english } : {}),
    system, turn, base: clean(base), redacted: system !== text || turn !== message,
    mcp: [
      ...(ctx.proposes ? [{ server: 'host', instructions: PROPOSE_INSTRUCTIONS }] : []),
      ...(ctx.sourcesZone ? [{ server: 'sources', instructions: sourcesInstructions(ctx.sourcesZone) }] : []),
    ],
    sessions: recentVersions(ctx.versions, version),
  };
}
export type StartPreview = NonNullable<ReturnType<typeof previewStart>>;
