import { test } from 'node:test';
import assert from 'node:assert/strict';
import { machine, join, listing, hubLists, T0, codeOf, sealDo } from '../fixtures/messaging/nodes.js';
import { testOrg } from '../fixtures/org/orgs.js';
import { issueOwners } from '../org/owner.js';
import { admit, decide } from './link.js';
import { formatNodeThing, type WireAsk } from './protocol.js';

test('a sealed web ask identifies only its assigned signer and generation, without a provider sign-in', async()=>{
  const org=testOrg('bluefin'), desk=machine('desk'), mini=machine('mini'), server=machine('server');
  for(const node of [desk,mini,server]) join(node,org);
  hubLists(org.id,[listing(desk,T0),listing(mini,T0),listing(server,T0)],desk,mini,server);
  const owner={...codeOf(mini),person:'owen@example.org',generation:1};
  desk.orgs.bluefin.owners=issueOwners(org.entry,[owner],org.key);
  const request={webOwner:1,personal:{project:'shop',op:'read'}};
  const ask:WireAsk={deadline:T0+5000,on:formatNodeThing({kind:'project',node:desk.name,name:'shop'}),act:'open',input:request};
  const run=async (from=mini,patch:Partial<WireAsk>={})=>{
    const payload={org:org.id,domain:from.name,marks:{},depth:0,box:from.keys.encryption.public,admission:{...from.orgs.bluefin.admission},ask:{...ask,...patch}};
    const wire=sealDo(from,{to:'desk',box:desk.keys.encryption.public,payload});
    const o=admit(wire,desk,{},T0);
    assert.ok(o.ok);
    assert.equal(admit(wire,desk,o.seen,T0).ok,false);
    let ran=false;
    await decide(o,desk,{verify:async()=>undefined,check:(a,p)=>{
      assert.deepEqual(p.webOwner,owner);
      assert.equal(p.signIn,undefined);
      assert.equal(a.person,owner.person);
      return {ok:true,by:'owner'};
    },act:async()=>{ran=true;return {ok:true}},record(){}},T0);
    return ran;
  };
  assert.ok(await run());
  const ensemble={...request,personal:{...request.personal,op:'ensemble',payload:{op:'read'}}};
  assert.ok(await run(mini,{input:ensemble}));
  assert.equal(await run(server,{input:ensemble}),false);
  assert.equal(await run(mini,{input:{...ensemble,personal:{...ensemble.personal,project:'wrong'}}}),false);
  assert.equal(await run(server),false);
  assert.equal(await run(mini,{input:{...request,webOwner:2}}),false);
  assert.equal(await run(mini,{input:{...request,personal:{...request.personal,op:'approve'}}}),false);
  assert.equal(await run(mini,{session:{id:'s',project:'shop'}}),false);
  assert.equal(await run(mini,{speaker:'other'}),false);
  delete desk.orgs.bluefin.owners;
  assert.equal(await run(),false);
});
