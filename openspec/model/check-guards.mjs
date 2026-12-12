#!/usr/bin/env node
// Is every guard of aven.qnt needed? Take one guard out at a time and run the stories of
// stories.qnt: at least one story must fail. A guard nobody misses is either dead weight or a hole
// in the stories; both are worth knowing before anybody builds from the model.
//
//   node openspec/model/check-guards.mjs          (six to fifteen minutes; prints a markdown table)
//   QUINT="npx -y @informalsystems/quint@0.35.0"  the command to run Quint with (this is the default)
//
// Exit code 0 when every guard has a story that fails without it.
import { readFileSync, writeFileSync, mkdtempSync, copyFileSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const quint = (process.env.QUINT ?? "npx -y @informalsystems/quint@0.35.0").split(" ");
const source = readFileSync(join(here, "aven.qnt"), "utf8");

// [what goes wrong without the guard, [[text of aven.qnt, what replaces it], ...]]
// Each text must occur exactly once in aven.qnt, so a change to the model that moves a guard
// stops this script instead of silently skipping the guard.
const signIns = "live.signIns.filter(s => s.provider == providerOf(b, o) and s.node == n and now < s.until)";
const reach = '    (thingOrg(a.on) == "" or thingOrg(a.on) == o) and (a.from == a.to or a.org == o)';
const GUARDS = [
  ["an ask from a node that is no member is heard",
    [["    a.from == a.to or accepts(a.to, a.org, a.from),\n", "    true,\n"]]],
  ["a node answers for a thing it does not have",
    [["    nodeOf(a.on) == a.to,\n    a.from == a.to or accepts", "    true,\n    a.from == a.to or accepts"]]],
  ["a rule counts after its end",
    [["within(a.on, r.on) and inForce(r) and covers(r.who, a)", "within(a.on, r.on) and covers(r.who, a)"]]],
  ["an ask is acted on twice",
    [["      not(live.seen.get(a.to).contains(a.id)),       // not acted on before", "      true,"]]],
  ["an ask nobody signed is acted on",
    [["      hub.sent.contains(a),                          // the sender's signature holds", "      true,"]]],
  ["an organisation's people reach another organisation's things",
    [[reach, "    (a.from == a.to or a.org == o)"]]],
  ["a rule for one organisation serves an ask made in another's name",
    [[reach, '    (thingOrg(a.on) == "" or thingOrg(a.on) == o)']]],
  ["a rule for one member serves any member",
    [["    | Member(m) => m._2 == a.person and reaches(m._1, a) and", "    | Member(m) => reaches(m._1, a) and"]]],
  ["an owner is believed from afar",
    [["      a.from == a.to and owns(a.person, a.on),\n      a.from == a.to and a.act == Change", "      owns(a.person, a.on),\n      a.from == a.to and a.act == Change"]]],
  ["a node's operator enters a session without writing a rule",
    [["      a.from == a.to and a.act == Change and localOps.get(a.to).contains(a.person),\n      cfg.rules.exists",
      "      a.from == a.to and localOps.get(a.to).contains(a.person),\n      cfg.rules.exists"]]],
  ["a node's operator is believed from afar",
    [["      a.from == a.to and a.act == Change and localOps.get(a.to).contains(a.person),\n      cfg.rules.exists",
      "      a.act == Change and localOps.get(a.to).contains(a.person),\n      cfg.rules.exists"]]],
  ["a person known only locally is believed from afar",
    [["    | Local(p) => a.from == a.to and p == a.person\n    | Member(m)", "    | Local(p) => p == a.person\n    | Member(m)"]]],
  ["a node may claim a session it does not run",
    [['    | From(x) => a.session != "" and hostOf(a.session) == a.from and within(ASession(a.session), x)\n        and reaches(orgOf(a.session), a)',
      '    | From(x) => a.session != "" and within(ASession(a.session), x)\n        and reaches(orgOf(a.session), a)']]],
  ["a session reaches another organisation's context",
    [["within(ASession(a.session), x)\n        and reaches(orgOf(a.session), a)\n    | NodesOf(o) => a.from != a.to",
      "within(ASession(a.session), x)\n    | NodesOf(o) => a.from != a.to"]]],
  ["a rule for the organisation's other nodes serves this node's sessions",
    [["    | NodesOf(o) => a.from != a.to and reaches(o, a)\n  }\n\n  /// THE CHECK", "    | NodesOf(o) => reaches(o, a)\n  }\n\n  /// THE CHECK"]]],
  ["a context's rule covers the whole node",
    [["    | AContext(c) => nodeOf(x) == c._1 and thingOrg(x) == c._2\n    | AProject(p) => projectOf",
      "    | AContext(c) => nodeOf(x) == c._1\n    | AProject(p) => projectOf"]]],
  ["a rule for one session has no end",
    [["timeBoxed(r.who, a.to) implies r.until - now <= MaxGrant }", "true }"]]],
  ["a rule without an end is given to somebody's session",
    [['sessionOf(x) != "" and not(ownerOf(sessionOf(x)) == "" and hostOf(sessionOf(x)) == n)', 'sessionOf(x) != "" and not(hostOf(sessionOf(x)) == n)']]],
  ["a rule without an end is given to another node's session",
    [['sessionOf(x) != "" and not(ownerOf(sessionOf(x)) == "" and hostOf(sessionOf(x)) == n)', 'sessionOf(x) != "" and not(ownerOf(sessionOf(x)) == "")']]],
  ["a rule names an organisation the node does not hold",
    [['        orgsNamed(r).forall(o => hasCtx(a.to, o)),\n', ""]]],
  ["a rule about a context does not name its organisation",
    [["  pure def orgsNamed(r: Rule): Set[Org] = Set(namesOrg(r.who), contextOrg(r.on)).exclude(Set(\"\"))",
      "  pure def orgsNamed(r: Rule): Set[Org] = Set(namesOrg(r.who)).exclude(Set(\"\"))"]]],
  ["a rule for a context's sessions does not name its organisation",
    [["    | From(x) => contextOrg(x)\n    | _ => \"\"\n  }\n  /// The organisations a rule names", "    | _ => \"\"\n  }\n  /// The organisations a rule names"]]],
  ["a rule is written about another thing",
    [["    | Allow(r) => and { a.act == Change, r.on == a.on, r.until > now,", "    | Allow(r) => and { a.act == Change, r.until > now,"]]],
  ["a change from afar is not checked for sense",
    [["      allowed(a), fits(a),\n      // a risky call", "      allowed(a),\n      // a risky call"]]],
  ["a rule taken back stays",
    [["      | Revoke(r) => cfg.rules.filter(x => not(same(x, r)))", "      | Revoke(r) => cfg.rules"]]],
  ["a new rule is not stamped by the node",
    [["      | Allow(r) => Set({ ...r, since: now, by: a.person })", "      | Allow(r) => Set(r)"]]],
  ["anybody may write into a session",
    [['    (speaker == "" and ownerOf(s) == "") or maySession(s, speaker, Write),\n    toolOf(x) == ""', '    true,\n    toolOf(x) == ""']]],
  ["a turn nobody started runs in somebody's session",
    [['    (speaker == "" and ownerOf(s) == "") or maySession(s, speaker, Write),', '    speaker == "" or maySession(s, speaker, Write),']]],
  ["a session calls a tool that is not plugged in",
    [['    toolOf(x) == "" or plugged(projectOf(s)).contains(toolOf(x)),', "    true,"]]],
  ["a risky call needs no approval",
    [["    Risky.contains(toolOf(x)) implies maySession(s, approver, Approve),\n  }", "    true,\n  }"]]],
  ["a session asks in the speaker's name",
    [["mkAsk(live.nextId, hostOf(s), orgOf(s), ownerOf(s), s, act, x, NoEdit,", "mkAsk(live.nextId, hostOf(s), orgOf(s), speaker, s, act, x, NoEdit,"]]],
  ["anybody takes a node into an organisation",
    [["    localOps.get(n).contains(p),\n    not(hasCtx(n, e.name)),", "    not(hasCtx(n, e.name)),"]]],
  ["a node can be made to join another organisation under a name it holds",
    [["    not(hasCtx(n, e.name)),\n", "    true,\n"]]],
  ["a node joins with an admission nobody signed",
    [["      signed.admissions.contains(a),\n      a.key == e.key,", "      a.key == e.key,"]]],
  ["a node joins with the admission of another organisation",
    [["      a.key == e.key,\n", ""]]],
  ["a node joins with the admission of another node",
    [["      a.node == n,                                     // the admission is for this node\n", ""]]],
  ["a node joins with an entry nobody signed",
    [["      signed.entries.contains(e),                      // both signatures hold, and are of one key\n", ""]]],
  ["a node counts as a member without an admission",
    [["    signed.admissions.contains({ key: pinOf(b, o), node: n }),\n    not(entryOf(b, o).removed.contains(n)),", "    not(entryOf(b, o).removed.contains(n)),"]]],
  ["a removed node still counts",
    [["    signed.admissions.contains({ key: pinOf(b, o), node: n }),\n    not(entryOf(b, o).removed.contains(n)),", "    signed.admissions.contains({ key: pinOf(b, o), node: n }),"]]],
  ["an organisation's word is given where its key is not kept",
    [["    localOps.get(n).contains(p),\n    keeps(n, o),\n    signed' = {", "    localOps.get(n).contains(p),\n    signed' = {"]]],
  ["anybody on the node that keeps the key gives the organisation's word",
    [["    localOps.get(n).contains(p),\n    keeps(n, o),\n    signed' = {", "    keeps(n, o),\n    signed' = {"]]],
  ["the node that keeps the key is removed",
    [["    m != n,\n    signed.admissions", "    signed.admissions"]]],
  ["admitting a removed node again leaves it removed",
    [["removed: entryOf(n, o).removed.exclude(Set(m)) }", "removed: entryOf(n, o).removed }"]]],
  ["an entry nobody signed is taken",
    [["      signed.entries.contains(e),                      // the signature holds\n", ""]]],
  ["an entry signed with another key is taken",
    [["      e.key == pinOf(b, e.name),\n", ""]]],
  ["an older entry is taken",
    [["      e.key == pinOf(b, e.name),\n      e.number > entryOf(b, e.name).number,\n", "      e.key == pinOf(b, e.name),\n"]]],
  ["the sign-ins made under another provider stay",
    [["    live: if (providerOf(n, e.name) == e.provider) live\n", "    live: if (true) live\n"]]],
  ["anybody makes an organisation on a node",
    [["      localOps.get(n).contains(p),\n      not(hasCtx(n, o)),\n      not(hist.madeOn", "      not(hasCtx(n, o)),\n      not(hist.madeOn"]]],
  ["an organisation is made under a name the node holds",
    [["      not(hasCtx(n, o)),\n      not(hist.madeOn", "      not(hist.madeOn"]]],
  ["a node that heard it was removed goes on asking for its sessions",
    [["      else all { accepts(a.from, a.org, a.from), hub'", "      else all { hasCtx(a.from, a.org), hub'"]]],
  ["a node that heard it was removed goes on asking for its people",
    [["      else all { accepts(f, o, f), proves(f, o, f, p), hub'", "      else all { proves(f, o, f, p), hub'"]]],
  ["anybody takes a node out of an organisation",
    [["    localOps.get(n).contains(p),\n    hasCtx(n, o),\n    keeps(n, o) implies", "    hasCtx(n, o),\n    keeps(n, o) implies"]]],
  ["the node that keeps the key leaves the others behind",
    [["    keeps(n, o) implies Nodes.forall(m => m == n or not(accepts(n, o, m))),\n", ""]]],
  ["leaving keeps the rules that named the organisation",
    [["      rules: cfg.rules.filter(r => not(nodeOf(r.on) == n and orgsNamed(r).contains(o))),\n", "      rules: cfg.rules,\n"]]],
  ["leaving keeps the sign-ins made on the node",
    [["    live' = { ...live, signIns: live.signIns.filter(s => not(s.node == n and s.provider == providerOf(n, o))) },", "    live' = live,"]]],
  ["a sign-in by any provider counts",
    [[signIns, "live.signIns.filter(s => s.node == n and now < s.until)"]]],
  ["a sign-in never ends",
    [[signIns, "live.signIns.filter(s => s.provider == providerOf(b, o) and s.node == n)"]]],
  ["a sign-in is not bound to a node",
    [[signIns, "live.signIns.filter(s => s.provider == providerOf(b, o) and now < s.until)"]]],
  ["a member is proved by somebody else's sign-in on the node",
    [["validSignIns(b, o, n).exists(s => s.person == p)", "validSignIns(b, o, n).size() > 0"]]],
  ["a node proves one person with another's sign-in",
    [["validSignIns(b, o, n).filter(s => s.person == p).map(s => s.groups).flatten()", "validSignIns(b, o, n).map(s => s.groups).flatten()"]]],
  ["a disabled account signs in",
    [["    idp.enabled.get(providerOf(n, o)).contains(p),\n", ""]]],
  ["somebody signs in where the entry names no provider",
    [["    Providers.contains(providerOf(n, o)),\n    idp.enabled.get(providerOf(n, o)).contains(p),", "    Providers.contains(providerOf(n, o)) implies idp.enabled.get(providerOf(n, o)).contains(p),"]]],
  ["a change in the chat is applied by anybody",
    [["      allowed(a), fits(a),\n      perform(a, Chat),", "      fits(a),\n      perform(a, Chat),"]]],
  ["a tool nobody opened is plugged in",
    [["    | AddTool(t) => and { a.act == Change, available(theProject(a.on), t),", "    | AddTool(t) => and { a.act == Change, Projects.contains(theProject(a.on)),"]]],
  ["a rule for another node's sessions makes a tool available here",
    [["    | From(x) => nodeOf(x) == n\n    | Local(p) => false", "    | From(x) => true\n    | Local(p) => false"]]],
  ["a risky call from another node names no approver",
    [["      Risky.contains(toolOf(a.on)) implies a.approver != \"\",\n", ""]]],
  ["only a rule on the tool itself makes it available",
    [["      cfg.rules.exists(r => within(ATool(t), r.on) and r.may == Call and inForce(r)\n", "      cfg.rules.exists(r => r.on == ATool(t) and r.may == Call and inForce(r)\n"]]],
  ["seeing a container shows everything in it",
    [["Projects.filter(x => within(AProject(x), a.on) and allowed({ ...a, on: AProject(x) }))", "Projects.filter(x => within(AProject(x), a.on))"]]],
];

// Every guard's text is looked up before anything runs.
const without = GUARDS.map(([what, edits], i) => {
  let text = source;
  for (const [from, to] of edits) {
    const count = text.split(from).length - 1;
    if (count !== 1) {
      console.error(`guard ${i + 1} (${what}): its text occurs ${count} times in aven.qnt, expected once`);
      process.exit(2);
    }
    text = text.replace(from, () => to);
  }
  return text;
});

const stories = (cwd) => new Promise((done, fail) => {
  const run = spawn(quint[0], [...quint.slice(1), "test", "stories.qnt", "--max-samples=5"], { cwd });
  let out = "";
  for (const s of [run.stdout, run.stderr]) s.setEncoding("utf8").on("data", (d) => { out += d; });
  run.on("error", fail).on("close", (status) => done({ status, out }));
});

const rows = new Array(GUARDS.length);
let missed = 0;
let turn = 0;
async function worker() {
  while (turn < GUARDS.length) {
    const i = turn++;
    const what = GUARDS[i][0];
    const dir = mkdtempSync(join(tmpdir(), "aven-guard-"));
    writeFileSync(join(dir, "aven.qnt"), without[i]);
    copyFileSync(join(here, "stories.qnt"), join(dir, "stories.qnt"));
    const { status, out } = await stories(dir);
    rmSync(dir, { recursive: true, force: true });
    const failed = [...new Set([...out.matchAll(/^\s+\d+\) (\w+)/gm)].map((m) => m[1]))].sort();
    if (failed.length === 0 && status !== 0) {
      console.error(`guard ${i + 1} (${what}): the model without it does not run:\n${out.slice(-600)}`);
      process.exit(2);
    }
    if (failed.length === 0) missed++;
    rows[i] = [what, failed];
    console.error(`${String(i + 1).padStart(2, "0")} ${what}: ${failed.length ? failed.join(", ") : "NO STORY FAILS"}`);
  }
}
await Promise.all(Array.from({ length: Math.max(1, Math.min(6, availableParallelism() >> 1)) }, worker));
console.log("| Without the guard | Stories that fail |\n|---|---|");
const show = (failed) => failed.slice(0, 3).map((f) => `\`${f}\``).join(", ") + (failed.length > 3 ? ` and ${failed.length - 3} more` : "");
for (const [what, failed] of rows) console.log(`| ${what} | ${failed.length ? show(failed) : "**none**"} |`);
console.error(`${rows.length} guards, ${missed} without a failing story`);
process.exit(missed ? 1 : 0);
