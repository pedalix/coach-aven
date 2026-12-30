// The operator console is a client of the ordinary node link. The local operator
// chooses a member and the holder decides each request using the proof on that
// envelope. No standing remote login, new authority, background polling or retries.
import { randomUUID } from 'node:crypto';
import type { Authority } from './authority.js';
import type { Change } from './changeconfig.js';
import { sameTools } from './changes.js';
import {
  canApply, changed, directory, installationInput, installationRequest, installationView,
  isInstallation, type Installation,
} from './installations.js';
import { Refused, type AskHandler, type NodeLink, type ProofOf, type Sent } from './messaging/nodelink.js';
import { formatNodeThing, type NodeThing } from './messaging/protocol.js';
import { openTo, type NodeTool } from './nodetools.js';
import { hasProvider } from './org/entry.js';
import type { Context } from './org/orgs.js';
import type { Proven } from './org/proof.js';
import type { OrgNav } from './org/webjoin.js';
import type { NodePicture } from './picture.js';
import type { ProjectsRegistry } from './projects.js';
import { recordLine, type RecordLog } from './record.js';
import type { Ask } from './rules.js';

type Picture = Pick<NodePicture, 'node' | 'organisations'>;
interface Dependencies {
  node: string;
  link: Pick<NodeLink, 'known' | 'online' | 'send'>;
  proofOf: ProofOf;
  contexts(): readonly Context[];
  clock(): number;
  record: Pick<RecordLog, 'write'>;
  registry(): Pick<ProjectsRegistry, 'projects' | 'tools'>;
  /** Absent when writes are disabled or disk and the running registry differ. */
  version(): string | undefined;
  ready(t: NodeTool): boolean;
}

export type InstallationResult =
  | { ok: true; view: Installation }
  | { ok: true; changed: true }
  | { ok: false; why: string };

export type Installations = Pick<ReturnType<typeof createInstallations>, 'list' | 'request'>;

const refuse = (): never => { throw new Refused('not allowed'); };
const unavailable = 'This installation or sign-in has changed. Refresh the directory before trying again.';
const uncertain = 'The change was not confirmed. Inspect this installation again before deciding whether to retry.';

export function createInstallations(d: Dependencies) {
  const { node, clock, link } = d;

  function list(pic: Picture, person: string, nav?: OrgNav) {
    return directory(pic, {
      known: link.known().nodes, online: link.online(), contexts: d.contexts(), nav,
      signedAs: c => d.proofOf(c, person, clock())?.person,
    });
  }

  function target(pic: Picture, person: string, binding: string) {
    for (const group of list(pic, person)) {
      const match = group.members.find(m => m.binding === binding);
      const ctx = d.contexts().find(c => c.name === group.org);
      if (ctx && match) return { to: match.node, org: group.org, entry: ctx.entry.number };
    }
  }

  async function request(pic: Picture, person: string, body: unknown): Promise<InstallationResult> {
    const input = installationRequest(body);
    if (!input) return { ok: false, why: 'Invalid installation request.' };
    const dest = target(pic, person, input.binding);
    if (!dest) return { ok: false, why: unavailable };
    const { to, org, entry } = dest;
    const { edit } = input;
    const on: NodeThing = edit ? { kind: 'project', name: edit.slug, node: to } : { kind: 'context', name: org, node: to };
    const ask: Ask = { id: randomUUID(), from: node, org, person, act: edit ? 'change' : 'see', on };
    let sent: Sent;
    try {
      sent = await link.send(to, {
        act: ask.act, on: formatNodeThing(on), input: { installation: 1, entry, ...(edit ? { edit } : {}) },
        deadline: clock() + 15_000,
      }, { org, person });
    } catch {
      sent = { ended: 'no answer' };
    }
    const result = 'ok' in sent ? sent.result : undefined;
    const view = !edit && isInstallation(result, to, org) ? result : undefined;
    const valid = edit ? changed(result) : !!view;
    if (!('here' in sent || 'unsent' in sent)) {
      const why = 'ended' in sent ? sent.ended : 'rejected' in sent ? 'rejected by hub' : 'unexpected installation reply';
      d.record.write(recordLine(ask, valid ? { ok: true, by: `node:${to}` } : { ok: false },
        { via: 'chat', at: clock(), ...(!valid ? { why } : {}) }));
    }
    // A reply is only for the same stay and identity. Peer-supplied refusal text
    // and transport diagnostics may refer to other organisations or accounts.
    if (!target(pic, person, input.binding)) return { ok: false, why: edit ? uncertain : unavailable };
    if ('unsent' in sent || 'rejected' in sent || 'here' in sent) return { ok: false, why: 'The request could not be sent. Check presence and sign-in.' };
    if ('ended' in sent && sent.ended === 'not a member') return { ok: false, why: edit ? uncertain : unavailable };
    if ('ended' in sent && sent.ended !== 'no answer') return { ok: false, why: edit
      ? 'The holder declined the change. Inspect again to check the current rules and connections.'
      : 'Inspection declined. The holder must support installations and allow your organisation operator account to see this context.' };
    if (edit && valid) return { ok: true, changed: true };
    if (view) return { ok: true, view };
    return { ok: false, why: edit ? uncertain : 'No usable answer from this installation. Check its connection and version.' };
  }

  /** Only a provider proof in this organisation counts. The local operator,
   * personal-device owner and other group grants never substitute for it. */
  function scoped(ask: Ask, authority: Authority, proof: Proven, input: unknown, deadline?: number) {
    const ctx = d.contexts().find(c => c.name === proof.org);
    const { signIn, org } = proof;
    const at = clock();
    const project = ask.act === 'change' && ask.on.kind === 'project';
    if (!ctx || !hasProvider(ctx.entry) || !signIn || !signIn.groups.includes(ctx.entry.operators) ||
        proof.webOwner || ask.person !== signIn.person || ask.org !== org || ask.on.node !== node || ask.from === node ||
        ask.session || ask.edit || ask.approver || (deadline !== undefined && deadline <= at) ||
        (!project && (ask.act !== 'see' || ask.on.kind !== 'context' || ask.on.name !== org))) return refuse();
    const parsed = installationInput(input, ctx.entry.number, project ? ask.on.name : undefined);
    const on = { kind: 'context' as const, name: org, node };
    if (!parsed || !authority.check({ ...ask, act: 'see', on }, 'link').ok) return refuse();
    const facts = authority.facts(at);
    const rules = authority.table(at);
    const view = installationView(d.registry(), {
      node, org, at, from: ask.from, person: signIn.person, stay: JSON.stringify([ctx.id, ctx.at, ctx.entry.number]),
      version: d.version(), ready: d.ready,
      projectOrg: name => facts.projectOrg({ kind: 'project', name }),
      opened: name => openTo(rules, 'call', { kind: 'tool', name }, org, ask.from, facts),
      writable: name => authority.check({ ...ask, act: 'change', on: { kind: 'project', name, node } }, 'link').ok,
    });
    if (!isInstallation(view, node, org)) return refuse();
    return { view, edit: parsed.edit };
  }

  const inspect: AskHandler<'see context'> = (ask, authority, proof, input, deadline) =>
    scoped(ask, authority, proof, input, deadline).view;

  const edit = (change: Change): AskHandler<'change project'> => async (ask, authority, proof, input, deadline) => {
    const { view, edit } = scoped(ask, authority, proof, input, deadline);
    if (!edit || !canApply(view, edit)) return refuse();
    const before = view.projects.find(p => p.slug === edit.slug)!.tools;
    const { act: _, edit: __, ...who } = ask;
    // The writer reads the file again, runs this precondition and decides the
    // change with the link's authority in the same turn. The link keeps its line.
    const out = await change([{ ...who, edit: edit.action === 'plug' ? { plug: edit.entry } : { unplug: edit.entry } }],
      'link', authority, file => {
        const p = file.projects.find(p => p.slug === edit.slug);
        return p && sameTools(before, p.tools ?? []) && canApply(scoped(ask, authority, proof, input, deadline).view, edit)
          ? undefined : 'This connection changed.';
      });
    if (!out.ok) return refuse();
    return { installation: 1, changed: true };
  };
  return { list, request, inspect, edit };
}
