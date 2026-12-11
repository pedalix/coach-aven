#!/usr/bin/env node
// Do the tests notice a broken check? Take one clause out of the code's kernel (src/rules.ts) at a
// time, in a copy, and run its tests there: the replay of the model's own answers
// (src/rules.model.test.ts) and the stories (src/rules.test.ts). At least one test must fail.
// A clause nobody misses is a hole in the samples of oracle.qnt or in the stories. It is the code's
// counterpart of check-guards.mjs, which does the same to the model.
//
//   node openspec/model/check-kernel.mjs            (about two minutes; prints one line per clause)
//   node openspec/model/check-kernel.mjs --replay   only the replay: is the sample set enough alone?
//
// Exit code 0 when every clause has a test that fails without it. Run it by hand after the kernel,
// the oracle or the fixture changes; `npm test` does not run it.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const source = readFileSync(join(root, 'src/rules.ts'), 'utf8')
const replayOnly = process.argv.includes('--replay')
const tests = ['src/rules.model.test.ts', ...(replayOnly ? [] : ['src/rules.test.ts'])].filter((f) => existsSync(join(root, f)))

// [what goes wrong without the clause, the text of src/rules.ts, what replaces it]
// Each text must occur exactly once, so a change of the kernel that moves a clause stops this
// script instead of silently skipping the clause.
const CLAUSES = [
  ['a rule counts at the moment it ends', 'f.now < r.until)', 'f.now <= r.until)'],
  ['a rule counts before it begins', 'r.since <= f.now && (r.until', '(r.until'],
  ["a rule for one organisation serves an ask made in another's name", "(a.from === f.node || (a.org ?? '') === o)", 'true'],
  ["an organisation's people reach another organisation's things", "(thingOrg(a.on, f) === '' || thingOrg(a.on, f) === o) &&", ''],
  ['a member is believed without a proof', ' && proves(f.node, w.member[0], a.from, p, f)', ''],
  ["a member's rule reaches past its organisation", 'w.member[1] === p && reaches(w.member[0], a, f) &&', 'w.member[1] === p &&'],
  ["a group's rule reaches past its organisation", 'return reaches(w.group[0], a, f) && provenGroups', 'return provenGroups'],
  ['a node speaks for a session it does not run', 'nodeOf(s, f) === a.from && within(s, w.from, f)', 'within(s, w.from, f)'],
  ["a session's rule reaches past its organisation", ' && reaches(thingOrg(s, f), a, f);', ';'],
  ['a rule for some sessions serves any session', 'within(s, w.from, f) && reaches(thingOrg', 'reaches(thingOrg'],
  ["a rule for an organisation's nodes serves this node's own asks", 'return a.from !== f.node && reaches(w.nodes, a, f);', 'return reaches(w.nodes, a, f);'],
  ['a person of the machine is covered from another node', 'return a.from === f.node && localCovers(w.local, p, f);', 'return localCovers(w.local, p, f);'],
  ['an ask from a node that is no member is heard', "  if (!(a.from === f.node || accepts(f.node, a.org ?? '', a.from, f))) return NO;\n", ''],
  ['an owner needs no rule from another node', 'if (a.from === f.node && owns(p, a.on, f))', 'if (owns(p, a.on, f))'],
  ['an operator may do anything, not only change', "a.act === 'change' && p !== '' && f.operator(p)", "p !== '' && f.operator(p)"],
  ["nobody is one of the node's operators", "a.act === 'change' && p !== '' && f.operator(p)", "a.act === 'change' && f.operator(p)"],
  ['an operator changes things from another node', "if (a.from === f.node && a.act === 'change'", "if (a.act === 'change'"],
  ['a node answers for a thing it does not have', '  if (nodeOf(a.on, f) !== f.node) return NO;\n', ''],
  ['a rule counts after its end', 'within(a.on, x.on, f) && inForce(x, f) && covers', 'within(a.on, x.on, f) && covers'],
  ['a rule on a container covers nothing in it', 'x.may === a.act && within(a.on, x.on, f)', 'x.may === a.act && sameThing(a.on, x.on, f)'],
  ['a rule for one verb serves any verb', 'rules.find((x) => x.may === a.act && ', 'rules.find((x) => '],
  ['nobody owns what nobody opened', "p !== '' && (x.kind === 'session' ? f.owner(x) === p", "(x.kind === 'session' ? f.owner(x) === p"],
  ["a node's operators own its sessions", "(x.kind === 'session' ? f.owner(x) === p : nodeOf", "(x.kind === 'session' && false ? true : nodeOf"],
  ['a context holds things of any node', "if (y.kind === 'context') return nodeOf(x, f) === nodeOf(y, f) && thingOrg", "if (y.kind === 'context') return thingOrg"],
  ['a project holds nothing', "if (y.kind === 'project') return projectOf(x, f) === y.name && nodeOf(x, f) === nodeOf(y, f);", "if (y.kind === 'project') return false;"],
  ['a node holds nothing', "if (y.kind === 'node') return nodeOf(x, f) === nodeOf(y, f);", "if (y.kind === 'node') return false;"],
  ['a rule names an organisation the node does not hold', '      orgsNamed(r).every((o) => f.holds(o)) &&\n', ''],
  ['a rule for one session need not end', '(!timeBoxed(r.who, f) || (r.until !== undefined && r.until - f.now <= f.maxGrant))', 'true'],
  ['a rule is written with an end that is now', '(r.until === undefined || (Number.isFinite(r.until) && r.until > f.now))', '(r.until === undefined || (Number.isFinite(r.until) && r.until >= f.now))'],
  // not in the model (its time is whole numbers): an end that is no finite number; a story of src/rules.test.ts holds it
  ['a rule is written with an end that is no moment', '(Number.isFinite(r.until) && r.until > f.now)', '(r.until > f.now)'],
  ['a rule is written through another thing than its own', 'return change && sameThing(r.on, a.on, f) && (r.until', 'return change && (r.until'],
  ['a tool is plugged in twice', ' && !plugged(a.on, f).has(e.addTool.name)', ''],
  ['a tool nothing opens is plugged in', 'change && available(a.on, e.addTool, rules, f) && ', 'change && '],
  // not in the model (shared-tools D19): a project's memory belongs to its project's organisation; the stories of src/rules.test.ts hold these
  ["another organisation's word reaches a project's memory", "memoryOrg(a.on, f) === '' || memoryOrg(a.on, f) === o || (o === '' && a.from === f.node);", 'true;'],
  ["a session of another node that speaks in no organisation's name reaches an organisation's memory", "(o === '' && a.from === f.node);", "o === '';"],
  ["a project plugs in the memory of another organisation's project", "return p.kind === 'project' && sameOrg && (", "return p.kind === 'project' && ("],
  ['a tool that is not plugged in is taken out', 'return change && plugged(a.on, f).has(e.removeTool.name)', 'return change'],
  ['an undo with nothing to undo', 'return change && f.lastToolEdit(a.on)', 'return change'],
  ['a rule that is not in the table is revoked', ' && rules.some((x) => same(x, e.revoke, f))', ''],
  ['a rule is revoked through another thing than its own', 'return change && sameThing(e.revoke.on, a.on, f) && ', 'return change && '],
  ['a change that asks for no edit fits', 'if (e === undefined) return !change;', 'if (e === undefined) return true;'],
  ['a revoke takes a rule with another verb', 'sameWho(r1.who, r2.who, f) && r1.may === r2.may && sameThing', 'sameWho(r1.who, r2.who, f) && sameThing'],
  ['a revoke takes a rule for somebody else', 'sameWho(r1.who, r2.who, f) && r1.may === r2.may', 'r1.may === r2.may'],
  ["a rule for nobody's session has to end too", " && !(f.owner(w.from) === '' && nodeOf(w.from, f) === f.node)", ''],
  ['a tool is on offer to a node its holder does not hear', '    accepts(nodeOf(t, f), thingOrg(p, f), nodeOf(p, f), f) &&\n', ''],
  ['an ended rule still offers a tool', "r.may === 'call' && inForce(r, f) && opensTo", "r.may === 'call' && opensTo"],
  ['a rule for another verb offers a tool', "within(t, r.on, f) && r.may === 'call' && inForce", 'within(t, r.on, f) && inForce'],
  ['a rule for somebody else offers a tool', ' && opensTo(r.who, thingOrg(p, f), nodeOf(p, f), f)', ''],
  ["a rule for another node's thing offers a tool", "if ('from' in w) return nodeOf(w.from, f) === n;", "if ('from' in w) return true;"],
  ["a rule for another organisation's nodes offers a tool", "if ('nodes' in w) return w.nodes === o;\n  if ('from' in w) return nodeOf", "if ('nodes' in w) return true;\n  if ('from' in w) return nodeOf"],
  ['a risky call leaves without an approval', "(!(tool && f.risky(a.on)) || maySession(s, a.approver ?? '', 'approve', rules, f))", 'true'],
  ['a call of a tool that is not plugged in leaves', "(!tool || (s !== undefined && f.plugged({ kind: 'project', name: projectOf(s, f), node: nodeOf(s, f) }).has(a.on.name)))", 'true'],
  ['nobody speaks in a session somebody owns', "(speaker === '' && (s === undefined || f.owner(s) === ''))", "(speaker === '')"],
  ['anybody may speak in a session', "|| maySession(s, speaker, 'write', rules, f))", '|| true)'],
  ['a person signed in on another node cannot write from it', 's !== undefined && f.nodes.some((n) => allowed({', 's !== undefined && [nodeOf(s, f)].some((n) => allowed({'],
]

const dir = mkdtempSync(join(tmpdir(), 'aven-kernel-'))
writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
mkdirSync(join(dir, 'src'))
cpSync(join(root, 'src/fixtures/model'), join(dir, 'src/fixtures/model'), { recursive: true })
for (const f of tests) cpSync(join(root, f), join(dir, f))

let holes = 0
for (const [name, text, instead] of CLAUSES) {
  const n = source.split(text).length - 1
  if (n !== 1) {
    console.log(`MOVED   ${name}: its text occurs ${n} times in src/rules.ts; update CLAUSES`)
    holes++
    continue
  }
  writeFileSync(join(dir, 'src/rules.ts'), source.replace(text, instead))
  const run = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...tests.map((f) => join(dir, f))], { cwd: root, encoding: 'utf8' })
  const failed = [...new Set(run.stdout.split('\n').filter((l) => /^\s*✖ /.test(l)).map((l) => l.trim().slice(2).replace(/ \([\d.]+ms\)$/, '')))]
  // how many of the model's answers differ: under five means the samples barely see the clause
  const differ = [...run.stdout.matchAll(/(allowed|fits|beforeAsking|available): (\d+) of \d+ answers differ/g)].reduce((sum, m) => sum + Number(m[2]), 0)
  if (run.status === 0 || failed.length === 0) {
    console.log(`MISSED  ${name}`)
    holes++
  } else {
    console.log(`caught  ${name}  (the replay: ${differ} answers differ; ${failed.length} tests fail${differ > 0 && differ < 5 ? '; THIN' : ''})`)
  }
}
rmSync(dir, { recursive: true, force: true })
console.log(holes === 0 ? `each of the ${CLAUSES.length} clauses has a test that fails without it` : `${holes} of ${CLAUSES.length} clauses are held by no test`)
process.exit(holes === 0 ? 0 : 1)
