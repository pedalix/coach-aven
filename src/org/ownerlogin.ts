// Device-local consent. Neither the login subject nor its digest belongs in a node introduction.
// Hash all the immutable coordinates so an old confirmation cannot follow a name, issuer or stay.
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WebConfig } from '../config.js';
import { ownerOf } from './owner.js';
import { writeAtomic, type Pin } from './orgs.js';

type Login = Pick<WebConfig, 'auth'|'operators'|'oidc'|'bind'|'baseUrl'>;
const hash = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const file = (dir: string, c:Pin) => join(dir, 'owner-login-'+c.key+'.json');
const denial = (dir: string,c:Pin,key:string) => join(dir,'owner-deny-'+hash([c.key,key])+'.json');

// Disconnect removes consent, never ownership of existing history. This marker grants
// no access. It only prevents reuse of a login or journal for a different identity.
function sameIdentity(dir: string, scope: string[], identity: string[], claim: boolean): boolean {
  const path = join(dir, 'owner-history-' + hash(scope) + '.json');
  const stamp = hash(identity);
  try {
    return JSON.parse(readFileSync(path, 'utf8')).stamp === stamp;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return false;
    if (!claim) return true;
    try {
      writeFileSync(path, JSON.stringify({ stamp }), { flag: 'wx', mode: 0o600 });
      return true;
    } catch { return false; }
  }
}

export function ownsPrivateHistory(dir: string, conv: string, org: string, holder: string, person: string): boolean {
  return sameIdentity(dir, ['private', conv], [org, holder, person], true);
}
export function ownerBlocked(dir:string,c:Pin,key:string):boolean {
  try { readFileSync(denial(dir,c,key)); return true; }
  catch(e) { return (e as NodeJS.ErrnoException).code !== 'ENOENT'; }
}
export function blockOwner(dir:string,c:Pin,key:string,block:boolean) {
  if(block) writeAtomic(denial(dir,c,key), {blocked:true});
  else rmSync(denial(dir,c,key), {force:true});
}
export function localOwner(dir:string, c:Pin, web:Login, user:string, operator:(u:string)=>boolean) {
  const row=ownerOf(c,c.admission);
  if (!row || !operator(user) || !user || ownerBlocked(dir,c,row.key)) return;
  if (web.auth==='oidc') {
    if (!web.oidc?.issuer || web.operators.length!==1 || web.operators[0]==='*') return;
  } else {
    if(user!=='local') return;
    if(web.auth==='none' && (web.bind!=='127.0.0.1' || web.operators.length!==1 || web.operators[0]!=='local')) return;
  }
  const matches = (claim: boolean) => sameIdentity(dir, ['login', c.key, user], [row.person, web.auth, web.oidc?.issuer ?? ''], claim);
  if (!matches(false)) return;
  const forStay = (stay: string, node: string, generation: number) =>
    hash([c.key,stay,node,row.name,generation,row.person,web.auth,web.oidc?.issuer,user]);
  const stamp=forStay(c.at, row.key, row.generation);
  const path=file(dir,c);
  let current:string|undefined;
  try {
    const saved=JSON.parse(readFileSync(path,'utf8'));
    current=saved.stamp;
    if(typeof current !== 'string') return;
    // The pilot stored only the old stamp. Prove it describes this same person
    // before allowing a fresh confirmation for a later assignment.
    if (current !== forStay(saved.stay, saved.node, saved.generation)) return;
  } catch(e) { if ((e as NodeJS.ErrnoException).code!=='ENOENT') return; }
  return {row,stamp,confirmed:current===stamp,
    save(connected:boolean) {
      if (!connected && current !== stamp) return;
      if (!matches(true)) throw new Error('This login is bound to another owner or cannot be saved.');
      if(connected) writeAtomic(path, {stamp,stay:c.at,generation:row.generation,node:row.key});
      else rmSync(path,{force:true});
    }};
}
