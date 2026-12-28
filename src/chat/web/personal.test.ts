import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { grant, permits, type Grant, type PersonalRequest } from '../node/personal.js';
import { History } from './history.js';
import { servePersonal } from './personal.js';
import { upload } from '../node/files.js';

const g: Grant = {
  role: 'holder',
  peer: 'mini',
  key: 'pinned',
  org: 'bluefin',
  via: 'shop',
  project: 'desk',
  driver: 'host',
  issuer: 'issuer',
  subject: 'subject',
  until: Date.now() + 60000,
};
const r: PersonalRequest = { op: 'read', issuer: g.issuer, subject: g.subject, project: g.project };
test('pin, subject, issuer, peer, expiry and project are conjunctive', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'personal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'grant');
  writeFileSync(file, JSON.stringify(g));
  const read = (sign: string) => grant({ known: () => ({ nodes: { mini: { sign } } }) } as never, file);
  assert.deepEqual(read(g.key), g);
  assert.equal(read('replacement'), undefined);
  const allowed = (diff: Partial<Grant>) => permits({ ...g, ...diff }, 'mini', 'bluefin', 'shop', r);
  assert.ok(allowed({}));
  for (const d of [
    { peer: 'other' },
    { subject: 'other' },
    { issuer: 'other' },
    { until: 0 },
    { org: 'other' },
    { project: 'other' },
    { via: 'other' },
  ])
    assert.ok(!allowed(d));
});
test('private web posts from either end share the binding and file store, revoke blocks queued work', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'personal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const history = new History(dir);
  const c = history.conversation('pc:local:desk');
  c.append({ t: 'post', id: 'm1', text: 'prior', by: { id: 'local' } });
  c.append({ t: 'post', id: 'm2', text: 'elsewhere', visibleTo: 'stranger' });
  const calls: unknown[][] = [];
  let pending: { channel: string; ts: string; done?: boolean } | undefined;
  const presses: unknown[] = [];
  const serve = servePersonal({
    cfg: { auth: 'none', org: 'local', maxFileMb: 1 },
    operator: () => true,
    history,
    filesRoot: dir,
    core: { actions: { answer_q: async (a: unknown) => { presses.push(a); } } },
    reg: { current: { projects: [{ slug: 'desk', driver: 'host' }] } },
    engine: {
      questions: { get: (qid: string) => qid === 'q1' ? pending : undefined },
      liveTurn: async (...a: unknown[]) => {
        calls.push(a);
      },
    },
  } as never);
  let valid = true;
  const ask = (v: Partial<PersonalRequest>) => serve(g, { ...r, ...v }, () => valid);
  const f = await upload(async (file) => ask({ op: 'file', file }), 'web:me', 'note.txt', Buffer.from('abc'));
  const post = { op: 'post' as const, id: randomUUID(), text: 'continue', files: [f.id] };
  const reply = ask(post) as { id: string };
  assert.deepEqual(ask(post), reply);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][4], 'dm:pc:local:desk:desk');
  const id = c.message(reply.id)!.files![0].id;
  assert.equal(ask({ op: 'file', file: { op: 'get', msg: reply.id, id, offset: 0 } }), 'YWJj');
  assert.deepEqual(
    (ask({}) as { messages: { text: string }[] }).messages.map((m) => m.text),
    ['prior', 'continue'],
  );
  assert.deepEqual(ask({ op: 'activity' }), { at: '' }, 'no unread for own posts or a message for someone else');
  c.append({ t: 'post', id: 'm3', view: { kind: 'answer', markdown: 'reply' } });
  assert.deepEqual(ask({ op: 'activity' }), { at: c.message('m3')!.updatedAt });
  c.append({ t: 'post', id: 'm4', view: { kind: 'question', qid: 'q1', questions: [], picks: [], multi: false, done: false } });
  const press = () => ask({ op:'press', id:'m4', action:'answer_q', value:JSON.stringify({ qid:'q1', qi:0, oi:0 }) });
  assert.throws(press, 'the registry hides local approvals');
  pending = { channel: 'room:desk', ts: 'm4' };
  assert.throws(press);
  pending = { channel: c.conv, ts: 'm5' };
  assert.throws(press);
  pending = { channel: c.conv, ts: 'm4', done: true };
  assert.throws(press);
  assert.equal(presses.length, 0);
  pending.done = false;
  assert.equal(await press(), true);
  assert.equal(presses.length, 1);
  valid = false;
  assert.throws(() => ask({ op: 'activity' }));
  assert.throws(() => ask({}));
  assert.equal((calls[0][8] as { personalAccess: () => boolean }).personalAccess(), false);
});

test('a direct grant preserves room threads and isolates private history, stale controls and other accounts',async t=>{
  const {localOwner,blockOwner}=await import('../../org/ownerlogin.js');
  const {testOrg}=await import('../../fixtures/org/orgs.js');
  const {newOrgKey}=await import('../../org/admission.js');
  const {issueOwners}=await import('../../org/owner.js');
  const dir=mkdtempSync(join(tmpdir(),'node-owner-web-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const org=testOrg('bluefin'),person='owen@bluefin.example';
  const holder={name:'desk',key:newOrgKey().public,person,generation:1};
  const mini={name:'mini',key:newOrgKey().public,person,generation:1};
  const c={name:'bluefin',own:true as const,key:org.id,id:org.id,entry:org.entry,at:org.entry.at,admission:org.admit(holder),
    owners:issueOwners(org.entry,[holder,mini],org.key)};
  const cfg={auth:'none' as const,org:'local',bind:'127.0.0.1',baseUrl:'http://127.0.0.1',operators:['local'],maxFileMb:1};
  const grant:Grant={role:'holder',peer:'mini',key:mini.key,org:'bluefin',driver:'host',via:'desk',project:'desk',
    owner:{person,viewer:1,holder:1,user:'local',orgKey:org.id},until:Date.now()+60000};
  const history=new History(dir), calls:unknown[][]=[];
  const chat=history.conversation('room:desk');
  chat.append({t:'post',id:'r1',text:'existing room'});
  chat.append({t:'post',id:'r2',text:'hidden',visibleTo:'local'});
  const dm=history.conversation('pc:local:desk');
  dm.append({t:'post',id:'p1',text:'private'});
  const serve=servePersonal({cfg,history,operator:()=>true,filesRoot:dir,ctx:{dir,me:()=>holder,contexts:()=>[c]},
    reg:{current:{projects:[{slug:'desk',driver:'host'}]}},engine:{liveTurn:async(...a:unknown[])=>{calls.push(a)}}} as never);
  const call=(req:Partial<PersonalRequest>,from=mini)=>serve(grant,{op:'read',project:'desk',...req},()=>true,from);
  assert.throws(()=>call({}));
  localOwner(dir,c,cfg,'local',()=>true)!.save(true);
  assert.throws(()=>call({},{...mini,generation:2}));
  assert.throws(()=>call({},{...mini,key:holder.key}));
  assert.deepEqual((call({room:true}) as {messages:{id:string}[]}).messages.map(m=>m.id),['r1']);
  assert.deepEqual((call({}) as {messages:{id:string}[]}).messages.map(m=>m.id),['p1']);
  const reply={op:'post' as const,room:true as const,thread:'r1',text:'continue',id:randomUUID()};
  assert.deepEqual(call(reply),call(reply));
  assert.equal(calls.length,1);
  assert.equal(calls[0][4],'thread:r1');
  assert.equal(chat.thread('r1').length,2);
  assert.throws(()=>call({...reply,thread:'r2'}));
  assert.throws(()=>call({...reply,thread:'p1'}));
  blockOwner(dir,c,mini.key,true);
  assert.throws(()=>call({room:true}));
  assert.equal((calls[0][8] as {personalAccess:()=>boolean}).personalAccess(),false);
});
