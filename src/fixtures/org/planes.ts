// One node's plane for the tests of its chats (src/org/chat.test.ts, src/org/webjoin.test.ts): a scratch installation with
// its own key file, one project and a named operator, `createPlane` over it as the composition root builds it with
// `RULES=1`, and the hub's page played by hand: `atHubPage` follows a sign-in's address as a browser does and returns
// what the hub would hand the node (a `signin` frame's answer). Organisations are held through the real `orgs.ts`.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join as pathJoin } from 'node:path';
import type { NodeCode } from '../../org/admission.js';
import { tokenOf } from '../../org/admission.js';
import { join as joinOrg } from '../../org/orgs.js';
import { parseSignInAnswer, signInNode, type SignInAnswer } from '../../messaging/protocol.js';
import { generateKeyFile } from '../../messaging/seal.js';
import { createPlane, type Plane } from '../../plane.js';
import { loadProjects } from '../../projects.js';
import { Store } from '../../state.js';
import type { FakeIdp } from './fakeprovider.js';
import type { TestOrg } from './orgs.js';

export interface PlaneWorld {
  plane: Plane;
  dir: string;
  /** What an admission names. */
  me: NodeCode;
}
export interface PlaneOptions {
  /** A fresh directory for it is made here. */
  scratch: string;
  name?: string;
  now: () => number;
  /** The network of its sign-ins. */
  fetch?: typeof fetch;
  /** The organisations it holds, each by an admission of its own. */
  holds?: TestOrg[];
  /** Its hub's address, `wss://hub.example` unless said; `undefined` for none. */
  hub?: string | undefined;
  /** It runs the machine's own web chat too, whose one person is an operator. */
  own?: boolean;
}
let serial = 0;
export async function planeWorld(o: PlaneOptions): Promise<PlaneWorld> {
  const name = o.name ?? 'server';
  const dir = pathJoin(o.scratch, `${name}-${++serial}`);
  mkdirSync(dir);
  const keys = generateKeyFile();
  writeFileSync(pathJoin(dir, 'hub-key.json'), JSON.stringify(keys), { mode: 0o600 });
  const path = pathJoin(dir, 'projects.config.json');
  writeFileSync(path, JSON.stringify({ projects: [{ slug: 'shop', repos: ['Bluefin/shop'] }] }));
  writeFileSync(pathJoin(dir, 'state.json'), JSON.stringify({ projects: {}, operators: [{ user: 'U0OWEN', by: 'U0OWEN', at: '2026-12-01T10:00:00.000Z' }] }));
  const me = { name, key: keys.signing.public };
  for (const org of o.holds ?? []) {
    const r = joinOrg(tokenOf(org.entry, org.admit(me)), { dir, me, rules: true, now: o.now });
    assert.ok(r.ok, r.ok ? '' : r.why);
  }
  const hub = 'hub' in o ? o.hub : 'wss://hub.example';
  const plane = (await createPlane({
    cfg: { rules: true, operatorControls: true, messaging: { installation: name, ...(hub ? { hub: { url: hub, keyPath: pathJoin(dir, 'hub-key.json') } } : {}) } as never },
    store: new Store(pathJoin(dir, 'state.json')), reg: { current: loadProjects(path, {}) }, tz: 'UTC', env: { AVEN_DIR: dir }, clock: o.now, ...(o.fetch ? { fetch: o.fetch } : {}),
    surfaces: [{ name: 'slack', home: () => 'T0BLUEFIN' }, ...(o.own ? [{ name: 'web' as const, home: () => 'local', isOperator: () => true, onePerson: 'local' }] : [])],
  }))!;
  return { plane, dir, me };
}

/** The browser follows a sign-in's address and goes on at the hub's page: what the hub hands the node its state names. */
export async function atHubPage(idp: FakeIdp, url: URL, node = 'server'): Promise<SignInAnswer> {
  const res = await idp.fetch(url, { redirect: 'manual' });
  const back = new URL(res.headers.get('location')!);
  assert.equal(`${back.origin}${back.pathname}`, 'https://hub.example/signin');
  const answer = parseSignInAnswer(Object.fromEntries(back.searchParams));
  assert.ok(answer, 'an answer the page hands on');
  assert.equal(signInNode(answer.state), node);
  return answer;
}
