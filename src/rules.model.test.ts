// The model's own answers, replayed against src/rules.ts.
//
// openspec/model/oracle.qnt walks the model (aven.qnt) and, in the state before every step, puts one
// question to it: is this ask allowed, does its edit fit, may the session's node let an ask leave, and
// what could each project plug in. openspec/model/gen-samples.mjs keeps the answers as
// src/fixtures/model/samples.json.gz (regenerated on purpose, never edited). Here the code must answer
// every one of them as the model did: a difference is a bug in the code or a change of the model that
// the code has not followed, and the first differing questions are printed in full.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { allowed, available, beforeAsking, fits, type Ask, type Rule } from './rules.js';
import {
  AProject, ATool, askOf, factsOf, hostOf, projectNode, projectOf, Projects, ruleOf, thingOf, Tools,
  type ModelAsk, type ModelState, type ModelThing,
} from './fixtures/model/cast.js';

interface Sample {
  state: number;
  /** The trace also put rules and sign-ins straight into the state (oracle.qnt): such a state need not be reachable. */
  seeded: boolean;
  ask: ModelAsk;
  allowed: boolean;
  fits: boolean;
  /** The model's hostAllows(session, on, speaker, approver). */
  host: { session: string; on: ModelThing; speaker: string; approver: string; allows: boolean };
  /** The projects that have a last tool edit: what `fits` reads for an undo. */
  undoable: string[];
  /** The model's `available`: every (project, tool) the project could plug in. */
  open: [project: string, tool: string][];
}
interface Fixture { model: string; states: ModelState[]; samples: Sample[] }

const fx = JSON.parse(
  gunzipSync(readFileSync(new URL('./fixtures/model/samples.json.gz', import.meta.url))).toString('utf8'),
) as Fixture;

const rulesByState = new Map<number, Rule[]>();
function rulesOf(state: number): Rule[] {
  let rules = rulesByState.get(state);
  if (!rules) rulesByState.set(state, (rules = fx.states[state].rules.map(ruleOf)));
  return rules;
}
const undo = (s: Sample): Record<string, true> => Object.fromEntries(s.undoable.map((p) => [p, true as const]));

/** Fails with the first few differing samples in full: the state is `states[<n>]` of the fixture. */
function same(what: string, diff: (s: Sample) => { model: unknown; code: unknown; asked: unknown } | undefined): void {
  const bad = fx.samples.flatMap((s, i) => {
    const d = diff(s);
    return d ? [{ sample: i, state: s.state, ...d }] : [];
  });
  assert.equal(bad.length, 0,
    `${what}: ${bad.length} of ${fx.samples.length} answers differ from the model's. The first:\n` +
    bad.slice(0, 3).map((b) => JSON.stringify(b)).join('\n'));
}

test('the samples ask enough of both answers to mean something', () => {
  const n = (f: (s: Sample) => boolean): number => fx.samples.filter(f).length;
  assert.ok(fx.samples.length >= 4000 && fx.states.length >= 500, 'too few samples: regenerate with gen-samples.mjs');
  assert.ok(n((s) => !s.seeded) >= 2000 && n((s) => s.seeded) >= 2000, 'too few samples of walked-only or of seeded traces');
  assert.ok(n((s) => !s.seeded && s.allowed) >= 300, 'too few allowed asks in states the model reaches');
  for (const act of ['Call', 'See', 'Change', 'Open', 'Watch', 'Write', 'Approve']) {
    assert.ok(n((s) => s.ask.act === act && s.allowed) >= 20, `too few allowed ${act} asks`);
    assert.ok(n((s) => s.ask.act === act && !s.allowed) >= 100, `too few refused ${act} asks`);
  }
  assert.ok(n((s) => s.ask.from !== s.ask.to && s.allowed) >= 100, 'too few asks allowed from another node');
  assert.ok(n((s) => s.ask.from !== s.ask.to && !s.allowed) >= 1000, 'too few asks refused from another node');
  assert.ok(n((s) => s.ask.session !== '' && s.allowed) >= 100, 'too few allowed asks of a session');
  for (const edit of ['AddTool', 'RemoveTool', 'Allow', 'Revoke']) {
    const is = (s: Sample): boolean => typeof s.ask.edit === 'object' && s.ask.edit.tag === edit;
    assert.ok(n((s) => is(s) && s.fits) >= 10 && n((s) => is(s) && !s.fits) >= 10, `too few ${edit} edits of both answers`);
  }
  assert.ok(n((s) => s.ask.edit === 'UndoLast' && s.fits) >= 10 && n((s) => s.ask.edit === 'UndoLast' && !s.fits) >= 10, 'too few undos');
  assert.ok(n((s) => s.host.allows) >= 500 && n((s) => !s.host.allows) >= 500, 'too few answers before a session asks');
});

test('allowed: every ask is answered as the model answers it', () => {
  same('allowed', (s) => {
    const code = allowed(askOf(s.ask), rulesOf(s.state), factsOf(fx.states[s.state], s.ask.to, undo(s))).ok;
    return code === s.allowed ? undefined : { model: s.allowed, code, asked: s.ask };
  });
});

test('fits: every edit fits or not as in the model', () => {
  same('fits', (s) => {
    const code = fits(askOf(s.ask), rulesOf(s.state), factsOf(fx.states[s.state], s.ask.to, undo(s)));
    return code === s.fits ? undefined : { model: s.fits, code, asked: { ask: s.ask, undoable: s.undoable } };
  });
});

test("before a session asks: its node answers as the model's hostAllows", () => {
  same('beforeAsking', (s) => {
    const h = s.host;
    const node = hostOf(h.session);
    const ask: Ask = {
      id: '', from: node, act: 'call', on: thingOf(h.on), speaker: h.speaker, approver: h.approver,
      session: { id: h.session, project: projectOf(h.session), node },
    };
    const code = beforeAsking(ask, rulesOf(s.state), factsOf(fx.states[s.state], node, undo(s)));
    return code === h.allows ? undefined : { model: h.allows, code, asked: h };
  });
});

test("available: a project could plug in exactly what the model's available says", () => {
  const seen = new Set<number>();
  same('available', (s) => {
    if (seen.has(s.state)) return undefined;
    seen.add(s.state);
    const model = new Set(s.open.map(([p, t]) => `${p} ${t}`));
    const code = new Set<string>();
    for (const p of Projects) {
      const facts = factsOf(fx.states[s.state], projectNode[p], undo(s));
      for (const t of Tools) if (available(thingOf(AProject(p)), thingOf(ATool(t)), rulesOf(s.state), facts)) code.add(`${p} ${t}`);
    }
    const differ = [...model].filter((k) => !code.has(k)).concat([...code].filter((k) => !model.has(k)));
    return differ.length === 0 ? undefined : { model: [...model].sort(), code: [...code].sort(), asked: differ };
  });
  assert.ok(seen.size === fx.states.length || seen.size >= 500, 'too few states were compared');
});
