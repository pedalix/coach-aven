// The control plane of a running bot (docs/architecture.md), composed in ONE place: what `RULES=1` adds, each part
// from the module that owns it. The chat root calls `createPlane` once, after every surface is prepared and before
// the engine exists. Without the flag it returns undefined, and nothing of the plane is read, written or started:
// the bot is today's.
//
//   who    the organisations the node holds (`src/org/node.ts`): `orgs.json`, read at start, at `/aven reload` and
//          when the command line says it changed; their sign-ins, renewed on the minute sweep.
//   rule   the journal of written rules and the record of decided asks (`rulesAtBoot`, `src/ruletable.ts`), with the
//          boot stop where everyone would be the node's operator.
//   ask    the node's authority (`src/authority.ts`): the one object every way in asks — the chat's commands, the
//          command line through the bot, a session's tool call, another node.
//   door   the command line's requests to the running bot (`control/`, `src/control.ts`): ONE loop, and each part
//          answers the requests it owns (`onRequest`), so no second listener and no request two parts both take.
//
// Facts come from the node, never from the ask: this module is where each provider the authority reads is plugged
// in. A provider that a later part owns answers "none" until that part is built into the plane.
import { randomUUID } from 'node:crypto';
import type { Config } from './config.js';
import { serve } from './control.js';
import { createAuthority, type Authority, type Link, type Organisations, type ToolEdits } from './authority.js';
import { log } from './log.js';
import { readContexts, type Context } from './org/node.js';
import { installDir } from './paths.js';
import { unjoined, type RegistryRef } from './projects.js';
import type { RecordLog } from './record.js';
import { rulesAtBoot, staysOf, type NodeSettings, type RuleJournal, type Surface } from './ruletable.js';
import type { Store } from './state.js';
import type { ChatDriverName } from './chat/drivers.js';

/** A chat surface as the plane reads it: late-bound, because a surface resolves its home after it is prepared. */
export interface PlaneSurface {
  name: ChatDriverName;
  home(): string | undefined;
  /** The surface's own named operators (Teams, the web); absent where the driver names nobody (Slack). */
  isOperator?: (user: string | undefined) => boolean;
}

export interface PlaneDeps {
  cfg: Pick<Config, 'rules' | 'operatorControls' | 'messaging'>;
  store: Store;
  reg: RegistryRef;
  /** The surfaces the installation runs, its default one first. */
  surfaces: readonly PlaneSurface[];
  /** The installation's time zone: the ends and the dates `rules` shows. */
  tz: string;
  env?: Record<string, string | undefined>;
  clock?: () => number;
  /** What the parts built after the authority plug in (the link between nodes, the changes of the configuration). */
  link?: Link;
  toolEdits?: ToolEdits;
}

export interface Plane {
  /** This node's name: `INSTALLATION_ID`. */
  node: string;
  authority: Authority;
  journal: RuleJournal;
  record: RecordLog;
  /** The organisations the node holds, as last read. */
  contexts(): readonly Context[];
  /** Read `orgs.json` again: at `/aven reload`, and when the command line says it changed. */
  reload(): Promise<void>;
  /** The command line asks the running bot (`control/`): the part that owns the request's `op` answers it. Naming an `op` twice is a mistake of the composition. */
  onRequest(op: string, answer: (body: unknown) => unknown): void;
  /** Stop what the plane runs (the requests' loop): at shutdown, and in tests. */
  stop(): void;
}

/** What a command reads when the running bot has no part for its request: an older bot, or a part that is switched off. */
export const UNKNOWN_REQUEST = 'the running bot does not answer this request: it is older than the command, or the part that answers it is switched off';

/**
 * The organisations as the authority reads them. A project's organisation is its `organisation` field whether or not
 * the node has joined it: a thing of an organisation nobody here can speak for is closed to every organisation's word,
 * never open to all of them. The sign-ins another node proved are the link's to say; none until it is plugged in.
 */
export function organisationsOf(reg: RegistryRef, node: string, contexts: () => readonly Context[], proven?: Organisations['validSignIns']): Organisations {
  return {
    holds: (org) => contexts().some((c) => c.name === org),
    validSignIns: (by, org, from) => (proven && by === node && contexts().some((c) => c.name === org) ? proven(by, org, from) : []),
    projectOrg: (p) => (p.node === undefined || p.node === node ? (reg.current.projects.find((x) => x.slug === p.name)?.organisation ?? '') : ''),
  };
}

/**
 * Build the plane, or nothing. Throws (the boot's to print, and to exit on) where `RULES=1` would start with everyone
 * as the node's operator (`namedOperatorsStop`) or `orgs.json` cannot be read.
 */
export async function createPlane(deps: PlaneDeps): Promise<Plane | undefined> {
  const { cfg, store, reg } = deps;
  const env = deps.env ?? process.env;
  const dir = installDir(env);
  // With the rules off the node counts none of its organisations, and says so once if it holds any (D12).
  let contexts: readonly Context[] = await readContexts({ dir, rules: cfg.rules });
  // The surfaces, read at each ask: a home resolved late, an operator named since.
  const surfaces = (): Surface[] =>
    deps.surfaces.map((s) => ({ name: s.name, ...(s.home() ? { home: s.home()! } : {}), ...(s.isOperator ? { operators: s.isOperator } : {}) }));
  const rules = rulesAtBoot(cfg.rules, store, { surfaces: surfaces(), operatorControls: cfg.operatorControls }, env);
  if (!rules) return undefined;

  const node = cfg.messaging.installation;
  const clock = deps.clock ?? Date.now;
  for (const line of unjoined(reg.current, contexts.map((c) => c.name))) log.warn(line);
  /** The organisations held, as the table reads them: each with its operators group and when the present stay began (the pin's `at`). */
  const held = (): NonNullable<NodeSettings['contexts']> => contexts.map((c) => ({ org: c.name, operators: c.entry.operators, since: Date.parse(c.at) || 0 }));
  const authority = createAuthority({
    settings: {
      installation: node,
      get surfaces() {
        return surfaces();
      },
      operatorControls: cfg.operatorControls,
      get contexts() {
        return held();
      },
    },
    registry: () => reg.current,
    state: store,
    journal: rules.journal,
    record: rules.record,
    clock,
    tz: deps.tz,
    organisations: organisationsOf(reg, node, () => contexts),
    ...(deps.link ? { link: deps.link } : {}),
    ...(deps.toolEdits ? { toolEdits: deps.toolEdits } : {}),
  });
  /**
   * A rule about an organisation lasts one stay in it (session-authority D3): at each read of the contexts, the
   * written rules that name an organisation the node left, or that are older than its present stay there, are taken
   * back with a line each. The table leaves them out with or without that line (`fold`), so a journal that cannot be
   * written costs the trail, never the rule.
   */
  const takeBack = (): void => {
    try {
      const now = clock();
      const fell = rules.journal.takeBack(staysOf({ contexts: held() }), authority.facts(now), now, randomUUID);
      if (fell) log.info(`rules: ${fell} written rule(s) taken back: they name an organisation ${node} left, or are older than its present stay there`);
    } catch (e) {
      log.error(`rules: could not write the take-back of rules that outlived an organisation: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  takeBack();
  // The requests' loop: nothing is created by it (the command leaves `control/`), and a request no part owns is said so.
  const requests = new Map<string, (body: unknown) => unknown>();
  const control = serve((body) => {
    const op = (body as { op?: unknown } | null)?.op;
    const answer = typeof op === 'string' ? requests.get(op) : undefined;
    return answer ? answer(body) : { ok: false, text: UNKNOWN_REQUEST };
  }, env);
  log.info(`rules: on for ${node}: ${rules.journal.read().length} journal line(s), ${contexts.length} organisation(s)`);
  return {
    node,
    authority,
    journal: rules.journal,
    record: rules.record,
    contexts: () => contexts,
    async reload() {
      contexts = await readContexts({ dir, rules: true });
      for (const line of unjoined(reg.current, contexts.map((c) => c.name))) log.warn(line);
      takeBack();
    },
    onRequest(op, answer) {
      if (requests.has(op)) throw new Error(`plane: two parts answer the request \`${op}\``);
      requests.set(op, answer);
    },
    stop: () => control.stop(),
  };
}
