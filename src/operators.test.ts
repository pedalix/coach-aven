import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOperatorsCmd,
  isOperatorNow,
  operatorsListText,
  parseOperatorsCmd,
  operatorControls,
  operatorProject,
  parseOperatorChoice,
  parseSettingCmd,
  settingFor,
  settingInForce,
  settingValues,
  settingSetText,
  settingShowText,
  type OperatorEntry,
} from './operators.js';

const NOW = new Date('2026-03-02T10:00:00Z');
const entry = (user: string, by = 'UDANA'): OperatorEntry => ({ user, by, at: NOW.toISOString() });
const teams = (u: string | undefined) => u === 'UCONF';

test('flag off: the earlier rule is the whole rule, the chat list is ignored', () => {
  assert.equal(isOperatorNow({ flag: false, isHome: true, list: [entry('UDANA')] }, 'UMILO'), true); // Slack: everyone at home
  assert.equal(isOperatorNow({ flag: false, isHome: true, configured: teams, list: [entry('UMILO')] }, 'UMILO'), false);
  assert.equal(isOperatorNow({ flag: false, isHome: true, configured: teams, list: [] }, 'UCONF'), true);
  assert.equal(isOperatorNow({ flag: false, isHome: false, list: [] }, 'UDANA'), false);
});

test('flag on: config or chat list names an operator; nobody named on Slack means everyone at home', () => {
  assert.equal(isOperatorNow({ flag: true, isHome: true, list: [] }, 'UMILO'), true);
  assert.equal(isOperatorNow({ flag: true, isHome: true, list: [entry('UDANA')] }, 'UMILO'), false);
  assert.equal(isOperatorNow({ flag: true, isHome: true, list: [entry('UDANA')] }, 'UDANA'), true);
  assert.equal(isOperatorNow({ flag: true, isHome: true, configured: teams, list: [entry('UMILO')] }, 'UMILO'), true);
  assert.equal(isOperatorNow({ flag: true, isHome: true, configured: teams, list: [] }, 'UCONF'), true);
  // A driver that names operators in its config never falls back to everyone.
  assert.equal(isOperatorNow({ flag: true, isHome: true, configured: teams, list: [] }, 'UMILO'), false);
  assert.equal(isOperatorNow({ flag: true, isHome: true, list: [entry('UDANA')] }, undefined), false);
});

test('a person outside the home workspace is never an operator', () => {
  assert.equal(isOperatorNow({ flag: true, isHome: false, list: [entry('UDANA')] }, 'UDANA'), false);
  assert.equal(isOperatorNow({ flag: true, isHome: false, list: [] }, 'UDANA'), false);
});

test('operators grammar', () => {
  assert.deepEqual(parseOperatorsCmd('', '/aven'), { action: 'list' });
  assert.deepEqual(parseOperatorsCmd('add <@UMILO|milo>', '/aven'), { action: 'add', userId: 'UMILO' });
  assert.deepEqual(parseOperatorsCmd('remove <@29:abc>', '/aven'), { action: 'remove', userId: '29:abc' });
  assert.equal(parseOperatorsCmd('add milo', '/aven').action, 'error');
  assert.equal(parseOperatorsCmd('promote <@UMILO>', '/aven').action, 'error');
});

test('the first add on Slack also names the caller and ends the everyone rule', () => {
  const r = applyOperatorsCmd({ list: [], configuredCount: 0 }, { action: 'add', userId: 'UMILO' }, 'UDANA', NOW);
  assert.ok('next' in r);
  assert.deepEqual(r.next.map((e) => e.user), ['UDANA', 'UMILO']);
  assert.ok(r.next.every((e) => e.by === 'UDANA' && e.at === NOW.toISOString()));
  assert.match(r.note, /no longer/);
  assert.equal(isOperatorNow({ flag: true, isHome: true, list: r.next }, 'UTHIRD'), false);
  // Naming yourself first adds one entry, not two.
  const self = applyOperatorsCmd({ list: [], configuredCount: 0 }, { action: 'add', userId: 'UDANA' }, 'UDANA', NOW);
  assert.ok('next' in self && self.next.length === 1);
});

test('a later add, and an add where the config names operators, add one entry', () => {
  const later = applyOperatorsCmd({ list: [entry('UDANA')], configuredCount: 0 }, { action: 'add', userId: 'UMILO' }, 'UDANA', NOW);
  assert.ok('next' in later && later.next.length === 2 && !/no longer/.test(later.note));
  const conf = applyOperatorsCmd({ configured: teams, list: [], configuredCount: 1 }, { action: 'add', userId: 'UMILO' }, 'UCONF', NOW);
  assert.ok('next' in conf);
  assert.deepEqual(conf.next.map((e) => e.user), ['UMILO']);
  assert.ok('error' in applyOperatorsCmd({ list: [entry('UMILO')], configuredCount: 0 }, { action: 'add', userId: 'UMILO' }, 'UDANA', NOW));
});

test('remove: not a config-named person, not the last operator when the config names none', () => {
  const conf = applyOperatorsCmd({ configured: teams, list: [entry('UCONF')], configuredCount: 1 }, { action: 'remove', userId: 'UCONF' }, 'UMILO', NOW);
  assert.ok('error' in conf && /config/.test(conf.error));
  const last = applyOperatorsCmd({ list: [entry('UDANA')], configuredCount: 0 }, { action: 'remove', userId: 'UDANA' }, 'UDANA', NOW);
  assert.ok('error' in last && /last operator/.test(last.error));
  const ok = applyOperatorsCmd({ list: [entry('UDANA'), entry('UMILO')], configuredCount: 0 }, { action: 'remove', userId: 'UMILO' }, 'UDANA', NOW);
  assert.ok('next' in ok);
  assert.deepEqual(ok.next.map((e) => e.user), ['UDANA']);
  // With operators in the config the chat list may empty out.
  const emptied = applyOperatorsCmd({ configured: teams, list: [entry('UMILO')], configuredCount: 1 }, { action: 'remove', userId: 'UMILO' }, 'UCONF', NOW);
  assert.ok('next' in emptied && emptied.next.length === 0);
  assert.ok('error' in applyOperatorsCmd({ list: [entry('UDANA')], configuredCount: 0 }, { action: 'remove', userId: 'UNOBODY' }, 'UDANA', NOW));
});

test('the list names each operator with its source', () => {
  const t = operatorsListText({ configured: teams, list: [entry('UMILO')], configuredNames: ['dana@atlas.example'] }, '/aven');
  assert.match(t, /`dana@atlas\.example` — named in the installation's config/);
  assert.match(t, /<@UMILO> — added in chat by <@UDANA> on 2026-03-02/);
  assert.match(operatorsListText({ list: [], configuredNames: [] }, '/aven'), /everyone in the home workspace/);
});

test('model and effort grammar: show, set, default, refusal with the accepted values', () => {
  assert.deepEqual(parseSettingCmd('model', '', '/aven'), { action: 'show' });
  assert.deepEqual(parseSettingCmd('model', 'Opus', '/aven'), { action: 'set', value: 'opus' });
  assert.deepEqual(parseSettingCmd('model', 'default', '/aven'), { action: 'default' });
  const bad = parseSettingCmd('model', 'fastest', '/aven');
  assert.ok(bad.action === 'error' && /`opus`/.test(bad.message) && /`sonnet`/.test(bad.message));
  assert.deepEqual(parseSettingCmd('effort', 'high', '/aven'), { action: 'set', value: 'high' });
  const extreme = parseSettingCmd('effort', 'extreme', '/aven');
  assert.ok(extreme.action === 'error' && /`low`, `medium`, `high`/.test(extreme.message));
  assert.equal(parseSettingCmd('effort', 'high now', '/aven').action, 'error');
});

test('the value in force and its source', () => {
  const chat = { value: 'opus', by: 'UDANA', at: NOW.toISOString() };
  assert.equal(settingInForce(chat, 'sonnet'), 'opus');
  assert.equal(settingInForce(undefined, 'sonnet'), 'sonnet');
  assert.equal(settingInForce(undefined, undefined), undefined);
  assert.match(settingShowText('model', 'atlas', chat, 'sonnet'), /`opus`, set in chat by <@UDANA> on 2026-03-02/);
  assert.match(settingShowText('model', 'atlas', undefined, 'sonnet'), /`sonnet`, the installation's default/);
  assert.match(settingShowText('effort', 'atlas', undefined, undefined), /own default/);
  assert.match(settingSetText('model', 'atlas', 'opus', undefined), /running conversation keeps/);
  assert.match(settingSetText('model', 'atlas', undefined, 'sonnet'), /installation's default \(`sonnet`\)/);
});

// ── a Codex project (OpenSpec codex-agent-hardening D7) ─────────────────────────────────────────────────────────────

test('settings follow the project\'s agent: Codex\'s names in a Codex project, Claude Code\'s elsewhere', () => {
  assert.deepEqual(settingValues().model, settingValues('claude').model);
  assert.ok(settingValues('codex').model.includes('gpt-6.3-astra'));
  assert.equal(settingValues('codex').model.includes('opus'), false);
  assert.deepEqual(parseSettingCmd('model', 'GPT-6.2-Sol', '/aven', 'codex'), { action: 'set', value: 'gpt-6.2-sol' });
  assert.deepEqual(parseSettingCmd('effort', 'xhigh', '/aven', 'codex'), { action: 'set', value: 'xhigh' });
  const claudeName = parseSettingCmd('model', 'opus', '/aven', 'codex');
  assert.ok(claudeName.action === 'error' && /gpt-6\.3-astra/.test(claudeName.message) && !/`opus`/.test(claudeName.message));
  assert.equal(parseSettingCmd('effort', 'xhigh', '/aven').action, 'error'); // not one of Claude Code's levels
  assert.equal(parseSettingCmd('model', 'gpt-6.2-sol', '/aven', 'claude').action, 'error');
});

test('a stored value of the other agent is not in force', () => {
  const opus = { value: 'opus', by: 'UDANA', at: '2026-03-02T10:00:00.000Z' };
  const sol = { ...opus, value: 'gpt-6.2-sol' };
  assert.equal(settingFor('codex', 'model', opus), undefined);
  assert.equal(settingFor(undefined, 'model', opus), opus);
  assert.equal(settingFor('codex', 'model', sol), sol);
  assert.equal(settingFor('claude', 'model', sol), undefined);
  assert.equal(settingFor('codex', 'effort', { ...opus, value: 'high' })?.value, 'high'); // a level both take stays
  assert.equal(settingFor('codex', 'model', undefined), undefined);
});

test('a Codex project as an operator sees it: Codex\'s defaults by name, Codex\'s lists in the menus', () => {
  const defaults = { model: 'claude-sonnet-5-5', codex: { model: 'gpt-6.3-astra', effort: 'medium' } };
  const opus = { value: 'opus', by: 'UDANA', at: '2026-03-02T10:00:00.000Z' };
  // Set to a Claude name while the project ran Claude: shown as not set, on Codex's default.
  const p = operatorProject('orchard', { model: opus, cliModel: 'claude-sonnet-5-5' }, defaults, [], 0, 'UTC', 'codex');
  assert.deepEqual(p.model, { value: 'gpt-6.3-astra', set: false });
  assert.deepEqual(p.effort, { value: 'medium', set: false });
  assert.deepEqual(p.defaults, { model: 'gpt-6.3-astra', effort: 'medium' });
  assert.match(p.line, /model `gpt-6\.3-astra` _\(default\)_ · effort `medium` _\(default\)_/);
  const c = operatorControls(p, true);
  assert.ok(c.model.options.some((o) => o.label === 'gpt-6.2-sol'));
  assert.equal(c.model.options.some((o) => o.label === 'opus'), false);
  assert.equal(c.model.current.label, 'gpt-6.3-astra (default)');
  assert.ok(c.effort.options.some((o) => o.label === 'xhigh'));
  const set = operatorProject('orchard', { model: { ...opus, value: 'gpt-6.2-sol' }, effort: { ...opus, value: 'max' } }, defaults, [], 0, 'UTC', 'codex');
  assert.deepEqual([set.model, set.effort], [{ value: 'gpt-6.2-sol', set: true }, { value: 'max', set: true }]);
  // A Claude project is drawn as before, whatever the Codex defaults are.
  const claude = operatorProject('atlas', { model: opus }, defaults, [], 0, 'UTC');
  assert.deepEqual(claude.model, { value: 'opus', set: true });
  assert.ok(operatorControls(claude, false).model.options.some((o) => o.label === 'opus'));
});

test('a control\'s value may name either agent\'s model or level; anything else is dropped', () => {
  assert.equal(parseOperatorChoice(JSON.stringify({ s: 'orchard', w: 'model', v: 'gpt-6.2-sol' }))?.v, 'gpt-6.2-sol');
  assert.equal(parseOperatorChoice(JSON.stringify({ s: 'orchard', w: 'effort', v: 'xhigh' }))?.v, 'xhigh');
  assert.equal(parseOperatorChoice(JSON.stringify({ s: 'atlas', w: 'model', v: 'opus' }))?.v, 'opus');
  assert.equal(parseOperatorChoice(JSON.stringify({ s: 'atlas', w: 'model', v: 'fastest' })), undefined);
});
