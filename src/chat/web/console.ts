// The operator side of the web console. A node picture is a separate, less privileged
// read model. Do not put an instruction, a draft, a ticket or a tool schema into that API.
import { previewStart, type StartInput } from '../../agentstart.js';
import { asksFor } from '../../changeconfig.js';
import { sameTools } from '../../changes.js';
import { FactStore } from '../../facts.js';
import { gitIdentityOf } from '../../github.js';
import { projectGitHub } from '../../githubaccess.js';
import { attributionSettings } from '../../gitidentity.js';
import { hostCwd } from '../../hostproject.js';
import type { InstallationResult } from '../../installationlink.js';
import type { OrgNav } from '../../org/webjoin.js';
import type { NodePicture } from '../../picture.js';
import type { Plane } from '../../plane.js';
import { projectCwd } from '../../project.js';
import { sourcesTimezone } from '../../sources/mcp.js';
import { routineGuard } from '../../routineguard.js';
import { needRow, proposalRow, toolMatrix } from '../../toolmatrix.js';
import type { SharedDeps } from '../root.js';
import type { ProposalCard } from '../views.js';

interface Dependencies extends Pick<SharedDeps, 'cfg' | 'store' | 'reg' | 'changes' | 'inspection'> {
  plane: Pick<Plane, 'authority' | 'tools' | 'installations'>;
  person: (user: string) => string;
  facts?: Pick<FactStore, 'dependsOnRepos'>;
}

export type AgentConsole = ReturnType<typeof agentConsole>;
export type ConsoleData = NonNullable<ReturnType<AgentConsole['read']>>;
export type ActionResult = { ok: true; text: string } | { ok: false; why: string };

// Older registries can contain two conventional projects with the same slug.
// The writer addresses projects by slug, so neither is a safe selection.
function unique<T extends { slug: string }>(projects: readonly T[], slug: string) {
  const found = projects.filter(p => p.slug === slug);
  return found.length === 1 ? found[0] : undefined;
}

export function agentConsole({ cfg, store, reg, plane, changes, inspection, person, facts = new FactStore() }: Dependencies) {
  // A node picture is also available to readers with a "see" rule. Every console
  // operation, including the initial catalogue, requires a current local operator.
  const operator = (user: string) => plane.authority.facts(Date.now()).operator(person(user));
  const revision = () => store.getConfigLoaded()?.fingerprint;
  const writable = () => changes && cfg.configWrites && changes.config.read().ok ? revision() : undefined;

  function read(pic: NodePicture, user: string, waiting: ProposalCard[], nav?: OrgNav) {
    const authority = plane.authority.facts(Date.now());
    if (!authority.operator(person(user))) return;
    const bySlug = new Map<string, typeof reg.current.projects[number] | undefined>();
    for (const p of reg.current.projects) bySlug.set(p.slug, bySlug.has(p.slug) ? undefined : p);
    const orgOf = (name: string) => authority.projectOrg({ kind: 'project', name }) || undefined;
    const tools = toolMatrix(pic, {
      projects: reg.current.projects.filter(p => bySlug.get(p.slug)),
      cached: plane.tools.cached, kept: inspection?.kept,
      projectCalls: (slug, name) => plane.authority.projectCalls(slug, name),
    });
    const projects = pic.inventory.projects.map(p => {
      const execution = pic.execution?.find(x => x.slug === p.slug);
      const project = bySlug.get(p.slug);
      const names = p.tools?.map(t => t.holder ? t.holder + '/' + t.name : t.name) ?? [];
      return {
        slug: p.slug, agent: execution?.agent, driver: execution?.driver, org: project ? orgOf(p.slug) : p.organisation,
        ...(!project ? { ambiguous: true } : {}),
        model: p.settings?.model?.value, effort: p.settings?.effort?.value, repos: p.repos, flow: p.gitFlow,
        proposes: p.served.some(s => s.server === 'host' && !s.declared && s.proposes),
        team: !!project?.ensemble, tools: names,
      };
    });
    const proposals = waiting.map(card => ({
      project: card.project, node: card.node, row: bySlug.get(card.project) ? proposalRow(pic, tools, card) : -1,
      label: card.edits.map(e => 'plug' in e ? 'Connect ' + e.plug : 'unplug' in e ? 'Disconnect ' + e.unplug :
        'define' in e ? 'Define ' + e.define.name : 'add' in e ? 'Add project ' + e.add.slug : 'Undo').join(' · '),
      goal: store.getProposal(card.id)?.goal,
    }));
    // A project may have moved to another organisation after the request was made.
    // Its operator can still dismiss the old request but it no longer marks a connection.
    const needs = changes ? store.listToolNeeds().map(n => ({
      row: bySlug.get(n.slug) && orgOf(n.slug) === n.org ? needRow(tools, n) : -1,
      id: n.id, project: n.slug, entry: n.entry, method: n.method, count: n.count,
      last: n.last, goal: n.goal, planned: n.planned,
    })) : [];
    return {
      node: pic.node, at: pic.at, pending: pic.inventory.config?.status === 'pending',
      revision: writable(), projects, tools, proposals, needs,
      installations: plane.installations?.list(pic, person(user), nav) ?? [], addOrganisation: !!nav?.add,
    };
  }

  function start(pic: NodePicture, user: string, request: StartInput) {
    if (!operator(user)) return;
    const p = unique(reg.current.projects, request.slug);
    const inventory = unique(pic.inventory.projects, request.slug);
    if (!p || p.ensemble || !inventory) return;
    const doors = pic.doors?.projects.find(d => d.slug === p.slug);
    const run = pic.execution?.find(e => e.slug === p.slug);
    const host = p.driver === 'host';
    const settings = store.getProjectSettings(p.slug);
    const routines = store.listRoutines({ slug: p.slug });
    const local = projectGitHub(cfg, p.githubAuth);
    return previewStart(p, {
      session: {
        cwd: host ? hostCwd(p.hostDir, '<host-home>') : projectCwd(cfg, p.slug, p.repos),
        ...(host ? { hostFilesRoot: '<project-files>' } : {}),
        github: local.github.kind, dependencies: host ? [] : facts.dependsOnRepos(p.slug),
        sourcesEnabled: p.sources !== undefined, messagingSend: p.messaging?.send === true,
        ...(p.agent === 'codex' ? { codex: attributionSettings(gitIdentityOf(local)) } : {}),
      },
      web: !!doors?.web, slack: !!doors?.slack, teams: !!doors?.teams, whatsapp: !!doors?.whatsapp,
      pollers: !!inspection?.pollers, hookListener: !!inspection?.hookListener(),
      ready: new Set(run?.hooks.filter(h => h.ready).map(h => h.name)),
      asana: cfg.asana?.tag, youtrack: cfg.youtrack?.label, englishTaggers: !!cfg.youtrack?.englishTaggers.length,
      defaultSurface: inspection?.defaultSurface,
      fileSurfaces: pic.doors?.surfaces.filter(s => inspection?.filesOn(s)) ?? [],
      ...(settings?.autoReview && settings.autoReviewChannel ? {
        autoReview: { surface: settings.autoReviewSurface, since: settings.autoReviewSince, effort: settings.autoReviewEffort ?? 'med' },
      } : {}),
      proposes: inventory.served.some(s => s.server === 'host' && !s.declared && s.proposes),
      sourcesZone: inventory.served.some(s => s.server === 'sources' && !s.declared) ? sourcesTimezone() : undefined,
      outbox: cfg.outboundFiles, guard: routineGuard, routines,
      ...(host ? { hostRoutines: new Set(routines.filter(r => inspection?.hostRoutine(r)).map(r => r.id)) } : {}),
      versions: store.allChats().filter(c => c.slug === p.slug && c.sessionId).map(c => c.instructions),
      now: new Date(pic.at),
    }, request);
  }

  /** No arbitrary configuration document, hostname, permission or remote project can be
   * submitted here. Delegate the chosen local project's edit to the audited chat writer.
   * Another node may answer asynchronously, so check the version again under the write. */
  async function change(pic: NodePicture, user: string, body: unknown, active: () => boolean): Promise<ActionResult> {
    const no = (why: string): ActionResult => ({ ok: false, why });
    if (!operator(user) || !changes || !cfg.configWrites) return no('Configuration changes are unavailable.');
    if (!body || typeof body !== 'object' || Array.isArray(body)) return no('Invalid change.');
    const { slug, entry, action, revision: seen } = body as Record<string, unknown>;
    if (Object.keys(body).some(k => !['slug', 'entry', 'action', 'revision'].includes(k)) ||
        typeof slug !== 'string' || typeof entry !== 'string' || (action !== 'plug' && action !== 'unplug')) return no('Invalid tool change.');
    const stale = 'Configuration changed. Refresh the console and review this connection again.';
    if (!seen || seen !== writable()) return no(stale);
    const p = unique(reg.current.projects, slug);
    const destination = unique(pic.inventory.projects, slug);
    const row = toolMatrix(pic, { projects: reg.current.projects }).find(r => r.entry === entry &&
      (r.kind === 'shared' || r.kind === 'memory' || (r.kind === 'remote' && !!r.org && r.org === destination?.organisation)));
    if (!p || p.ensemble || !destination || !row) return no('This connection is not available.');
    const before = [...(p.tools ?? [])];
    if (before.includes(entry) !== (action === 'unplug')) return no(stale);
    if (action === 'plug' && (row.problem || !row.eligible?.includes(slug))) return no('Resolve the tool conflict or missing settings first.');
    const who = person(user);
    const asks = asksFor({ project: { kind: 'project', name: slug }, edit: action === 'plug' ? { plug: entry } : { unplug: entry } },
      { from: pic.node, person: who, speaker: who }, []);
    const result = await changes.change(asks, 'chat', undefined, file => {
      const current = unique(file.projects, slug);
      return active() && operator(user) && seen === revision() && current && sameTools(before, current.tools ?? []) ? undefined : stale;
    });
    return result.ok ? { ok: true, text: result.text } : no(result.why);
  }

  function decideNeed(user: string, id: string, plan: boolean) {
    return !!changes && operator(user) && store.decideToolNeed(id, plan);
  }

  async function installation(pic: NodePicture, user: string, body: unknown): Promise<InstallationResult> {
    if (!operator(user) || !plane.installations) return { ok: false, why: 'Installation access is unavailable.' };
    return plane.installations.request(pic, person(user), body);
  }

  return { operator, read, start, change, decideNeed, installation };
}
