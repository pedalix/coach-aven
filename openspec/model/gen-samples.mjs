#!/usr/bin/env node
// Writes the fixture that `src/rules.model.test.ts` replays: the model's own answers.
//
//   node openspec/model/gen-samples.mjs [--quint <binary>] [--traces 300] [--steps 40] [--seed 0x2a]
//                                       [--out src/fixtures/model/samples.json.gz]
//
// It runs `oracle.qnt` (the machine of aven.qnt plus one judged ask per step) in Quint's simulator,
// and from every step of every trace keeps the state BEFORE the step (the time, what each node holds
// of each organisation, the admissions, the rules, what is plugged in, the sign-ins) with the ask and what the model's `allowed`, `fits`,
// `hostAllows` and `available` answered there, and whether the trace was seeded (oracle.qnt says
// what that is). Equal states are written once. Quint is not a dependency of the
// repository: run this by hand after the model changes (`npx -y @informalsystems/quint@0.35.0` is
// the default binary), and commit the fixture. The same seed gives the same file.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? dflt : process.argv[i + 1] }
const quint = arg('quint', '')
const traces = Number(arg('traces', '300'))
const steps = Number(arg('steps', '40'))
const seed = arg('seed', '0x2a')
const out = arg('out', join(here, '..', '..', 'src', 'fixtures', 'model', 'samples.json.gz'))

// ITF → plain JSON: sets and tuples are arrays, maps are objects, integers are numbers, a sum type
// without a payload is its name, one with a payload is {tag, value}.
function plain(v) {
  if (v === null || typeof v !== 'object') return v
  if (Array.isArray(v)) return v.map(plain)
  if ('#bigint' in v) return Number(v['#bigint'])
  if ('#set' in v) return v['#set'].map(plain)
  if ('#tup' in v) return v['#tup'].map(plain)
  if ('#map' in v) return Object.fromEntries(v['#map'].map(([k, x]) => [plain(k), plain(x)]))
  if ('tag' in v && 'value' in v) {
    const x = plain(v.value)
    return Array.isArray(x) && x.length === 0 ? v.tag : { tag: v.tag, value: x }
  }
  return Object.fromEntries(Object.entries(v).filter(([k]) => k !== '#meta').map(([k, x]) => [k, plain(x)]))
}

const dir = mkdtempSync(join(tmpdir(), 'aven-oracle-'))
const args = ['run', join(here, 'oracle.qnt'), '--main=oracle', '--init=begin', '--step=advance', '--no-invariant',
  `--max-samples=${traces}`, `--n-traces=${traces}`, `--max-steps=${steps}`, `--seed=${seed}`, `--out-itf=${join(dir, 't{seq}.itf.json')}`]
if (quint) execFileSync(quint, args, { stdio: ['ignore', 'ignore', 'inherit'] })
else execFileSync('npx', ['-y', '@informalsystems/quint@0.35.0', ...args], { stdio: ['ignore', 'ignore', 'inherit'] })

const states = [], index = new Map(), samples = [], seen = new Set()
const files = readdirSync(dir).filter((f) => f.endsWith('.itf.json')).sort((a, b) => Number(a.slice(1).split('.')[0]) - Number(b.slice(1).split('.')[0]))
for (const f of files) {
  const trace = JSON.parse(readFileSync(join(dir, f), 'utf8')).states.map(plain)
  for (let i = 1; i < trace.length; i++) {
    const before = trace[i - 1], p = trace[i].probe
    const pins = Object.fromEntries(Object.entries(before.cfg.pins).map(([n, orgs]) =>
      [n, Object.fromEntries(Object.entries(orgs).map(([o, e]) => [o, { key: e.key, provider: e.provider, removed: e.removed }]))]))
    const state = { now: before.now, pins, admissions: before.signed.admissions, rules: before.cfg.rules, plugged: before.cfg.plugged, signIns: before.live.signIns }
    const key = JSON.stringify(state)
    if (!index.has(key)) { index.set(key, states.length); states.push(state) }
    const sample = {
      state: index.get(key), seeded: before.seeded, ask: p.ask, allowed: p.allowed, fits: p.fits,
      host: { session: p.session, on: p.on, speaker: p.speaker, approver: p.approver, allows: p.hostAllows },
      undoable: p.undoable, open: p.open,
    }
    const sk = JSON.stringify(sample)
    if (!seen.has(sk)) { seen.add(sk); samples.push(sample) }
  }
}
const yes = (k) => samples.filter(k).length
const body = JSON.stringify({ model: 'openspec/model/oracle.qnt', seed, traces, steps, states, samples })
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, gzipSync(body, { level: 9 }))
console.log(`${samples.length} samples over ${states.length} states from ${files.length} traces → ${out} (${Math.round(gzipSync(body, { level: 9 }).length / 1024)} KiB, ${Math.round(body.length / 1024)} KiB plain)`)
console.log(`allowed: ${yes((s) => s.allowed)} yes / ${yes((s) => !s.allowed)} no; allowed and fits: ${yes((s) => s.allowed && s.fits)}; a change that is allowed but does not fit: ${yes((s) => s.allowed && !s.fits && s.ask.act === 'Change')}; before a session asks: ${yes((s) => s.host.allows)} yes / ${yes((s) => !s.host.allows)} no`)
const by = (f) => Object.entries(samples.reduce((m, s) => { const k = f(s); (m[k] ??= [0, 0])[s.allowed ? 0 : 1]++; return m }, {})).map(([k, [a, b]]) => `${k} ${a}/${b}`).join(', ')
console.log(`allowed yes/no by verb: ${by((s) => s.ask.act)}`)
console.log(`allowed yes/no by where from: ${by((s) => (s.ask.from === s.ask.to ? 'here' : 'another node'))}`)
console.log(`allowed yes/no by trace: ${by((s) => (s.seeded ? 'seeded' : 'walked only'))}`)
