import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import { codeOf, entryHolds, newOrgKey } from './admission.js';
import { admit, create, join, orgStatus, remove, setOwner, setProvider, takeEntry } from './orgs.js';
import { issueOwners, ownerOf, readOwners } from './owner.js';
import { blockOwner, localOwner, ownsPrivateHistory } from './ownerlogin.js';
import { providerAt, testOrg } from '../fixtures/org/orgs.js';
const email='owen@example.org';
function setup(t:{after:(f:()=>void)=>void}) {
  const node=(name:string)=>{
    const dir=mkdtempSync(path(tmpdir(),'node-owner-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    return {dir,me:{name,key:newOrgKey().public},rules:true,log:{info(){},warn(){}}};
  };
  const keeper=node('desk'), mini=node('mini'), server=node('server');
  assert.ok(create('bluefin',keeper).ok);
  const c=()=>orgStatus(keeper)[0];
  const assign=(who:typeof mini,person:string|null)=>setOwner('bluefin',who.me,person,c().entry.sig,keeper);
  const result=admit('bluefin',codeOf(mini.me),keeper,email);
  assert.ok(result.ok);
  assert.ok(join(result.token,mini).ok);
  assert.ok(admit('bluefin',codeOf(server.me),keeper).ok);
  return {keeper,mini,server,c,assign};
}
test('signed rows follow a specific entry and only that entry can gain a late extension',t=>{
  const {keeper,mini,server,c,assign}=setup(t);
  const before=c();
  assert.ok(entryHolds(before.entry));
  assert.equal(ownerOf(before,server.me),undefined);
  assert.equal(ownerOf(before,mini.me)?.person,email);
  assert.equal(readOwners(before.entry,{...before.owners,rows:[{...before.owners!.rows[0],person:'sam@example.org'}]}),undefined);
  assert.equal(readOwners(before.entry,{...before.owners,v:2}),undefined);
  assert.ok(takeEntry(before.entry,mini,before.owners));
  assert.ok(assign(keeper,email).ok);
  const after=c();
  assert.equal(ownerOf(after,keeper.me)?.person,email);
  assert.deepEqual(ownerOf(after,mini.me),ownerOf(before,mini.me));
  assert.equal(readOwners(after.entry,before.owners),undefined);
  assert.ok(takeEntry(after.entry,mini));
  assert.equal(orgStatus(mini)[0].owners,undefined);
  assert.ok(takeEntry(after.entry,mini,after.owners));
  assert.equal(takeEntry(before.entry,mini,before.owners),undefined);
  assert.equal(setOwner('bluefin',mini.me,null,before.entry.sig,keeper).ok,false);
  assert.equal(setOwner('bluefin',mini.me,null,after.entry.sig,mini).ok,false);
  assert.equal(assign(keeper,email).ok,true);
  assert.equal(c().entry.number,after.entry.number);
  assert.equal(setProvider('bluefin',providerAt('https://id.example'),keeper).ok,false);
  assert.ok(remove('bluefin','mini',keeper).ok);
  assert.equal(ownerOf(c(),mini.me),undefined);
  assert.equal(ownerOf(c(),keeper.me)?.person,email);
  assert.ok(admit('bluefin',codeOf(mini.me),keeper).ok);
  assert.equal(ownerOf(c(),mini.me),undefined);
});
test('the signed list is bounded and unique by device key and name', () => {
  const org = testOrg('bluefin');
  const rows = Array.from({ length: 64 }, (_, i) => ({
    name: 'desk-' + i, key: newOrgKey().public, person: email, generation: 1,
  }));
  const signed = issueOwners(org.entry, rows, org.key)!;
  assert.equal(readOwners(org.entry, signed)?.rows.length, 64);
  assert.equal(readOwners(org.entry, { ...signed, rows: [...signed.rows].reverse() }), undefined);
  const invalid = [
    [...rows, { ...rows[0], key: newOrgKey().public, name: 'extra' }],
    [rows[0], { ...rows[1], key: rows[0].key }],
    [rows[0], { ...rows[1], name: rows[0].name }],
    [{ ...rows[0], generation: org.entry.number + 1 }],
    rows.map(r => ({ ...r, person: 'owen@' + ('x'.repeat(52) + '.').repeat(3) + 'example.org' })),
  ];
  for (const list of invalid) assert.throws(() => issueOwners(org.entry, list, org.key));
  assert.throws(() => issueOwners(org.remove(rows[0]), rows, org.key));
  assert.throws(() => issueOwners(org.provider(providerAt('https://id.example')), [rows[1]], org.key));
});

test('only the confirmed account, issuer, stay and generation are usable and local denial wins',t=>{
  const {keeper,c,assign}=setup(t);
  assert.ok(assign(keeper,email).ok);
  const web={auth:'oidc', operators:[email], oidc:{issuer:'https://login.example'}} as const;
  const login=(user='id',ctx=c(),cfg:unknown=web)=>localOwner(keeper.dir,ctx,cfg as never,user,()=>true);
  assert.equal(login()?.confirmed,false);
  login()!.save(true);
  assert.ok(login()?.confirmed);
  assert.equal(login('somebody'),undefined);
  assert.equal(login('id',c(),{...web,operators:['*']}),undefined);
  assert.equal(login('id',c(),{...web,oidc:{issuer:'https://other.example'}}),undefined);
  assert.equal(login('id',{...c(),at:'another stay'})?.confirmed,false);
  blockOwner(keeper.dir,c(),keeper.me.key,true);
  assert.equal(login(),undefined);
  blockOwner(keeper.dir,c(),keeper.me.key,false);
  assert.ok(assign(keeper,null).ok);
  assert.equal(login(),undefined);
  assert.ok(assign(keeper,email).ok);
  assert.equal(login()?.confirmed,false);
  login()!.save(true);
  login()!.save(false);
  assert.equal(login()?.confirmed,false);
  assert.ok(assign(keeper,'sam@example.org').ok);
  assert.equal(login(),undefined, 'disconnect cannot transfer the private journal');
  assert.ok(assign(keeper,email).ok);
  assert.equal(login()?.confirmed,false, 'same account can confirm a new generation');
});

test('a pilot login cannot be rebound to a replacement owner, even before its first new confirmation', t => {
  const {keeper,c,assign}=setup(t);
  const cfg = { auth:'none', operators:['local'], bind:'127.0.0.1', baseUrl:'http://127.0.0.1' } as const;
  const login=()=>localOwner(keeper.dir,c(),{...cfg, operators:['local']},'local',()=>true);
  assert.ok(assign(keeper,email).ok);
  login()!.save(true);
  const pin = readdirSync(keeper.dir).find(file => file.startsWith('owner-history-'))!;
  rmSync(path(keeper.dir, pin));
  assert.ok(login()?.confirmed);
  assert.ok(assign(keeper,'sam@example.org').ok);
  assert.equal(login(),undefined);
  assert.ok(assign(keeper,email).ok);
  assert.equal(login()?.confirmed,false);
  login()!.save(true);
  login()!.save(false);
  assert.ok(assign(keeper,'sam@example.org').ok);
  assert.equal(login(),undefined);
  const owns = (org: string, holder: string, person: string) => ownsPrivateHistory(keeper.dir, 'pc:local:desk', org, holder, person);
  assert.ok(owns('bluefin', 'holder', email));
  assert.ok(owns('bluefin', 'holder', email));
  assert.ok(!owns('other', 'holder', email));
  assert.ok(!owns('bluefin', 'replacement', email));
  assert.ok(!owns('bluefin', 'holder', 'sam@example.org'));
});
