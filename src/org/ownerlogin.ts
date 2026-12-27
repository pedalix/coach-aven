// Device-local consent. Neither the login subject nor its digest belongs in a node introduction.
// Hash all the immutable coordinates so an old confirmation cannot follow a name, issuer or stay.
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { WebConfig } from '../config.js';
import { ownerOf } from './owner.js';
import { writeAtomic, type Pin } from './orgs.js';

type Login = Pick<WebConfig, 'auth'|'operators'|'oidc'|'bind'|'baseUrl'>;
const hash = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const file = (dir: string, c:Pin) => join(dir, 'owner-login-'+c.key+'.json');
const denial = (dir: string,c:Pin,key:string) => join(dir,'owner-deny-'+hash([c.key,key])+'.json');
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
  const stamp=hash([c.key,c.at,row.key,row.name,row.generation,row.person,web.auth,web.oidc?.issuer,user]);
  const path=file(dir,c);
  let current:string|undefined;
  try {
    current=JSON.parse(readFileSync(path,'utf8')).stamp;
    if(typeof current !== 'string') return;
  } catch(e) { if ((e as NodeJS.ErrnoException).code!=='ENOENT') return; }
  // Another login cannot replace a live confirmation by opening the dialog.
  if(current && current!==stamp) {
    const saved=JSON.parse(readFileSync(path,'utf8'));
    if(saved.stay===c.at && saved.generation===row.generation && saved.node===row.key) return;
  }
  return {row,stamp,confirmed:current===stamp,
    save(connected:boolean) {
      if(connected) writeAtomic(path, {stamp,stay:c.at,generation:row.generation,node:row.key});
      else if(current===stamp) rmSync(path,{force:true});
    }};
}
