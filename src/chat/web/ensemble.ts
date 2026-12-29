import type { WebConfig } from '../../config.js';
import { installPath } from '../../paths.js';
import { Ensemble } from '../../ensemble/engine.js';
import { Refusal } from '../../ensemble/profile.js';
import { Ledger, type Request } from '../../ensemble/store.js';
import type { Provider } from '../../ensemble/provider.js';
import { ownsPrivateHistory } from '../../org/ownerlogin.js';
import { resolveBySlug, type ProjectConfig, type RegistryRef } from '../../projects.js';
import type { SharedDeps } from '../root.js';
import { boundGrant, ensemblePath, reject, viewer, type PersonalHandler } from '../node/personal.js';
import type { Session } from './auth.js';
import { labelReader } from './checklabels.js';
import { briefReader, inspectBrain } from './projectcontext.js';

export interface Workspace {
  slug: string;
  peer?: string;
  path: string;
  call: (request: Request) => Promise<unknown>;
}

export function workspaces(
  web: WebConfig,
  reg: RegistryRef,
  operator: (user: string) => boolean,
  plane: SharedDeps['plane'],
  provider: Provider,
  path = installPath('data/ensembles/board.sqlite'),
) {
  const local = () => reg.current.projects.filter((p) => p.ensemble && operator(p.ensemble.operator));
  const labels = labelReader(path);
  const brief = briefReader(path);
  let host: Ensemble | undefined;
  const start = () => {
    if (!host && local().length) {
      host = new Ensemble(new Ledger(path, Date.now, provider.historySpend), provider, local);
      host.start();
    }
  };
  const act = (p: ProjectConfig, input: unknown, authorised: () => boolean) => {
    if (!authorised()) return reject();
    const a = input as Request;
    if (!a || typeof a !== 'object' || Array.isArray(a) || typeof a.op !== 'string' || JSON.stringify(a).length > 16000) return reject();
    if (a.op === 'info') return 'ensemble-v1';
    start();
    if (!host) return reject();
    try {
      if (a.op === 'brain') {
        return inspectBrain(p, a.topic)
          .catch(() => ({ error: 'Project notes unavailable.' }))
          .then((result) => (authorised() ? result : reject()));
      }
      if (a.op === 'read') {
        const view = host.db.read(p, a);
        return {
          ...view,
          checkLabels: labels(p, view.run),
          brief: brief(p),
          canInspectBrain: true,
          canArchive: view.run?.controls.accept === true,
        };
      }
      const result = host.db.command(p, a);
      host.tick();
      return result;
    } catch (e) {
      if (e instanceof Refusal) return { error: e.message };
      throw e;
    }
  };

  const serve: PersonalHandler = (g, request, valid, verified) => {
    const p = resolveBySlug(reg.current, g.project);
    const me = plane?.me();
    if (
      !p?.ensemble ||
      !me ||
      !plane ||
      !g.owner ||
      g.role !== 'holder' ||
      g.driver !== 'sandbox' ||
      p.ensemble.operator !== g.owner.user ||
      !operator(g.owner.user) ||
      p.organisation !== g.org ||
      request.op !== 'ensemble' ||
      request.project !== p.slug ||
      request.thread !== undefined ||
      request.room !== undefined
    )
      return reject();
    const owner = g.owner;
    return act(
      p,
      request.payload,
      () =>
        resolveBySlug(reg.current, g.project) === p &&
        boundGrant(g, plane, web, operator, verified) &&
        valid() &&
        ownsPrivateHistory(plane.dir, 'ensemble:' + p.slug, owner.orgKey, me.key, owner.person),
    );
  };

  const list = (s: Session): Workspace[] => {
    if (!operator(s.user)) return [];
    const result: Workspace[] = local()
      .filter((p) => p.ensemble!.operator === s.user)
      .map((p) => ({
        slug: p.slug,
        path: '/ensemble/' + p.slug,
        call: async (a) => act(p, a, () => operator(s.user) && resolveBySlug(reg.current, p.slug) === p),
      }));
    const remote = plane && viewer(plane.link, web, operator, s, plane, false, ensemblePath());
    if (remote?.g.owner && remote.g.driver === 'sandbox') {
      const { peer, project: slug } = remote.g;
      result.push({ slug, peer, path: '/ensemble/' + peer + '/' + slug, call: (a) => remote.call({ op: 'ensemble', payload: a }) });
    }
    return result;
  };
  return { start, stop: () => host?.stop(), serve, list };
}
