// -*- mode: Bluespec; -*-
/**
 * The model's own answers, written down for the code to be compared with.
 *
 * At every step of the machine in aven.qnt this module also picks one ask, judges it in the state
 * BEFORE the step with the model's `allowed` and `fits`, picks one session about to ask and judges
 * that with `hostAllows`, and keeps the answers in `probe`, with what every project could plug in
 * (`available`). A trace is then a list of (state, questions, answers). `gen-samples.mjs` turns traces
 * into `src/fixtures/model/samples.json.gz`, and `src/rules.model.test.ts` puts the same questions to
 * the code's check.
 *
 * Most of the asks are ones an honest session or person would make (as `sessionAsks`, `askAs` and
 * `chat` build them), or ones shaped after a rule in the table and a sign-in that is kept: the right
 * verb on the right thing by the right person from the right node, with one of those wrong. So the
 * answers are not all "no", and both sides of every clause of the check are asked about. The rest are
 * anything at all.
 *
 * Half of the traces only walk the machine: every state in them is one the model reaches. In the
 * other half (`seeded`), between the machine's steps, a rule, a sign-in or an admission is put
 * straight into the state, or what a node's entry says is changed: a rule on a whole node, one that
 * has ended, one for another organisation than its thing's, a sign-in on a second node, a node
 * removed where only one other heard it. The machine writes such rules rarely or never (`fits` refuses some of
 * them), so those states need not be reachable. There the check is compared as a function, clause by
 * clause: that is what catches a clause the reachable states never exercise.
 *
 * Nothing here changes what the machine does: `probe` and `seeded` are read by no action of aven.qnt.
 */
module oracle {
  import aven.* from "./aven"

  type Probe = {
    ask: Ask, allowed: bool, fits: bool,                       // the check, and what a change may ask for
    session: Session, on: Thing, speaker: Person, approver: Person, hostAllows: bool,   // before a session asks
    undoable: Set[Project],                                    // the projects with a last tool edit (what `fits` reads for an undo)
    open: Set[(Project, Tool)]                                 // the model's `available`: what a project could plug in
  }
  var probe: Probe
  /// This trace also puts rules, sign-ins, admissions and entries straight into the state.
  var seeded: bool

  pure val nothing: Ask = { id: -1, from: "", to: "", org: "", person: "", session: "", act: See, on: ANode(""),
                            edit: NoEdit, speaker: "", approver: "" }

  action begin = {
    nondet m = Set(true, false).oneOf()
    all {
      init,
      seeded' = m,
      probe' = { ask: nothing, allowed: false, fits: false, session: "", on: ANode(""), speaker: "", approver: "",
                 hostAllows: false, undoable: Set(), open: Set() },
    }
  }

  /// Not a step of the machine: a rule, a sign-in, both, an admission, or another entry on one node,
  /// put straight into the state.
  action seed = {
    nondet n = Nodes.oneOf()
    nondet p = People.oneOf()
    nondet o = Orgs.oneOf()
    nondet o2 = Orgs.oneOf()
    nondet g = Groups.oneOf()
    nondet t = Tools.oneOf()
    nondet s = Sessions.oneOf()
    nondet pj = Projects.oneOf()
    nondet x = Things.oneOf()
    nondet act = Actions.oneOf()
    nondet d = Set(0, 1, 2, Forever).oneOf()
    nondet late = Set(0, 1, 2, 3).oneOf()
    nondet shape = Set(
      // on a whole node or a context, for an organisation's people, nodes or sessions: its own or another's
      (InGroup((o, g)), act, ANode(n)), (Member((o, p)), act, ANode(n)), (NodesOf(o), act, ANode(n)),
      (InGroup((o, g)), act, AContext((n, o2))), (Member((o, p)), act, AContext((n, o2))), (NodesOf(o), act, AContext((n, o2))),
      (From(AContext((n, o))), act, x), (From(ANode(n)), act, x), (From(AProject(pj)), act, x), (From(ASession(s)), act, x),
      // for a person of the node
      (Local(p), act, x), (Local(p), act, ANode(n)), (Local(p), act, ASession(s)),
      // on a tool, with any verb
      (InGroup((o, g)), act, ATool(t)), (NodesOf(o), act, ATool(t)), (Member((o, p)), act, ATool(t)), (From(x), act, ATool(t)),
      // on a session or a project
      (Member((o, p)), act, ASession(s)), (InGroup((o, g)), act, ASession(s)), (Member((o, p)), act, AProject(pj)),
      (InGroup((o, g)), act, AProject(pj)), (NodesOf(o), act, AProject(pj)),
      // on anything
      (InGroup((o, g)), act, x), (Member((o, p)), act, x), (NodesOf(o), act, x)
    ).oneOf()
    // one in four begins only at the next tick; `d == 0` has ended already
    val r: Rule = { who: shape._1, may: shape._2, on: shape._3, since: if (late == 3) now + 1 else 0, until: now + d, by: "" }
    nondet sn = Nodes.oneOf()
    nondet sp = People.oneOf()
    nondet spr = Providers.oneOf()
    nondet sgs = Groups.powerset().oneOf()
    nondet sd = Set(0, 1, 2, Forever).oneOf()
    nondet what = 0.to(6).oneOf()
    nondet en = Nodes.oneOf()
    nondet eo = Orgs.oneOf()
    nondet epr = Providers.union(Set("")).oneOf()
    nondet gone = Nodes.oneOf()
    val k = if (hasCtx(en, eo)) pinOf(en, eo) else realKey.get(eo)
    // another provider, or one more node removed, or the node in (it holds the organisation from now on)
    val e: Entry = if (hasCtx(en, eo))
        (if (what == 5) { ...entryOf(en, eo), provider: epr } else { ...entryOf(en, eo), removed: Set(gone) })
      else { name: eo, key: k, number: 1, provider: epr, removed: Set() }
    all {
      cfg' = if (what == 0 or what == 2) { ...cfg, rules: cfg.rules.union(Set(r)) }
             else if (what >= 5) { ...cfg, pins: cfg.pins.setBy(en, m => m.put(eo, e)) }
             else cfg,
      signed' = if (what == 3 or what == 4) { ...signed, admissions: signed.admissions.union(Set({ key: k, node: sn })) }
                else signed,
      live' = if (what == 1 or what == 2 or what == 3) { ...live, signIns: live.signIns.union(Set({ provider: spr, person: sp, groups: sgs, node: sn, until: now + sd })) }
              else live,
      hist' = hist, hub' = hub, idp' = idp, now' = now,
    }
  }

  action advance = {
    nondet n = Nodes.oneOf()
    nondet n2 = Nodes.oneOf()
    nondet p = People.oneOf()
    nondet p2 = People.union(Set("")).oneOf()
    nondet p3 = People.union(Set("")).oneOf()
    nondet o = Orgs.oneOf()
    nondet o2 = Orgs.union(Set("")).oneOf()
    nondet g = Groups.oneOf()
    nondet t = Tools.oneOf()
    nondet s = Sessions.oneOf()
    nondet s2 = Sessions.union(Set("")).oneOf()
    nondet pj = Projects.oneOf()
    nondet x = Things.oneOf()
    nondet act = Actions.oneOf()
    nondet d = Set(0, 1, 2, 3, Forever).oneOf()
    nondet who = Set(
      Local(p), Member((o, p)), InGroup((o, g)), NodesOf(o),
      From(ASession(s)), From(AProject(pj)), From(AContext((n2, o))), From(ANode(n2)), From(x)
    ).oneOf()
    nondet about = Set(x, ATool(t), ASession(s), AProject(pj), AContext((n, o)), ANode(n)).oneOf()
    val r: Rule = { who: who, may: act, on: about, since: 0, until: now + d, by: "" }
    nondet old = cfg.rules.union(Set(r)).oneOf()
    // a sign-in that is kept, or none: somebody who could really be asking, and the node they would ask from;
    // half the time one the rule could mean (its person, or somebody in its group)
    val none: SignIn = { provider: "", person: p, groups: Set(), node: n, until: 0 }
    val meant = match old.who {
      | Member(m) => live.signIns.filter(z => z.person == m._2)
      | InGroup(m) => live.signIns.filter(z => z.groups.contains(m._2))
      | _ => Set()
    }
    nondet si0 = live.signIns.union(Set(none)).oneOf()
    nondet si1 = meant.union(Set(si0)).oneOf()
    nondet si = Set(si0, si1).oneOf()
    // the person the rule names, if it names one, or anybody
    val its = match old.who {
      | Local(m) => m
      | Member(m) => m._2
      | _ => si.person
    }
    nondet asker = Set(p, its, si.person).oneOf()
    nondet fromNode = Set(n, si.node, nodeOf(old.on)).oneOf()
    // a node the rule's node hears in organisation `o`, if there is one, or any node
    nondet heard = Nodes.filter(z => accepts(nodeOf(old.on), o, z)).union(Set(n)).oneOf()
    // a session the rule's `from` holds, if it has one, or any session
    val holds = match old.who {
      | From(y) => Sessions.filter(z => within(ASession(z), y))
      | _ => Set()
    }
    nondet s3 = holds.union(Set(s)).oneOf()
    // a session of nobody, if there is one: a rule for it need not end, on its own node
    nondet nb = Sessions.filter(z => ownerOf(z) == "").union(Set(s)).oneOf()
    nondet q0 = Set(
      (Change, AProject(pj), AddTool(t)), (Change, AProject(pj), RemoveTool(t)), (Change, AProject(pj), UndoLast),
      (Change, r.on, Allow(r)), (Change, old.on, Revoke(old)), (Change, x, Allow(r)), (Change, x, NoEdit),
      // a rule that is in the table, taken back through another thing, with another verb or for somebody else
      (Change, x, Revoke(old)), (Change, old.on, Revoke({ ...old, may: act })), (Change, old.on, Revoke({ ...old, who: who })),
      // a rule for one session, with any end, on the session's node or on a tool
      (Change, ANode(hostOf(nb)), Allow({ ...r, who: From(ASession(nb)), on: ANode(hostOf(nb)) })),
      (Change, ATool(t), Allow({ ...r, who: From(ASession(nb)), on: ATool(t) })),
      (See, x, NoEdit), (Watch, ASession(s), NoEdit), (Write, ASession(s), NoEdit), (Approve, ASession(s), NoEdit),
      (Open, AProject(pj), NoEdit), (Call, ATool(t), NoEdit), (act, x, NoEdit), (act, about, Allow(r))
    ).oneOf()
    // half the time, where a project has a tool edit to undo, the question is that undo: the walk rarely
    // gets there, and an undo that fits would otherwise be asked a handful of times in thousands
    nondet u = Projects.filter(k => lastToolEdit(k).size() > 0).union(Set(pj)).oneOf()
    nondet coin = Set(0, 1).oneOf()
    val q = if (coin == 0 and lastToolEdit(u).size() > 0) (Change, AProject(u), UndoLast) else q0
    nondet f = Set(n, nodeOf(q._2)).oneOf()
    nondet kind = 0.to(11).oneOf()
    // the thing a rule in the table is about, or something inside it, and the organisation its who names
    nondet inner = Things.filter(y => within(y, old.on)).union(Set(old.on)).oneOf()
    val named = if (namesOrg(old.who) != "") namesOrg(old.who) else o
    val a: Ask =
      // an honest session's call or question to another agent, as `sessionAsks` builds it
      if (kind == 0) mkAsk(live.nextId, hostOf(s), orgOf(s), ownerOf(s), s, if (q._1 == Open) Open else Call,
                           if (q._1 == Open) AProject(pj) else ATool(t), NoEdit, p2, p3)
      // an honest person's ask, on the machine or from a node they may be signed in on, as `askAs` builds it
      else if (kind == 1 or kind == 2) mkAsk(live.nextId, f, o, p, "", q._1, q._2, q._3, p, "")
      // a change applied in the chat, as `chat` builds it
      else if (kind == 3) mkAsk(live.nextId, nodeOf(q._2), "", p, "", Change, q._2, q._3, p2, "")
      // what a rule in the table could cover: its verb on its thing, by the person it names or one who is
      // signed in, from their node, in the organisation the rule names
      else if (kind == 6) mkAsk(live.nextId, fromNode, named, asker, "", old.may, inner, NoEdit, asker, "")
      // the same, asked by a session the rule could mean, in its owner's name, from the node that runs it,
      // in its project's organisation or in either
      else if (kind == 7 or kind == 8) mkAsk(live.nextId, hostOf(s3), if (kind == 7) orgOf(s3) else o, ownerOf(s3), s3,
                                             old.may, inner, NoEdit, p2, p3)
      // the person the rule names, from a node its node hears: a person of the machine is covered only on it
      else if (kind == 5) mkAsk(live.nextId, heard, o, its, "", old.may, inner, NoEdit, its, "")
      // somebody who is signed in, from the node they are signed in on, with the rule's verb, in either
      // organisation: only the organisation, of the ask or of the thing, can be wrong
      else if (kind == 9) mkAsk(live.nextId, si.node, o, si.person, "", old.may, inner, NoEdit, si.person, "")
      // a session's ask as some node tells it: the session is real, the node need not be the one that runs it
      else if (kind == 10) mkAsk(live.nextId, fromNode, if (o2 == "") orgOf(s3) else o2, ownerOf(s3), s3,
                                 old.may, inner, NoEdit, p2, p3)
      // any verb on the rule's thing, by somebody who is signed in, from the node they are signed in on
      else if (kind == 11) mkAsk(live.nextId, si.node, named, si.person, "", act, inner, NoEdit, si.person, "")
      // anything at all, to any node
      else { id: live.nextId, from: n, to: if (coin == 0) nodeOf(q._2) else n2, org: o2, person: p2, session: s2,
             act: q._1, on: q._2, edit: q._3, speaker: p3, approver: p2 }
    // before a session asks: any session, or the one a rule is about; a tool plugged into its project, or
    // anything; whoever, or the person a rule names
    nondet hs = Set(s, if (sessionOf(old.on) != "") sessionOf(old.on) else s).oneOf()
    nondet hx = Set(ATool(t), AProject(pj), x).union(plugged(projectOf(hs)).map(k => ATool(k))).oneOf()
    nondet hp = Set(p2, asker).oneOf()
    nondet ha = Set(p3, asker).oneOf()
    nondet turn = Set(0, 1, 2).oneOf()
    all {
      if (seeded and turn == 0) seed else step,
      seeded' = seeded,
      probe' = {
        ask: a, allowed: allowed(a), fits: fits(a),
        session: hs, on: hx, speaker: hp, approver: ha, hostAllows: hostAllows(hs, hx, hp, ha),
        undoable: Projects.filter(k => lastToolEdit(k).size() > 0),
        open: tuples(Projects, Tools).filter(k => available(k._1, k._2)),
      },
    }
  }
}
