#!/usr/bin/env node
// The tasks of the seven block changes, across the blocks.
//
// A task that completes an interface another block builds on is tagged `[provides: <id>]`; a task
// that cannot be done without one is tagged `[needs: <id> (<change> <task>)]`. This script reads
// the tags in every `openspec/changes/<change>/tasks.md` and checks that each interface has exactly
// one providing task, that every need names it, and that the tasks can be put in an order (a task
// comes after the earlier tasks of its own change and after what it needs).
//
//   node openspec/model/check-tasks.mjs            check; print the two tables
//   node openspec/model/check-tasks.mjs --write    also rewrite every `needs` tag with the task it waits for
//
// Exit status 1 when an id is unknown, has no provider or several, a need names the wrong task, or
// the tasks cannot be ordered. Of the two tables it prints, the first is in docs/architecture.md
// and the second in this directory's README.md.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const changesDir = join(dirname(fileURLToPath(import.meta.url)), "..", "changes");
const write = process.argv.includes("--write");

// Block number, change, and the interfaces it provides, each with what it is.
const BLOCKS = [
  ["agent-inventory", [
    ["inventory.document", "the inventory of a node as a document, version 1"],
    ["inventory.loaded-config", "the fingerprint of the configuration in force, and who loaded it"],
  ]],
  ["organisation-membership", [
    ["who.entry", "an organisation's entry, its validation and its id"],
    ["who.admission", "an organisation's key, its signed entry and an admission, with their verifiers"],
    ["who.context", "a node's contexts, and a project's organisation"],
    ["who.sign-in", "a sign-in on the node, from the command line or the chat, and its renewal"],
    ["who.verify", "the verifier of a proof, with the pinned provider's keys"],
  ]],
  ["session-authority", [
    ["rules.check", "the check, a pure function"],
    ["rules.session", "a session's owner and a turn's speaker, kept"],
    ["rules.table", "the table: the derived rules and the journal of the written ones"],
    ["rules.commands", "`allow`, `revoke`, `rules`, and the command line's request to the running bot"],
    ["rules.calls", "the check of each call the bot serves, and the approval of a risky one"],
    ["rules.record", "the record of every ask"],
  ]],
  ["node-login", [
    ["ask.cli", "`aven login`, `logout`, `start`, `status`"],
    ["ask.peers", "listings, the table of nodes, introductions"],
    ["ask.link", "one envelope per ask, and the receiver's order of checks"],
    ["ask.remote", "a command about a thing of another node, and the picture across an organisation"],
    ["ask.question", "what a node opens to a member node, answered from the rules"],
  ]],
  ["shared-tools", [
    ["tools.defined", "a node's tools and a project's plugged tools, loaded"],
    ["tools.catalogue", "what member nodes open, asked and kept"],
    ["tools.call", "the call of another node's tool, on both sides, with its record"],
    ["tools.memory", "a project's memory as a tool of its node"],
  ]],
  ["chat-write-path", [
    ["change.store", "the checked write of the configuration, and its history"],
    ["change.edits", "plug, unplug, undo, add and a new tool, one function for every way in"],
    ["change.chat", "the chat's verbs and the proposal that waits for Apply"],
    ["change.secrets", "a tool's secrets on its node"],
  ]],
  ["shared-sessions", [
    ["share.rules", "who may watch, write and approve a session, on its card"],
    ["share.stream", "the watching thread and its asks"],
    ["share.local-session", "a session of the machine's own web chat, shared like any other"],
  ]],
];
const owner = new Map(BLOCKS.flatMap(([change, ids]) => ids.map(([id]) => [id, change])));
const what = new Map(BLOCKS.flatMap(([, ids]) => ids));
const blockOf = new Map(BLOCKS.map(([change], i) => [change, i + 1]));

const TASK = /^- \[[ xX]\] (\d+\.\d+)\s/;
const TAG = /\[(provides|needs): ([^\]]+)\]/g;
// A tag's ids; a need may already carry "(change n.m)" after its id.
const idsOf = (body) => body.replace(/\([^)]*\)/g, "").split(",").map((s) => s.trim()).filter(Boolean);
const namedTasks = (body) => [...body.matchAll(/([\w.-]+)\s*\(([\w-]+) (\d+\.\d+)\)/g)].map((m) => ({ id: m[1], change: m[2], n: m[3] }));
const byNumber = (a, b) => a.split(".").map(Number).reduce((d, x, i) => d || x - b.split(".").map(Number)[i], 0);
const key = (change, n) => `${change} ${n}`;

const problems = [];
const tasks = new Map(); // "change n.m" -> { change, n, provides, needs, named }
const order = new Map(); // change -> [n.m]
for (const [change] of BLOCKS) {
  const file = join(changesDir, change, "tasks.md");
  if (!existsSync(file)) { problems.push(`${change}: no tasks.md`); continue; }
  order.set(change, []);
  let cur = null;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = TASK.exec(line);
    if (m) {
      cur = { change, n: m[1], provides: [], needs: [], named: [] };
      tasks.set(key(change, m[1]), cur);
      order.get(change).push(m[1]);
    } else if (line.startsWith("#")) cur = null;
    if (!cur) continue;
    if (/\[(provides|needs):[^\]]*$/.test(line)) problems.push(`${key(change, cur.n)}: a tag is broken across two lines`);
    for (const [, kind, body] of line.matchAll(TAG)) {
      cur[kind].push(...idsOf(body));
      if (kind === "needs") cur.named.push(...namedTasks(body));
    }
  }
}

const providers = new Map([...owner.keys()].map((id) => [id, []]));
for (const t of tasks.values()) {
  for (const id of t.provides) {
    if (!owner.has(id)) problems.push(`${key(t.change, t.n)} provides an unknown interface \`${id}\``);
    else if (owner.get(id) !== t.change) problems.push(`${key(t.change, t.n)} provides \`${id}\`, which belongs to ${owner.get(id)}`);
    else providers.get(id).push(t);
  }
}
for (const [id, ps] of providers) {
  if (ps.length === 0) problems.push(`\`${id}\` has no providing task`);
  if (ps.length > 1) problems.push(`\`${id}\` is provided by several tasks: ${ps.map((p) => key(p.change, p.n)).join(", ")}`);
}

const edges = []; // { from: task, to: task, id }
for (const t of tasks.values()) {
  for (const id of t.needs) {
    if (!owner.has(id)) { problems.push(`${key(t.change, t.n)} needs an unknown interface \`${id}\``); continue; }
    if (owner.get(id) === t.change) { problems.push(`${key(t.change, t.n)} needs \`${id}\` of its own change: the task order says that`); continue; }
    const [p] = providers.get(id);
    if (!p || providers.get(id).length !== 1) continue;
    edges.push({ from: t, to: p, id });
    const named = t.named.find((x) => x.id === id);
    if (!write && !named) problems.push(`${key(t.change, t.n)} needs \`${id}\` without naming the task (run with --write)`);
    if (!write && named && (named.change !== p.change || named.n !== p.n))
      problems.push(`${key(t.change, t.n)} says \`${id}\` is ${named.change} ${named.n}; it is ${key(p.change, p.n)}`);
  }
}

// Can the tasks be ordered?
const after = new Map([...tasks.keys()].map((k) => [k, new Set()]));
for (const [change, ns] of order) {
  const sorted = [...ns].sort(byNumber);
  for (let i = 1; i < sorted.length; i++) after.get(key(change, sorted[i])).add(key(change, sorted[i - 1]));
}
for (const e of edges) after.get(key(e.from.change, e.from.n)).add(key(e.to.change, e.to.n));
const state = new Map();
const loop = (v, path) => {
  if (state.get(v) === 2) return null;
  if (state.get(v) === 1) return [...path.slice(path.indexOf(v)), v];
  state.set(v, 1);
  for (const w of after.get(v)) { const found = loop(w, [...path, v]); if (found) return found; }
  state.set(v, 2);
  return null;
};
for (const v of tasks.keys()) {
  const found = loop(v, []);
  if (found) { problems.push(`the tasks cannot be ordered: ${found.join(" -> ")}`); break; }
}

if (write) {
  for (const [change] of BLOCKS) {
    const file = join(changesDir, change, "tasks.md");
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    const next = text.replace(TAG, (tag, kind, body) => {
      if (kind !== "needs") return tag;
      const out = idsOf(body).map((id) => {
        const ps = providers.get(id) ?? [];
        return ps.length === 1 ? `${id} (${ps[0].change} ${ps[0].n})` : id;
      });
      return `[needs: ${out.join(", ")}]`;
    });
    if (next !== text) writeFileSync(file, next);
  }
}

console.log("| # | Change | Tasks | Need no other block | Waits for |\n|---|---|---|---|---|");
for (const [change] of BLOCKS) {
  const mine = [...tasks.values()].filter((t) => t.change === change);
  const free = mine.filter((t) => t.needs.length === 0).length;
  const others = new Set(mine.flatMap((t) => t.needs.map((id) => owner.get(id)).filter((c) => c && c !== change)));
  const list = [...others].sort((a, b) => blockOf.get(a) - blockOf.get(b)).map((c) => `block ${blockOf.get(c)}`).join(", ") || "nothing";
  console.log(`| ${blockOf.get(change)} | \`${change}\` | ${mine.length} | ${free} | ${list} |`);
}
console.log("\n| Interface | What it is | Completed by | Needed by |\n|---|---|---|---|");
for (const [id, ps] of providers) {
  const by = ps.map((p) => `\`${p.change}\` ${p.n}`).join(", ") || "**nobody**";
  const need = new Map();
  for (const e of edges.filter((x) => x.id === id)) need.set(e.from.change, [...(need.get(e.from.change) ?? []), e.from.n]);
  const users = [...need].map(([c, ns]) => `\`${c}\` ${ns.sort(byNumber).join(", ")}`).join("; ") || "nothing yet";
  console.log(`| \`${id}\` | ${what.get(id)} | ${by} | ${users} |`);
}

if (problems.length) {
  console.error(`\n${problems.length} problem(s):`);
  for (const p of problems) console.error(` - ${p}`);
  process.exit(1);
}
console.error(`\n${tasks.size} tasks, ${edges.length} needs across blocks; every interface has one providing task and the tasks can be ordered.`);
