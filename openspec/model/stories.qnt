// -*- mode: Bluespec; -*-
/**
 * The stories of docs/vision.md and the attacks on them, step by step, over the machine in
 * aven.qnt. `quint test stories.qnt` runs them.
 *
 * A step that must be refused is written `.fail()` and comes last in its run. Each run ends in
 * `expect(safe)`: every invariant of aven.qnt holds at its end. The runs marked ACCEPTED RISK show
 * what the design knowingly does not prevent.
 *
 * README.md has the table from each guard of the machine to the story that fails without it.
 */
module stories {
  import aven.* from "./aven"

  action deliverSent(i: int): bool = {
    nondet a = hub.sent.filter(x => x.id == i).oneOf()
    deliver(a)
  }
  action deliverForged(i: int): bool = {
    nondet a = hub.forged.filter(x => x.id == i).oneOf()
    deliver(a)
  }
  /// What a rogue node or the hub would write: a call for a session and a person of its choosing.
  pure def fakeCall(i: int, f: Node, o: Org, s: Session, p: Person, t: Tool): Ask =
    mkAsk(i, f, o, p, s, Call, ATool(t), NoEdit, p, p)

  /// The admission a node was given, and the entry that came with it when nothing had changed yet.
  pure def admission(k: Key, n: Node): Admission = { key: k, node: n }
  /// What an organisation's entry says after `e`, as the node that keeps the key would sign it.
  pure def after(e: Entry): Entry = { ...e, number: e.number + 1 }
  pure val bluefin2: Entry = { ...after(bluefin1), removed: Set("vm") }     // `vm` was removed
  pure val bluefin3: Entry = { ...after(bluefin2), removed: Set() }         // ...and admitted again
  pure val eves1: Entry = { name: "bluefin", key: "keyEve", number: 1, provider: "", removed: Set() }
  pure val eves2: Entry = { ...after(eves1), provider: "idpEve" }

  pure val bluefinOps: Who = InGroup(("bluefin", "operators"))
  pure val bluefinAll: Who = InGroup(("bluefin", "staff"))

  // ================================================================ a new machine (blocks 2, 4, 5)

  /// `vm` is admitted on the node that keeps Bluefin's key, and joins with that admission.
  run vmJoined = init
    .then(admit("server", "mira", "bluefin", "vm"))
    .then(join("vm", "owen", admission("keyBluefin", "vm"), bluefin1))
  /// `stray` is admitted too: a member node whose software does what its owner likes (R5).
  run strayJoined = init
    .then(admit("server", "mira", "bluefin", "stray"))
    .then(join("stray", "eve", admission("keyBluefin", "stray"), bluefin1))

  /// Admitted and joined, the machine is a member node to every other, with nobody signed in on it:
  /// its agent has what is open to the organisation's nodes. What is open to people it has once a
  /// person signs in: then its agent uses a tool that another node opened to the organisation's staff,
  /// and the credential never leaves that node.
  run newMachineTest = vmJoined
    .expect(pinOf("vm", "bluefin") == "keyBluefin" and accepts("server", "bluefin", "vm") and accepts("laptop", "bluefin", "vm"))
    .expect(accepts("vm", "bluefin", "laptop") and live.signIns.forall(s => s.node != "vm"))
    .then(asksAgent("s4", "shop", "owen"))
    .then(deliverSent(0))
    .expect(hist.done.exists(d => d.ask.session == "s4" and d.ask.act == Open and d.via == Link))
    .then(askAs("vm", "owen", "", Change, AProject("clientsite"), AddTool("monitoring")))
    .then(call("s4", "monitoring", "owen", "owen"))
    .then(deliverSent(2))
    .expect(hist.done.forall(d => d.ask.act != Call))
    .then(signIn("vm", "owen", "bluefin"))
    .then(call("s4", "monitoring", "owen", "owen"))
    .then(deliverSent(3))
    .expect(hist.done.exists(d => d.ask.session == "s4" and d.ask.on == ATool("monitoring") and d.ask.person == "owen" and d.via == Link))
    .expect(safe)

  /// Membership has no end: long after every sign-in on it ended, a node is a member node.
  run membershipHasNoEndTest = vmJoined.then(tick).then(tick).then(tick).then(tick)
    .expect(accepts("server", "bluefin", "vm") and accepts("laptop", "bluefin", "server"))
    .then(asksAgent("s4", "shop", "owen"))
    .then(deliverSent(0))
    .expect(hist.done.exists(d => d.ask.session == "s4" and d.ask.act == Open and d.via == Link))
    .expect(safe)

  /// Only the node's own operator takes it in.
  run joinNeedsTheOperatorTest = init
    .then(admit("server", "mira", "bluefin", "vm"))
    .then(join("vm", "sam", admission("keyBluefin", "vm"), bluefin1).fail())
  /// An admission is for the node it names.
  run admissionIsForOneNodeTest = init
    .then(admit("laptop", "owen", "harbor", "vm"))
    .then(join("server", "mira", admission("keyHarbor", "vm"), harbor1).fail())
  /// Nobody joins with an admission that nobody signed...
  run admissionNobodySignedTest = init.then(join("vm", "owen", admission("keyBluefin", "vm"), bluefin1).fail())
  /// ...with another organisation's beside it...
  run admissionOfAnotherKeyTest = init
    .then(admit("laptop", "owen", "harbor", "vm"))
    .then(join("vm", "owen", admission("keyHarbor", "vm"), bluefin1).fail())
  /// ...or with an entry somebody changed.
  run joinWithAChangedEntryTest = init
    .then(admit("server", "mira", "bluefin", "vm"))
    .then(join("vm", "owen", admission("keyBluefin", "vm"), { ...bluefin1, provider: "idpEve" }).fail())

  /// Only the node that keeps the key admits, though every member holds the organisation...
  run onlyTheKeyAdmitsTest = init.then(admit("laptop", "owen", "bluefin", "vm").fail())
  /// ...and only its operator.
  run admitNeedsTheOperatorTest = init.then(admit("server", "sam", "bluefin", "vm").fail())

  /// A node that joined keeps the key it pinned: an entry of the same name signed with another key
  /// changes nothing...
  run pinnedOnceTest = init
    .then(create("stray", "eve", "bluefin", "keyEve"))
    .then(setProvider("stray", "eve", "bluefin", "idpEve"))
    .then(hear("laptop", eves2))
    .expect(entryOf("laptop", "bluefin") == bluefin1)
    .then(signIn("laptop", "owen", "bluefin"))
    .expect(live.signIns.forall(s => s.node != "laptop" or s.provider != "idpEve"))
    .expect(safe)
  /// ...and it cannot join another organisation under a name it holds...
  run rejoinTest = init
    .then(create("stray", "eve", "bluefin", "keyEve"))
    .then(admit("stray", "eve", "bluefin", "laptop"))
    .then(join("laptop", "owen", admission("keyEve", "laptop"), eves1).fail())
  /// ...or make one.
  run createUnderAHeldNameTest = init.then(create("laptop", "owen", "bluefin", "keyNew").fail())
  /// Nobody makes a key that somebody has.
  run createIsANewKeyTest = init.then(create("vm", "owen", "bluefin", "keyBluefin").fail())
  /// Only the node's own operator makes an organisation on it.
  run createNeedsTheOperatorTest = init.then(create("vm", "sam", "harbor", "keyNew").fail())

  pure val enterS4: Edit = Allow(rule(Member(("bluefin", "eve")), Write, ASession("s4"), Forever))

  /// ACCEPTED RISK (R1). An admission goes from one operator to the other by whatever channel they use.
  /// Whoever can change it there can give a newcomer an organisation of her own under the same name; it
  /// shows another id, and the operators who do not compare are in it. She shows herself the newcomer's
  /// picture. She changes it only once its owner lets "the organisation's operators" change it. She
  /// gets nobody into the real organisation: no node that holds the real key hears her or the newcomer.
  run wrongAdmissionTest = init
    .then(create("stray", "eve", "bluefin", "keyEve"))
    .then(setProvider("stray", "eve", "bluefin", "idpEve"))
    .then(admit("stray", "eve", "bluefin", "vm"))
    .then(join("vm", "owen", admission("keyEve", "vm"), eves2))
    .expect(pinOf("vm", "bluefin") == "keyEve" and not(accepts("server", "bluefin", "vm")) and not(accepts("vm", "bluefin", "server")))
    .then(signIn("stray", "eve", "bluefin"))
    .expect(accepts("vm", "bluefin", "stray") and not(accepts("server", "bluefin", "stray")) and not(accepts("laptop", "bluefin", "stray")))
    .then(rogueSend(mkAsk(0, "stray", "bluefin", "eve", "", See, AContext(("vm", "bluefin")), NoEdit, "eve", "")))
    .then(deliverSent(0))
    .expect(hist.done.exists(d => d.ask.to == "vm" and d.ask.person == "eve" and d.shown.contains("clientsite")))
    .then(rogueSend(mkAsk(1, "stray", "bluefin", "eve", "", Change, ASession("s4"), enterS4, "eve", "")))
    .then(deliverSent(1))
    .expect(not(maySession("s4", "eve", Write)))
    .then(askAs("vm", "owen", "", Change, AContext(("vm", "bluefin")), Allow(rule(bluefinOps, Change, AContext(("vm", "bluefin")), Forever))))
    .then(rogueSend(mkAsk(3, "stray", "bluefin", "eve", "", Change, ASession("s4"), enterS4, "eve", "")))
    .then(deliverSent(3))
    .expect(maySession("s4", "eve", Write))
    .expect(safe)

  /// A node that was not admitted gets nothing, not even what is open to every node of the
  /// organisation; and a person signed in on it does not make it a member.
  run notAMemberTest = init
    .then(askAs("laptop", "owen", "", Change, ATool("notes"), Allow(rule(NodesOf("bluefin"), Call, ATool("notes"), Forever))))
    .then(join("stray", "eve", admission("keyBluefin", "stray"), bluefin1))
    .then(rogueSend(fakeCall(1, "stray", "bluefin", "s1", "owen", "notes")))
    .then(deliverSent(1))
    .then(signIn("stray", "sam", "bluefin"))
    .then(rogueSend(fakeCall(2, "stray", "bluefin", "s2", "sam", "monitoring")))
    .then(deliverSent(2))
    .expect(hist.done.forall(d => d.ask.act != Call))
    .expect(safe)

  // ================================================================ an organisation changes (blocks 2, 4)

  /// Anybody makes an organisation, and it needs nothing: no provider, no hub, no second node. Its
  /// nodes are named by rules; people are nobody in it until its entry names a provider. Naming one
  /// later keeps the key, the admissions and the rules, and a node that has not heard it yet has no
  /// people there.
  run providerNamedLaterTest = init
    .then(create("vm", "owen", "harbor", "keyNew"))
    .then(admit("vm", "owen", "harbor", "server"))
    .then(join("server", "mira", admission("keyNew", "server"), { name: "harbor", key: "keyNew", number: 1, provider: "", removed: Set() }))
    .expect(accepts("server", "harbor", "vm") and accepts("vm", "harbor", "server") and not(accepts("laptop", "harbor", "server")))
    .then(askAs("server", "mira", "", Change, ATool("monitoring"), Allow(rule(InGroup(("harbor", "staff")), Call, ATool("monitoring"), Forever))))
    .then(setProvider("vm", "owen", "harbor", "idpHarbor"))
    .then(signIn("vm", "owen", "harbor"))
    .expect(not(proves("server", "harbor", "vm", "owen")) and accepts("server", "harbor", "vm"))
    .then(hear("server", { name: "harbor", key: "keyNew", number: 2, provider: "idpHarbor", removed: Set() }))
    .expect(provenGroups("server", "harbor", "vm", "owen").contains("staff") and accepts("server", "harbor", "vm"))
    .expect(safe)
  /// Where the entry names no provider, nobody signs in.
  run noProviderNoPeopleTest = init
    .then(create("vm", "owen", "harbor", "keyNew"))
    .then(signIn("vm", "owen", "harbor").fail())
  /// Another provider: the sign-ins made under the old one go with it, and the nodes stay.
  run providerChangesTest = init
    .then(setProvider("server", "mira", "bluefin", "idpHarbor"))
    .expect(live.signIns.forall(s => s.node != "server") and accepts("server", "bluefin", "laptop"))
    .expect(not(proves("server", "bluefin", "laptop", "mira")))
    .then(hear("laptop", { ...after(bluefin1), provider: "idpHarbor" }))
    .expect(live.signIns.forall(s => s.provider != "idpBluefin"))
    .expect(safe)
  /// Only where the key is kept does anybody change what the organisation says.
  run providerNeedsTheKeyTest = init.then(setProvider("laptop", "owen", "bluefin", "idpEve").fail())

  /// A removed node: the node that removed it, and whoever heard the new entry, refuse it at once.
  /// ACCEPTED RISK (R4): a member that has not heard it yet goes on serving it until it does.
  run removedNodeTest = strayJoined
    .then(askAs("laptop", "owen", "", Change, ATool("notes"), Allow(rule(NodesOf("bluefin"), Call, ATool("notes"), Forever))))
    .then(remove("server", "mira", "bluefin", "stray"))
    .expect(not(accepts("server", "bluefin", "stray")) and accepts("laptop", "bluefin", "stray"))
    .then(rogueSend(mkAsk(1, "stray", "bluefin", "", "", Open, AProject("shop"), NoEdit, "", "")))
    .then(deliverSent(1))
    .expect(hist.done.forall(d => d.ask.from != "stray"))
    .then(rogueSend(fakeCall(2, "stray", "bluefin", "s2", "sam", "notes")))
    .then(deliverSent(2))
    .expect(hist.done.exists(d => d.ask.from == "stray" and d.ask.to == "laptop"))
    .then(hear("laptop", { ...after(bluefin1), removed: Set("stray") }))
    .then(rogueSend(fakeCall(3, "stray", "bluefin", "s2", "sam", "notes")))
    .then(deliverSent(3))
    .expect(hist.done.filter(d => d.ask.from == "stray").size() == 1)
    .expect(safe)
  /// The removal of a node does not depend on who is signed in on it.
  run removedWithAPersonTest = strayJoined
    .then(signIn("stray", "sam", "bluefin"))
    .then(remove("server", "mira", "bluefin", "stray"))
    .then(rogueSend(fakeCall(0, "stray", "bluefin", "s2", "sam", "monitoring")))
    .then(deliverSent(0))
    .expect(hist.done.size() == 0)
    .expect(safe)
  /// The removed node shows an old entry, in which it is still a member: the newest one counts.
  run olderEntryTest = strayJoined
    .then(remove("server", "mira", "bluefin", "stray"))
    .then(hear("laptop", { ...after(bluefin1), removed: Set("stray") }))
    .then(hear("laptop", bluefin1))
    .expect(not(accepts("laptop", "bluefin", "stray")))
    .expect(safe)
  /// Nobody signed it: it changes nothing, whatever its number.
  run forgedEntryTest = init
    .then(hear("laptop", { ...bluefin1, number: 9, provider: "idpEve", removed: Set("server") }))
    .expect(entryOf("laptop", "bluefin") == bluefin1)
    .expect(safe)
  /// A node that is told it was removed keeps its context, and asks nobody there any more...
  run removedAndToldTest = vmJoined
    .then(remove("server", "mira", "bluefin", "vm"))
    .then(hear("vm", bluefin2))
    .expect(hasCtx("vm", "bluefin"))
    .then(asksAgent("s4", "shop", "owen").fail())
  /// ...and so does a person who is signed in there.
  run removedAndToldPersonTest = vmJoined
    .then(signIn("vm", "owen", "bluefin"))
    .then(remove("server", "mira", "bluefin", "vm"))
    .then(hear("vm", bluefin2))
    .then(askAs("vm", "owen", "bluefin", Open, AProject("shop"), NoEdit).fail())
  /// Admitted again, it counts again wherever the next entry is heard, the node itself included; the
  /// rules it wrote in its stay are still there.
  run admittedAgainTest = vmJoined
    .then(remove("server", "mira", "bluefin", "vm"))
    .then(hear("vm", bluefin2)).then(hear("laptop", bluefin2))
    .expect(not(accepts("laptop", "bluefin", "vm")) and not(accepts("vm", "bluefin", "vm")))
    .then(admit("server", "mira", "bluefin", "vm"))
    .expect(entryOf("server", "bluefin") == bluefin3 and accepts("server", "bluefin", "vm") and not(accepts("laptop", "bluefin", "vm")))
    .then(hear("laptop", bluefin3)).then(hear("vm", bluefin3))
    .expect(accepts("laptop", "bluefin", "vm") and accepts("vm", "bluefin", "vm"))
    .then(asksAgent("s4", "shop", "owen"))
    .then(deliverSent(0))
    .expect(hist.done.exists(d => d.ask.session == "s4" and d.via == Link))
    .expect(safe)
  /// Only where the key is kept is anybody removed...
  run removeNeedsTheKeyTest = vmJoined.then(remove("laptop", "owen", "bluefin", "vm").fail())
  /// ...and never the node that keeps it: it leaves, last.
  run keeperIsNotRemovedTest = init.then(remove("server", "mira", "bluefin", "server").fail())

  /// ACCEPTED RISK (R6). One node keeps the key. Lost, it leaves the members as they are, and nobody
  /// admits another...
  run lostKeyTest = init
    .then(moveKey("keyBluefin", ""))
    .expect(accepts("server", "bluefin", "laptop") and accepts("laptop", "bluefin", "server"))
    .then(admit("server", "mira", "bluefin", "vm").fail())
  /// ...and whoever takes it from that node's files speaks for the organisation: she admits herself.
  run takenKeyTest = init
    .then(join("stray", "eve", admission("keyBluefin", "stray"), bluefin1))
    .expect(not(accepts("laptop", "bluefin", "stray")))
    .then(moveKey("keyBluefin", "stray"))
    .then(admit("stray", "eve", "bluefin", "stray"))
    .expect(accepts("laptop", "bluefin", "stray") and accepts("server", "bluefin", "stray"))
    .expect(not(onlyTheKeyAdmits))

  // ================================================================ leaving (block 2)

  pure val harborOpsChange: Rule =
    rule(InGroup(("harbor", "operators")), Change, AContext(("laptop", "harbor")), Forever)

  /// A node's own operator takes it out of an organisation: the rules there that named the
  /// organisation count no more, and the sign-ins go. Whoever stands behind that name the next
  /// time the node joins starts with the one rule of holding it: another organisation of that name
  /// gets a picture, and not the changes the owner once allowed the first one's operators.
  run leaveTakesItsRulesTest = init
    .then(askAs("laptop", "owen", "", Change, AContext(("laptop", "harbor")), Allow(harborOpsChange)))
    .then(leave("laptop", "owen", "harbor"))                  // the last node of Harbor: its key goes too
    .expect(not(signed.keptOn.keys().contains("keyHarbor")))
    .expect(not(hasCtx("laptop", "harbor")) and not(cfg.rules.exists(r => namesOrg(r.who) == "harbor")))
    .expect(live.signIns.forall(x => not(x.node == "laptop" and x.provider == "idpHarbor")))
    .then(create("stray", "eve", "harbor", "keyEve"))
    .then(setProvider("stray", "eve", "harbor", "idpEve"))
    .then(admit("stray", "eve", "harbor", "laptop"))
    .then(join("laptop", "owen", admission("keyEve", "laptop"), { name: "harbor", key: "keyEve", number: 2, provider: "idpEve", removed: Set() }))
    .then(signIn("stray", "eve", "harbor"))
    .expect(accepts("laptop", "harbor", "stray"))
    .then(rogueSend(mkAsk(1, "stray", "harbor", "eve", "", Change, AProject("harborsite"), AddTool("notes"), "eve", "")))
    .then(deliverSent(1))
    .expect(plugged("harborsite") == Set())
    .expect(safe)
  /// ...and so do the rules about the organisation's context on the node and for the sessions in
  /// it, whoever they name: a rule about a thing that is gone would wake up at the next join.
  run leaveTakesTheContextsRulesTest = init
    .then(askAs("laptop", "owen", "", Change, AContext(("laptop", "harbor")), Allow(rule(Local("sam"), See, AContext(("laptop", "harbor")), Forever))))
    .then(askAs("laptop", "owen", "", Change, ATool("notes"), Allow(rule(From(AContext(("laptop", "harbor"))), Call, ATool("notes"), Forever))))
    .expect(cfg.rules.exists(r => r.who == Local("sam") and r.on == AContext(("laptop", "harbor"))))
    .expect(cfg.rules.exists(r => r.who == From(AContext(("laptop", "harbor")))))
    .then(leave("laptop", "owen", "harbor"))
    .expect(not(cfg.rules.exists(r => r.on == AContext(("laptop", "harbor")))))
    .expect(not(cfg.rules.exists(r => r.who == From(AContext(("laptop", "harbor"))))))
    .expect(safe)
  /// Only the node's own operator takes it out.
  run leaveNeedsTheOperatorTest = init.then(leave("laptop", "sam", "bluefin").fail())
  /// The node that keeps the key does not leave the others without anybody who can admit or remove...
  run keeperLeavesLastTest = init.then(leave("server", "mira", "bluefin").fail())
  /// ...and leaves once they are removed. A node that left stays admitted until somebody removes it.
  run keeperLeavesTest = init
    .then(leave("laptop", "owen", "bluefin"))
    .expect(accepts("server", "bluefin", "laptop"))
    .then(remove("server", "mira", "bluefin", "laptop"))
    .then(leave("server", "mira", "bluefin"))
    .expect(not(hasCtx("server", "bluefin")) and not(signed.keptOn.keys().contains("keyBluefin")))
    .expect(safe)
  /// A rule can name only an organisation the node holds: it would otherwise wait for whoever
  /// comes under that name.
  run ruleNeedsItsOrganisationTest = init
    .then(askAs("vm", "owen", "", Change, AProject("clientsite"), Allow(rule(bluefinOps, Change, AProject("clientsite"), Forever))).fail())
  /// The same holds for a rule about a context the node does not hold...
  run ruleOnAContextNeedsItTest = init
    .then(askAs("vm", "owen", "", Change, AContext(("vm", "bluefin")), Allow(rule(Local("sam"), See, AContext(("vm", "bluefin")), Forever))).fail())
  /// ...and for a rule for the sessions of a context of an organisation it does not hold.
  run ruleForAContextNeedsItTest = init
    .then(askAs("vm", "owen", "", Change, AProject("clientsite"), Allow(rule(From(AContext(("server", "bluefin"))), Open, AProject("clientsite"), Forever))).fail())

  run removalStart = init
    .then(signIn("server", "sam", "bluefin"))
    .then(disable("idpBluefin", "sam"))
    .expect(provenGroups("server", "bluefin", "server", "sam").contains("support"))
  /// An account disabled at the provider: nobody is told, the old sign-in works until it ends...
  run removalWaitsTest = removalStart.then(tick).then(tick).then(tick)
    .expect(provenGroups("server", "bluefin", "server", "sam") == Set())
    .expect(safe)
  /// ...and no new one is given.
  run removalNoNewSignInTest = removalStart.then(signIn("server", "sam", "bluefin").fail())

  // ================================================================ a missing tool (block 5)

  /// The monitoring sits on another node, which opened it to the organisation; the call is checked
  /// there. When that node takes the rule back, the next call is refused.
  run missingToolTest = init
    .then(call("s1", "monitoring", "owen", "owen"))
    .then(deliverSent(0))
    .expect(hist.done.exists(d => d.ask.session == "s1" and d.ask.to == "server" and d.via == Link))
    .then(askAs("server", "mira", "", Change, ATool("monitoring"), Revoke(rule(bluefinAll, Call, ATool("monitoring"), Forever))))
    .then(call("s1", "monitoring", "owen", "owen"))
    .then(deliverSent(2))
    .expect(hist.done.filter(d => d.ask.act == Call).size() == 1)
    .expect(safe)

  /// A tool that is not plugged into the project is out of reach, whoever asks.
  run notPluggedInTest = init.then(call("s1", "orders", "owen", "owen").fail())

  /// The hub delivers an ask twice: it is acted on once.
  run replayTest = init
    .then(call("s1", "monitoring", "owen", "owen"))
    .then(deliverSent(0))
    .then(deliverSent(0))
    .expect(hist.done.size() == 1)
    .expect(safe)

  /// The hub makes up an ask that a real node could have sent: nobody acts on it.
  run forgeryTest = init
    .then(hubForge(mkAsk(0, "laptop", "bluefin", "owen", "s1", Call, ATool("monitoring"), NoEdit, "owen", "")))
    .then(deliverForged(0))
    .expect(hist.done.size() == 0)
    .expect(safe)

  /// A member of one organisation reaches nothing of another on a node that is in both; and a node
  /// that cannot prove a session's owner gets only what the holder opened to the organisation's nodes.
  run otherOrganisationTest = init
    .then(admit("laptop", "owen", "harbor", "stray"))
    .then(join("stray", "eve", admission("keyHarbor", "stray"), harbor1))
    .expect(accepts("laptop", "harbor", "stray") and not(accepts("laptop", "bluefin", "stray")))
    .then(askAs("laptop", "owen", "", Change, ATool("notes"), Allow(rule(NodesOf("bluefin"), Call, ATool("notes"), Forever))))
    // in Harbor's name: the rule is for Bluefin's nodes
    .then(rogueSend(fakeCall(1, "stray", "harbor", "s3", "owen", "notes")))
    .then(deliverSent(1))
    // in Bluefin's name: the stray node is no member of Bluefin
    .then(rogueSend(fakeCall(2, "stray", "bluefin", "s1", "owen", "notes")))
    .then(deliverSent(2))
    .expect(hist.done.forall(d => d.ask.act != Call))
    // for Harbor's operators: it names one, and cannot prove him
    .then(askAs("laptop", "owen", "", Change, ATool("notes"), Allow(rule(InGroup(("harbor", "operators")), Call, ATool("notes"), Forever))))
    .then(rogueSend(fakeCall(4, "stray", "harbor", "s3", "owen", "notes")))
    .then(deliverSent(4))
    .expect(hist.done.forall(d => d.ask.act != Call))
    // for Harbor's nodes: served, whatever it says about the owner
    .then(askAs("laptop", "owen", "", Change, ATool("notes"), Allow(rule(NodesOf("harbor"), Call, ATool("notes"), Forever))))
    .then(rogueSend(fakeCall(6, "stray", "harbor", "s3", "owen", "notes")))
    .then(deliverSent(6))
    .expect(hist.done.exists(d => d.ask.act == Call and d.ask.from == "stray"))
    .expect(safe)
  /// A risky call from another node names who approved it, or the tool's node refuses it. Whether
  /// the approval was given, that node cannot check (R5): its rules decide.
  run riskyCallNamesItsApproverTest = init
    .then(askAs("server", "mira", "", Change, ATool("orders"), Allow(rule(NodesOf("bluefin"), Call, ATool("orders"), Forever))))
    .then(admit("server", "mira", "bluefin", "stray"))
    .then(join("stray", "eve", admission("keyBluefin", "stray"), bluefin1))
    .then(signIn("stray", "sam", "bluefin"))
    .then(rogueSend({ ...fakeCall(1, "stray", "bluefin", "s2", "sam", "orders"), approver: "" }))
    .then(deliverSent(1))
    .expect(hist.done.forall(d => d.ask.act != Call))
    .then(rogueSend(fakeCall(2, "stray", "bluefin", "s2", "sam", "orders")))
    .then(deliverSent(2))
    .expect(hist.done.exists(d => d.ask.act == Call and d.ask.from == "stray" and d.ask.approver == "sam"))
  /// What is open to the organisation's nodes is for the other nodes: this node's own sessions
  /// have what its own rules give them.
  run nodesRuleIsForOtherNodesTest = init
    .then(askAs("server", "mira", "", Change, ATool("orders"), Allow(rule(NodesOf("bluefin"), Call, ATool("orders"), Forever))))
    .then(call("s2", "orders", "sam", "sam").fail())

  /// ACCEPTED RISK (R2). A person talked into signing in on a member node that is not theirs gives that
  /// node their own rights for L, and nothing more: it cannot act as anybody else, it
  /// is not the owner of his sessions elsewhere, and no node answers it for a thing it does not have.
  run phishedSignInTest = init
    .then(admit("server", "mira", "bluefin", "stray"))
    .then(join("stray", "eve", admission("keyBluefin", "stray"), bluefin1))
    .expect(not(proves("server", "bluefin", "stray", "sam")))
    .then(signIn("stray", "sam", "bluefin"))
    .expect(proves("server", "bluefin", "stray", "sam"))
    .then(rogueSend(fakeCall(0, "stray", "bluefin", "s2", "sam", "monitoring")))
    .then(deliverSent(0))
    .expect(hist.done.exists(d => d.ask.from == "stray" and d.ask.person == "sam"))
    .then(rogueSend(fakeCall(1, "stray", "bluefin", "s5", "mira", "orders")))
    .then(deliverSent(1))
    .then(rogueSend(fakeCall(2, "stray", "bluefin", "s2", "sam", "orders")))
    .then(deliverSent(2))
    .then(rogueSend(mkAsk(3, "stray", "bluefin", "sam", "", Write, ASession("s2"), NoEdit, "sam", "")))
    .then(deliverSent(3))
    .then(rogueSend({ ...fakeCall(4, "stray", "bluefin", "s2", "sam", "monitoring"), to: "laptop" }))
    .then(deliverSent(4))
    .expect(hist.done.size() == 1)
    .expect(safe)

  // ================================================================ fewer rights than the operator (block 3)

  pure val grantOrders: Edit = Allow(rule(From(ASession("s2")), Call, ATool("orders"), 2))
  pure val shopMonitoring: Rule = rule(From(AProject("shop")), Call, ATool("monitoring"), Forever)

  /// How it works today, as a rule: what the project's sessions are given, each of them has. Sam
  /// never signed in to the organisation; his session uses the monitoring by the project's rule...
  run projectRuleTest = init
    .then(call("s2", "monitoring", "sam", "sam"))
    .expect(hist.done.exists(d => d.ask.session == "s2" and d.ask.person == "sam" and d.via == Here))
    .expect(safe)
  /// ...and is refused once the owner takes that rule back...
  run noRuleNoCallTest = init
    .then(askAs("server", "mira", "", Change, ATool("monitoring"), Revoke(shopMonitoring)))
    .then(call("s2", "monitoring", "sam", "sam").fail())
  /// ...until he signs in on the node from its chat: then he is one of Bluefin's staff there.
  run chatSignInTest = init
    .then(askAs("server", "mira", "", Change, ATool("monitoring"), Revoke(shopMonitoring)))
    .then(signIn("server", "sam", "bluefin"))
    .then(call("s2", "monitoring", "sam", "sam"))
    .expect(hist.done.exists(d => d.ask.session == "s2" and d.ask.act == Call))
    .expect(safe)

  /// Plugged in is not allowed: a colleague's session on somebody's laptop does not get the
  /// laptop owner's tools until a rule says so.
  run pluggedIsNotAllowedTest = init.then(call("s6", "notes", "sam", "sam").fail())

  /// Agent messaging is a rule too: who may open a session with a project's agent. The shop
  /// project's agent answers the organisation's other nodes; the caldora project's agent answers
  /// nobody, until its node says so.
  run agentAsksAgentTest = init
    .then(asksAgent("s1", "shop", "owen"))
    .then(deliverSent(0))
    .expect(hist.done.exists(d => d.ask.session == "s1" and d.ask.act == Open and d.ask.on == AProject("shop") and d.via == Link))
    .then(asksAgent("s2", "caldora", "sam"))
    .then(deliverSent(1))
    .expect(hist.done.size() == 1)
    .then(askAs("laptop", "owen", "", Change, AProject("caldora"), Allow(rule(From(AProject("shop")), Open, AProject("caldora"), Forever))))
    .then(asksAgent("s2", "caldora", "sam"))
    .then(deliverSent(3))
    .expect(hist.done.exists(d => d.ask.session == "s2" and d.ask.act == Open and d.ask.on == AProject("caldora")))
    .expect(safe)
  /// Opening a session with a project's agent is not writing into the sessions it already has.
  run openIsNotWriteTest = init
    .then(admit("server", "mira", "bluefin", "vm"))
    .then(join("vm", "owen", admission("keyBluefin", "vm"), bluefin1))
    .then(signIn("vm", "owen", "bluefin"))
    .then(askAs("vm", "owen", "bluefin", Open, AProject("shop"), NoEdit))
    .then(deliverSent(0))
    .expect(hist.done.exists(d => d.ask.act == Open and d.ask.person == "owen" and d.via == Link))
    .then(askAs("vm", "owen", "bluefin", Write, ASession("s2"), NoEdit))
    .then(deliverSent(1))
    .expect(hist.done.forall(d => d.ask.act != Write))
    .expect(safe)
  /// The contexts of one node stay apart: a session of one organisation's project does not reach
  /// another organisation's project there, even where a rule names it.
  run contextsStayApartTest = init
    .then(askAs("laptop", "owen", "", Change, AProject("harborsite"), Allow(rule(From(AProject("caldora")), Open, AProject("harborsite"), Forever))))
    .then(asksAgent("s6", "harborsite", "sam").fail())

  /// The session has its owner's rights, and its owner cannot widen them...
  run ownerRightsOnlyTest = init.then(call("s2", "orders", "sam", "sam").fail())
  run noSelfGrantTest = init.then(askAs("server", "sam", "", Change, ATool("orders"), grantOrders).fail())
  /// ...not even through a thing he does own: a rule is written about the thing asked about.
  run ruleAboutAnotherThingTest = init.then(askAs("server", "sam", "", Change, ASession("s2"), grantOrders).fail())
  /// A rule for one session cannot be given for longer than the longest grant.
  run grantTooLongTest = init
    .then(askAs("server", "mira", "", Change, ATool("orders"), Allow(rule(From(ASession("s2")), Call, ATool("orders"), Forever))).fail())

  /// A grant is a rule for one session. That session gets the tool; not the one next to it, even
  /// for the same person; not a session of another node; not a node that claims the session.
  run grantTest = init
    .then(askAs("server", "mira", "", Change, ATool("orders"), grantOrders))
    .then(call("s2", "orders", "sam", "sam"))
    .expect(hist.done.exists(d => d.ask.session == "s2" and d.ask.on == ATool("orders")))
    .expect(not(allowed(fakeCall(-1, "server", "bluefin", "s5", "sam", "orders"))))
    .expect(not(allowed(fakeCall(-1, "laptop", "bluefin", "s1", "owen", "orders"))))
    .expect(not(allowed(fakeCall(-1, "laptop", "bluefin", "s2", "sam", "orders"))))
    .expect(safe)
  /// At its end it is gone...
  run grantEndsTest = init
    .then(askAs("server", "mira", "", Change, ATool("orders"), grantOrders))
    .then(tick).then(tick)
    .then(call("s2", "orders", "sam", "sam").fail())
  /// ...and it can be taken back before.
  run grantRevokedTest = init
    .then(askAs("server", "mira", "", Change, ATool("orders"), grantOrders))
    .then(askAs("server", "mira", "", Change, ATool("orders"), Revoke(rule(From(ASession("s2")), Call, ATool("orders"), 2))))
    .then(call("s2", "orders", "sam", "sam").fail())
  /// What is risky needs the approval of somebody who may approve for the session.
  run approvalNeedsARightTest = init
    .then(askAs("server", "mira", "", Change, ATool("orders"), grantOrders))
    .then(call("s2", "orders", "sam", "owen").fail())
  /// A routine's session has no owner: nobody's rights stand behind it and nobody speaks in it. It
  /// has what the project's sessions have, and what its node's operator gave it by a rule
  /// without an end. What is risky still waits for a person who may approve for it.
  run routineTest = init
    .then(call("s7", "monitoring", "", ""))
    .expect(hist.done.exists(d => d.ask.session == "s7" and d.ask.person == "" and d.ask.speaker == ""))
    .then(askAs("server", "mira", "", Change, ATool("orders"), Allow(rule(From(ASession("s7")), Call, ATool("orders"), Forever))))
    .then(askAs("server", "mira", "", Change, ASession("s7"), Allow(rule(Local("mira"), Approve, ASession("s7"), Forever))))
    .then(call("s7", "orders", "", "mira"))
    .expect(hist.done.exists(d => d.ask.session == "s7" and d.ask.on == ATool("orders") and d.ask.approver == "mira"))
    .expect(safe)
  /// It is not its node's operator: without a rule for it, it gets nothing.
  run routineIsNobodyTest = init
    .then(askAs("server", "mira", "", Change, ATool("monitoring"), Revoke(shopMonitoring)))
    .then(call("s7", "monitoring", "", "").fail())
  /// Only a routine's session acts with nobody speaking.
  run noSpeakerOnlyInARoutineTest = init.then(call("s2", "monitoring", "", "").fail())
  /// A rule without an end is for a routine of the node that writes it: no node takes another's word
  /// that a session is nobody's.
  run endlessRuleOnlyForOwnRoutineTest = init
    .then(askAs("laptop", "owen", "", Change, ATool("notes"), Allow(rule(From(ASession("s7")), Call, ATool("notes"), Forever))).fail())

  /// A grant for a session of another node: the holder decides, the session's node carries the ask.
  run grantForAnotherNodeTest = init
    .then(admit("server", "mira", "bluefin", "vm"))
    .then(join("vm", "owen", admission("keyBluefin", "vm"), bluefin1))
    .then(signIn("vm", "owen", "bluefin"))
    .then(askAs("vm", "owen", "", Change, AProject("clientsite"), AddTool("orders")))
    .then(askAs("server", "mira", "", Change, ATool("orders"), Allow(rule(From(ASession("s4")), Call, ATool("orders"), 2))))
    .then(call("s4", "orders", "owen", "owen"))
    .then(deliverSent(2))
    .expect(hist.done.exists(d => d.ask.session == "s4" and d.ask.on == ATool("orders") and d.via == Link))
    .expect(safe)

  // ================================================================ someone else's session (block 7)

  run operatorJoined = init
    .then(askAs("server", "sam", "", Change, ASession("s2"), Allow(rule(Local("mira"), Write, ASession("s2"), Forever))))
    .then(askAs("server", "sam", "", Change, ASession("s2"), Allow(rule(Local("mira"), Approve, ASession("s2"), Forever))))
  /// Sharing a session is a rule on it. An operator the owner lets write may write into it: the
  /// session still acts as its owner...
  run operatorJoinsTest = operatorJoined
    .then(call("s2", "monitoring", "mira", "mira"))
    .expect(hist.done.filter(d => d.ask.act == Call).forall(d => d.ask.person == "sam" and d.ask.speaker == "mira"))
    .expect(safe)
  /// ...so it does not get what only she may do.
  run operatorJoinsNoRightsTest = operatorJoined.then(call("s2", "orders", "mira", "mira").fail())
  /// A person the node knows only from its own chat is nobody from afar, and so is its operator:
  /// a member node that names her gets neither her place in the session nor her word over it.
  run localIsLocalTest = operatorJoined
    .then(admit("server", "mira", "bluefin", "stray"))
    .then(join("stray", "eve", admission("keyBluefin", "stray"), bluefin1))
    .then(signIn("stray", "sam", "bluefin"))
    .then(rogueSend(mkAsk(2, "stray", "bluefin", "mira", "", Write, ASession("s2"), NoEdit, "mira", "")))
    .then(deliverSent(2))
    .expect(hist.done.forall(d => d.ask.act != Write))
    .then(rogueSend(mkAsk(3, "stray", "bluefin", "mira", "", Change, ASession("s2"),
                          Allow(rule(Member(("bluefin", "sam")), Approve, ASession("s2"), Forever)), "mira", "")))
    .then(deliverSent(3))
    .expect(not(cfg.rules.exists(r => r.may == Approve and r.who == Member(("bluefin", "sam")))))
    .expect(safe)

  /// The operator of a node may let herself into somebody's session there, and only by writing a
  /// rule on it: the rule is on the node's record under her name, for the session's owner to read.
  run operatorWritesTheRuleTest = init
    .expect(not(maySession("s2", "mira", Write)))
    .then(askAs("server", "mira", "", Change, ASession("s2"), Allow(rule(Local("mira"), Write, ASession("s2"), Forever))))
    .expect(cfg.rules.exists(r => r.on == ASession("s2") and r.may == Write and r.by == "mira"))
    .then(call("s2", "monitoring", "mira", "mira"))
    .expect(hist.done.exists(d => d.ask.session == "s2" and d.ask.act == Call and d.ask.person == "sam" and d.ask.speaker == "mira"))
    .expect(safe)
  /// Without the rule she writes nothing into it.
  run operatorNeedsTheRuleTest = init.then(call("s2", "monitoring", "mira", "mira").fail())

  pure def shareS1(act: Action): Edit = Allow(rule(Member(("bluefin", "mira")), act, ASession("s1"), Forever))

  /// Owen let Mira watch his session: she watches it from her node. Nobody else does.
  run watchFromAfarTest = init
    .then(askAs("server", "mira", "bluefin", Watch, ASession("s1"), NoEdit))
    .then(deliverSent(0))
    .expect(hist.done.exists(d => d.via == Link and d.ask.act == Watch and d.ask.person == "mira"))
    .then(signIn("server", "sam", "bluefin"))
    .then(askAs("server", "sam", "bluefin", Watch, ASession("s1"), NoEdit))
    .then(deliverSent(1))
    .expect(hist.done.size() == 1)
    .expect(safe)
  /// Watching lets nobody write.
  run watchIsNotWriteTest = init
    .then(askAs("laptop", "owen", "", Change, ASession("s1"), shareS1(Watch)))
    .then(call("s1", "monitoring", "mira", "mira").fail())
  /// A colleague on another node, whom the owner lets write, writes into the session from there;
  /// what the session then asks still names its owner.
  run sharedSessionTest = init
    .then(askAs("laptop", "owen", "", Change, ASession("s1"), shareS1(Write)))
    .then(askAs("server", "mira", "bluefin", Write, ASession("s1"), NoEdit))
    .then(deliverSent(1))
    .expect(hist.done.exists(d => d.via == Link and d.ask.act == Write and d.ask.person == "mira"))
    .then(call("s1", "monitoring", "mira", "mira"))
    .expect(hub.sent.filter(a => a.act == Call).forall(a => a.person == "owen" and a.speaker == "mira"))
    .expect(safe)
  /// The share is for her where she is signed in: a node that holds somebody else's sign-in
  /// cannot use her name.
  run shareNeedsHerSignInTest = init
    .then(askAs("laptop", "owen", "", Change, ASession("s1"), shareS1(Write)))
    .then(admit("server", "mira", "bluefin", "stray"))
    .then(join("stray", "eve", admission("keyBluefin", "stray"), bluefin1))
    .then(signIn("stray", "sam", "bluefin"))
    .then(rogueSend(mkAsk(1, "stray", "bluefin", "mira", "", Write, ASession("s1"), NoEdit, "mira", "")))
    .then(deliverSent(1))
    .expect(hist.done.forall(d => d.ask.act != Write))
    .expect(safe)
  /// The share is for her, not for whoever else is signed in on her node.
  run shareIsPersonalTest = init
    .then(askAs("laptop", "owen", "", Change, ASession("s1"), shareS1(Write)))
    .then(signIn("server", "sam", "bluefin"))
    .then(askAs("server", "sam", "bluefin", Write, ASession("s1"), NoEdit))
    .then(deliverSent(1))
    .expect(hist.done.forall(d => d.ask.act != Write))
    .expect(safe)
  /// The owner takes it back.
  run unshareTest = init
    .then(askAs("laptop", "owen", "", Change, ASession("s1"), shareS1(Write)))
    .then(askAs("laptop", "owen", "", Change, ASession("s1"), Revoke(rule(Member(("bluefin", "mira")), Write, ASession("s1"), Forever))))
    .then(call("s1", "monitoring", "mira", "mira").fail())
  /// Somebody with no word over a session cannot share it.
  run strangerCannotShareTest = init
    .then(askAs("laptop", "owen", "bluefin", Change, ASession("s2"), Allow(rule(Member(("bluefin", "owen")), Write, ASession("s2"), Forever))))
    .then(deliverSent(0))
    .expect(cfg.rules == rules0 and hist.done.size() == 0)
    .expect(safe)
  /// Where a node lets the organisation's operators change its context, an operator can let
  /// herself into a session there; the rule she writes is on the node's record, under her name.
  run operatorEntersTest = init
    .then(askAs("server", "mira", "bluefin", Change, ASession("s1"), shareS1(Write)))
    .then(deliverSent(0))
    .expect(not(maySession("s1", "mira", Write)))
    .then(askAs("laptop", "owen", "", Change, AContext(("laptop", "bluefin")), Allow(rule(bluefinOps, Change, AContext(("laptop", "bluefin")), Forever))))
    .then(askAs("server", "mira", "bluefin", Change, ASession("s1"), shareS1(Write)))
    .then(deliverSent(2))
    .expect(maySession("s1", "mira", Write) and hist.done.exists(d => d.via == Link and d.ask.person == "mira" and d.wrote != Set()))
    // from afar too, a rule is written about the thing asked about: not about the laptop's tool
    .then(askAs("server", "mira", "bluefin", Change, ASession("s1"), Allow(rule(bluefinAll, Call, ATool("notes"), Forever))))
    .then(deliverSent(3))
    // and the laptop's tool is not part of the organisation's context there
    .then(askAs("server", "mira", "bluefin", Change, ATool("notes"), Allow(rule(bluefinAll, Call, ATool("notes"), Forever))))
    .then(deliverSent(4))
    .expect(not(cfg.rules.exists(r => r.on == ATool("notes"))))
    .expect(safe)

  // ================================================================ "add this tool" (block 6)

  pure val openNotes: Edit = Allow(rule(bluefinAll, Call, ATool("notes"), Forever))

  /// Asked in the chat by anybody, applied by somebody who could make the change: the bot plugs
  /// the tool in. The change is on record and can be undone; the node's command line keeps working.
  run writeAndUndoTest = init
    .then(askAs("laptop", "owen", "", Change, ATool("notes"), openNotes))
    .then(chat("server", "sam", "mira", AProject("shop"), AddTool("notes")))
    .expect(plugged("shop").contains("notes") and cfg.version.get("server") == 1)
    .then(chat("server", "sam", "mira", AProject("shop"), UndoLast))
    .expect(plugged("shop") == Set("monitoring", "orders") and cfg.version.get("server") == 2)
    .then(askAs("laptop", "owen", "", Change, AProject("caldora"), RemoveTool("notes")))
    .expect(plugged("caldora") == Set("monitoring"))
    .expect(safe)
  /// A tool that no rule opens to the project's organisation cannot be plugged in.
  run addNeedsAnOpenToolTest = init.then(chat("server", "sam", "mira", AProject("shop"), AddTool("notes")).fail())
  /// A rule for the sessions of the holder's own project opens the tool to no other node...
  run addNeedsARuleForItsNodeTest = init
    .then(askAs("laptop", "owen", "", Change, ATool("notes"), Allow(rule(From(AProject("caldora")), Call, ATool("notes"), Forever))))
    .then(askAs("server", "mira", "", Change, AProject("shop"), AddTool("notes")).fail())
  /// ...and a rule on the whole node opens every tool on it.
  run nodeWideRuleOpensItsToolsTest = init
    .then(askAs("laptop", "owen", "", Change, ANode("laptop"), Allow(rule(NodesOf("bluefin"), Call, ANode("laptop"), Forever))))
    .then(askAs("server", "mira", "", Change, AProject("shop"), AddTool("notes")))
    .expect(plugged("shop").contains("notes"))
    .expect(safe)
  /// Somebody who could not make the change cannot apply it.
  run addNeedsAnApplierTest = init
    .then(askAs("laptop", "owen", "", Change, ATool("notes"), openNotes))
    .then(chat("server", "sam", "sam", AProject("shop"), AddTool("notes")).fail())

  // ================================================================ the operator's picture (blocks 1, 4)

  /// She asks another node for its picture and is shown her organisation's projects only. She
  /// changes that node only once its owner wrote the rule that lets the organisation's operators,
  /// and never a project of another organisation.
  run remoteOperatorTest = init
    .then(askAs("server", "mira", "bluefin", See, ANode("laptop"), NoEdit))
    .then(deliverSent(0))
    .expect(hist.done.size() == 0)
    .then(askAs("server", "mira", "bluefin", See, AContext(("laptop", "bluefin")), NoEdit))
    .then(deliverSent(1))
    .expect(hist.done.exists(d => d.ask.to == "laptop" and d.ask.person == "mira" and d.shown == Set("caldora")))
    .then(askAs("server", "mira", "bluefin", Change, AProject("caldora"), RemoveTool("notes")))
    .then(deliverSent(2))
    .expect(plugged("caldora").contains("notes"))
    .then(askAs("laptop", "owen", "", Change, AContext(("laptop", "bluefin")), Allow(rule(bluefinOps, Change, AContext(("laptop", "bluefin")), Forever))))
    .then(askAs("server", "mira", "bluefin", Change, AProject("caldora"), RemoveTool("notes")))
    .then(deliverSent(4))
    .expect(not(plugged("caldora").contains("notes")))
    .then(askAs("server", "mira", "bluefin", Change, AProject("harborsite"), AddTool("notes")))
    .then(deliverSent(5))
    .expect(plugged("harborsite") == Set())
    .expect(safe)
  /// Even a rule on the whole node gives an organisation's people nothing of another organisation there.
  run wholeNodeRuleTest = init
    .then(askAs("laptop", "owen", "", Change, ANode("laptop"), Allow(rule(bluefinOps, See, ANode("laptop"), Forever))))
    .then(askAs("laptop", "owen", "", Change, ANode("laptop"), Allow(rule(bluefinOps, Change, ANode("laptop"), Forever))))
    .then(askAs("server", "mira", "bluefin", See, ANode("laptop"), NoEdit))
    .then(deliverSent(2))
    .expect(hist.done.exists(d => d.via == Link and d.ask.act == See and d.shown == Set("caldora")))
    .then(askAs("server", "mira", "bluefin", Change, AProject("caldora"), RemoveTool("notes")))
    .then(deliverSent(3))
    .expect(not(plugged("caldora").contains("notes")))
    .then(askAs("server", "mira", "bluefin", Change, AProject("harborsite"), AddTool("notes")))
    .then(deliverSent(4))
    .expect(plugged("harborsite") == Set())
    .expect(safe)
  /// Somebody who is no operator gets no picture.
  run pictureNeedsARuleTest = init
    .then(askAs("laptop", "owen", "bluefin", See, AContext(("server", "bluefin")), NoEdit))
    .then(deliverSent(0))
    .expect(hist.done.size() == 0)
    .expect(safe)

  // ================================================================ one sandbox, two owners (block 3)

  /// ACCEPTED RISK. Two sessions of one project share a sandbox. One of them can use the other's
  /// channel, and the bot cannot tell: what is not risky is done with the other owner's rights.
  run sandboxNeighbourTest = init
    .then(askAs("server", "mira", "", Change, ATool("monitoring"), Revoke(shopMonitoring)))
    .then(borrow("s2", "s5", "monitoring", "sam"))
    .expect(hist.done.exists(d => d.ask.session == "s5" and d.ask.speaker == "sam" and d.ask.person == "mira"))
    .expect(not(onlySpeakersCause))
  /// What is risky still waits for a person in the other session's thread.
  run neighbourCannotApproveTest = init.then(borrow("s2", "s5", "orders", "sam").fail())
}
