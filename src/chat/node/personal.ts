// A holder may trust one admitted web node to attest its own OIDC operator. This is a separate,
// expiring grant. Never interpret a room's Speaker, org membership or an email as that grant.
import { readFileSync } from 'node:fs';
import { installPath } from '../../paths.js';
import { formatNodeThing } from '../../messaging/protocol.js';
import { Refused, type NodeLink } from '../../messaging/nodelink.js';
import { localOwner, ownerBlocked } from '../../org/ownerlogin.js';
import { ownerOf, type Owner } from '../../org/owner.js';
import type { Context } from '../../org/orgs.js';
import type { Session } from '../web/auth.js';
import type { WebConfig } from '../../config.js';
import type { FileAsk } from './files.js';

export interface Grant {
  /** A direct grant is bound to the exact assignment at each end. No issuer or subject crosses the link. */
  owner?: { orgKey: string; person:string; viewer:number; holder:number; user:string };
  role: 'holder' | 'viewer';
  peer: string;
  key: string;
  org: string;
  via: string;
  project: string;
  driver: 'host' | 'sandbox';
  issuer?: string;
  subject?: string;
  until: number;
}
export interface PersonalRequest {
  issuer?: string;
  subject?: string;
  project: string;
  op: 'read' | 'post' | 'press' | 'file' | 'info' | 'activity' | 'ensemble';
  payload?: unknown;
  room?: true;
  thread?: string;
  after?: number;
  text?: string;
  id?: string;
  files?: string[];
  file?: FileAsk;
  action?: string;
  value?: string;
}
export type PersonalHandler = (g: Grant, request: PersonalRequest, valid: () => boolean, owner?:Owner) => unknown;
export interface PersonalRoute {
  serve?: PersonalHandler;
  ensemble?: PersonalHandler;
}
export const ensemblePath = () => installPath('ensemble-access.json');
export const reject = (): never => {
  throw new Refused('not allowed');
};
export const reference = (g: Grant) => 'personal:' + g.peer + ':' + g.project;
export function grant(link: Pick<NodeLink, 'known'>, path = installPath('personal-access.json')): Grant | undefined {
  try {
    const g: Grant = JSON.parse(readFileSync(path, 'utf8'));
    if (
      !Number.isSafeInteger(g.until) ||
      g.until <= Date.now() ||
      !g.key ||
      (g.owner !== undefined ? (!g.owner?.orgKey || !g.owner.person || !g.owner.user || !Number.isSafeInteger(g.owner.viewer) ||
       !Number.isSafeInteger(g.owner.holder) || g.via!==g.project || g.issuer!==undefined || g.subject!==undefined) :
       (!g.issuer || !g.subject)) ||
      ![g.project, g.peer, g.org, g.via].every((x) => typeof x === 'string' && /^[a-z0-9][a-z0-9_-]*$/.test(x)) ||
      !['host', 'sandbox'].includes(g.driver) ||
      (g.driver === 'sandbox' && g.via !== g.project) ||
      link.known().nodes[g.peer]?.sign !== g.key
    )
      return;
    return g;
  } catch {
    return;
  }
}
// Probe only the access decision after both peers reconnect. It cannot read history or start a turn.
export async function probe(link: NodeLink, cfg: WebConfig, operator: (u: string) => boolean) {
  const g = grant(link);
  if (!g || g.owner || g.role !== 'viewer' || cfg.auth !== 'oidc' || cfg.oidc?.issuer !== g.issuer || !g.subject || !operator(g.subject)) return;
  const personal: PersonalRequest = { op: 'info', issuer: g.issuer, subject: g.subject, project: g.project };
  const out = await link.send(
    g.peer,
    { act: 'open', on: formatNodeThing({ kind: 'project', name: g.via, node: g.peer }), input: { personal }, deadline: Date.now() + 15000 },
    { org: g.org },
  );
  return 'ok' in out && out.result === 'personal-v1';
}
// A diagnostic only. Both nodes verify the confirmed device assignment. No signed-in browser
// is synthesised and the holder cannot read the ledger or launch a turn for this operation.
export async function probeEnsemble(link:NodeLink, cfg:WebConfig, operator:(u:string)=>boolean, ctx:OwnerContext) {
  const g = grant(link,ensemblePath());
  if (!g?.owner || g.role !== 'viewer' || g.driver !== 'sandbox') return;
  if (!boundGrant(g,ctx,cfg,operator)) return false;
  const personal: PersonalRequest = {op:'ensemble',project:g.project,payload:{op:'info'}};
  const out = await link.send(g.peer,{
    act:'open', on:formatNodeThing({kind:'project',name:g.project,node:g.peer}),
    input:{personal,webOwner:g.owner.viewer},deadline:Date.now()+15000,
  },{org:g.org});
  return 'ok' in out && out.result === 'ensemble-v1';
}
export interface OwnerContext {
  dir:string;
  contexts(): readonly Context[];
  me(): {name:string;key:string}|undefined;
}

/** Never use a roster row with another machine's key, a later generation or a stale web confirmation. */
export function boundGrant(g:Grant,ctx:OwnerContext|undefined,web:WebConfig,operator:(u:string)=>boolean,verified?:Owner) {
  const b=g.owner;
  const c=ctx?.contexts().find(x=>x.name===g.org && x.key===b?.orgKey);
  const me=ctx?.me();
  if(!b || !ctx || !c || !me || me.key!==c.admission.key || me.name!==c.admission.name || ownerBlocked(ctx.dir,c,g.key)) return false;
  const remote=ownerOf(c,{key:g.key,name:g.peer}), local=localOwner(ctx.dir,c,web,b.user,operator);
  if (!local?.confirmed || !remote || remote.person!==b.person || local.row.person!==b.person) return false;
  if (g.role==='holder' && (!verified || verified.key!==remote.key || verified.name!==remote.name ||
      verified.person!==remote.person || verified.generation!==remote.generation)) return false;
  return g.role==='holder' ? local.row.generation===b.holder && remote.generation===b.viewer :
    local.row.generation===b.viewer && remote.generation===b.holder;
}

export function viewer(link: NodeLink, cfg: WebConfig, operator: (u: string) => boolean, s: Session,ctx?:OwnerContext,room=false, path?:string) {
  const g = grant(link,path);
  if (!g || g.role !== 'viewer' || (room && !g.owner)) return;
  const eligible=()=>g.owner ? s.user===g.owner.user && boundGrant(g,ctx,cfg,operator) :
    cfg.auth==='oidc' && cfg.oidc?.issuer===g.issuer && s.user===g.subject && operator(s.user);
  if(!eligible()) return;
  const valid=()=>JSON.stringify(grant(link,path))===JSON.stringify(g) && eligible();
  return {
    g, room,
    conv: reference(g)+(room?':room':''),
    async call(req: Omit<PersonalRequest, 'issuer' | 'subject' | 'project'>) {
      if (!valid()) return;
      const personal: PersonalRequest = { ...req, ...(room?{room:true}:{}),
        ...(!g.owner && {issuer:g.issuer,subject:s.user}),project:g.project };
      const out = await link.send(
        g.peer,
        {
          act: 'open',
          on: formatNodeThing({ kind: 'project', name: g.via, node: g.peer }),
          input: { personal,...(g.owner && {webOwner:g.owner.viewer}) },
          deadline: Date.now() + 15000,
        },
        { org: g.org },
      );
      if ('ok' in out && valid()) return out.result;
    },
  };
}
export function permits(g: Grant | undefined, from: string, org: string | undefined, via: string, r: PersonalRequest) {
  return (
    !!g &&
    !g.owner && r.op!=='ensemble' && r.room===undefined && r.thread===undefined &&
    g.role === 'holder' &&
    g.peer === from &&
    g.org === org &&
    g.via === via &&
    g.project === r.project &&
    g.issuer === r.issuer &&
    g.subject === r.subject &&
    g.until > Date.now()
  );
}
