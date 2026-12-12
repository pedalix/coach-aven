// -*- mode: Bluespec; -*-
/**
 * CoachAven's target design (docs/architecture.md) as one small state machine.
 *
 * THE KERNEL: three nouns and one verb.
 *
 *   who    a person, as the node knows them or as their organisation's sign-in confirms them;
 *          or sessions, named by where they run
 *   what   a thing on a node: a tool, a session, a project, an organisation's context, the node itself
 *   rule   who may do what to a thing, until when; kept by the node that has the thing
 *   ask    every action is an ask to the node that has the thing: that node checks its rules and answers
 *
 * A thing's owner needs no rule and writes its rules. A rule on a container covers what is in it.
 * A node's operators write the rules of everything on their node, a session included: to do
 * anything in somebody's session they first write a rule that the session's owner can read.
 * The hub carries asks between nodes. It can change none of the three nouns, and nobody asks it
 * who belongs to an organisation: an organisation is a key, and what was signed with it says so.
 *
 * Everything else is one of these:
 *
 *   a grant                      a rule with an end (the model's are for one session)
 *   sharing a session            a rule on the session, written by its owner
 *   offering a tool              a rule that names an organisation's people, or its nodes
 *   a managed node               a rule that lets the organisation's operators change its context there
 *   what a project's agent has   a rule for the project's own sessions (how it works today)
 *   agent messaging              a rule: who may open a session with a project's agent
 *
 * WHAT THIS FILE IS FOR. `allowed` is THE check. Every other guard is a requirement of one of the
 * blocks. The invariants are the sentences of docs/vision.md that must survive the adversaries
 * modelled here: a hub that replays, forges and withholds; an organisation of the same name with
 * an attacker's key, and a provider she runs; a member node that asserts what it likes; a person
 * who signs in on the wrong machine; the clock. Remove a guard and a story in stories.qnt fails (README.md has the table).
 *
 * WHAT IT IS NOT: a proof about the code. It checks the design, on a small cast, to a bounded
 * depth. Sessions exist from the start; one of them, a routine's, has no owner. Opening one is
 * not modelled.
 */
module aven {
  // ================================================================ the cast (all names are fictional)

  type Node = str
  type Person = str
  type Org = str
  type Key = str
  type Provider = str
  type Group = str
  type Tool = str
  type Project = str
  type Session = str

  pure val Nodes: Set[Node] = Set("laptop", "server", "vm", "stray")
  pure val People: Set[Person] = Set("owen", "mira", "sam", "eve")
  /// Names of organisations. A name is not an organisation: its key is. Anybody may make a key and
  /// call it `bluefin`.
  pure val Orgs: Set[Org] = Set("bluefin", "harbor")
  pure val Keys: Set[Key] = Set("keyBluefin", "keyHarbor", "keyNew", "keyEve")
  pure val Providers: Set[Provider] = Set("idpBluefin", "idpHarbor", "idpEve")
  pure val Groups: Set[Group] = Set("staff", "support", "operators")
  pure val Tools: Set[Tool] = Set("monitoring", "orders", "notes")
  pure val Projects: Set[Project] = Set("caldora", "shop", "harborsite", "clientsite")
  pure val Sessions: Set[Session] = Set("s1", "s2", "s3", "s4", "s5", "s6", "s7")

  /// How long a sign-in is good for. The only clock the removal of a person has to wait for.
  pure val L = 3
  /// The longest a rule for one session (a grant) may last.
  pure val MaxGrant = 2
  pure val MaxTime = 7
  pure val Forever = 1000

  /// The key people mean when they say a name.
  pure val realKey: Org -> Key = Map("bluefin" -> "keyBluefin", "harbor" -> "keyHarbor")

  /// The accounts each provider has. idpEve is run by an attacker: it confirms anybody.
  pure val accounts0: Provider -> Set[Person] = Map(
    "idpBluefin" -> Set("owen", "mira", "sam"),
    "idpHarbor" -> Set("owen", "eve"),
    "idpEve" -> People
  )

  /// No provider (""), no accounts.
  pure def accountsOf(pr: Provider): Set[Person] = if (Providers.contains(pr)) accounts0.get(pr) else Set()

  /// The groups a provider puts a person in. The attacker's provider says what suits her.
  pure def groupsAt(pr: Provider, p: Person): Set[Group] =
    if (pr == "idpEve") Groups
    else if (pr == "idpBluefin")
      (if (p == "mira") Set("staff", "operators") else if (p == "sam") Set("staff", "support") else Set("staff"))
    else
      (if (p == "owen") Set("staff", "operators") else Set("staff"))

  /// A tool lives on the node that holds its credential. No action below can move it.
  pure val holder: Tool -> Node = Map("monitoring" -> "server", "orders" -> "server", "notes" -> "laptop")
  /// Tools whose call a person has to approve first.
  pure val Risky: Set[Tool] = Set("orders")

  pure val projectNode: Project -> Node =
    Map("caldora" -> "laptop", "shop" -> "server", "harborsite" -> "laptop", "clientsite" -> "vm")
  /// A project belongs to one organisation's context on its node.
  pure val projectOrg: Project -> Org =
    Map("caldora" -> "bluefin", "shop" -> "bluefin", "harborsite" -> "harbor", "clientsite" -> "bluefin")
  pure val sessionProject: Session -> Project =
    Map("s1" -> "caldora", "s2" -> "shop", "s3" -> "harborsite", "s4" -> "clientsite", "s5" -> "shop", "s6" -> "caldora",
        "s7" -> "shop")
  /// A session's owner is the person who opened it. It never changes. Nobody opened s7: it is the
  /// session of a routine, started by the node's own schedule.
  pure val owner: Session -> Person =
    Map("s1" -> "owen", "s2" -> "sam", "s3" -> "owen", "s4" -> "owen", "s5" -> "mira", "s6" -> "sam", "s7" -> "")
  /// A node's own operators: whoever runs the machine.
  pure val localOps: Node -> Set[Person] =
    Map("laptop" -> Set("owen"), "server" -> Set("mira"), "vm" -> Set("owen"), "stray" -> Set("eve"))
  /// A node whose software does what its owner likes: it skips every check of its own and asserts anything.
  pure val Rogue: Set[Node] = Set("stray")

  pure def projectOf(s: Session): Project = if (Sessions.contains(s)) sessionProject.get(s) else ""
  pure def hostOf(s: Session): Node = if (Sessions.contains(s)) projectNode.get(sessionProject.get(s)) else ""
  pure def orgOf(s: Session): Org = if (Sessions.contains(s)) projectOrg.get(sessionProject.get(s)) else ""
  pure def ownerOf(s: Session): Person = if (Sessions.contains(s)) owner.get(s) else ""

  // ================================================================ the kernel

  /// WHAT a rule is about. A thing lives on exactly one node.
  type Thing =
    | ATool(Tool)
    | ASession(Session)
    | AProject(Project)
    | AContext((Node, Org))    // an organisation's context on a node: its projects there and their sessions
    | ANode(Node)

  /// WHO a rule names: people, or sessions.
  type Who =
    | Local(Person)            // a person the node knows from its own machine or its own chat
    | Member((Org, Person))    // a person, confirmed by the organisation's provider, if it has one
    | InGroup((Org, Group))    // anybody the organisation's provider puts in the group
    | From(Thing)              // the sessions that run in that thing: one session, a project's, a node's
    | NodesOf(Org)             // whatever another node of the organisation asks, for whomever it says

  /// The verbs: call a tool; see a thing (its picture); change a thing (its tools, its rules);
  /// open a session in a project (ask its agent); watch a session; write into one; approve for one.
  type Action = Call | See | Change | Open | Watch | Write | Approve
  pure val Actions: Set[Action] = Set(Call, See, Change, Open, Watch, Write, Approve)

  /// A RULE: who may do what to a thing, from when until when, and who said so.
  type Rule = { who: Who, may: Action, on: Thing, since: int, until: int, by: Person }

  /// What a Change asks for: a tool plugged into a project or taken out, the last such step undone,
  /// a rule written or taken back.
  type Edit = NoEdit | AddTool(Tool) | RemoveTool(Tool) | UndoLast | Allow(Rule) | Revoke(Rule)

  /// An ASK: somebody wants to do something to a thing. `from == to` when it starts on the node
  /// that has the thing; otherwise it travels through the hub, in the name of one organisation.
  type Ask = {
    id: int, from: Node, to: Node, org: Org,
    person: Person,            // for whom: a session's owner, or the person asking
    session: Session,          // the session that asks ("" when a person asks)
    act: Action, on: Thing, edit: Edit,
    speaker: Person,           // for the record: who spoke in the session, or asked in the chat
    approver: Person           // for the record: who approved a risky call
  }

  pure def nodeOf(x: Thing): Node = match x {
    | ATool(t) => holder.get(t)
    | ASession(s) => hostOf(s)
    | AProject(p) => projectNode.get(p)
    | AContext(c) => c._1
    | ANode(n) => n
  }

  /// The organisation a thing belongs to ("" for a tool and for the node itself).
  pure def thingOrg(x: Thing): Org = match x {
    | ASession(s) => orgOf(s)
    | AProject(p) => projectOrg.get(p)
    | AContext(c) => c._2
    | _ => ""
  }

  pure def toolOf(x: Thing): Tool = match x {
    | ATool(t) => t
    | _ => ""
  }
  pure def theProject(x: Thing): Project = match x {
    | AProject(p) => p
    | _ => ""
  }
  pure def sessionOf(x: Thing): Session = match x {
    | ASession(s) => s
    | _ => ""
  }
  pure def inside(x: Thing, y: Thing): bool = match y {
    | ANode(n) => nodeOf(x) == n
    | AContext(c) => nodeOf(x) == c._1 and thingOrg(x) == c._2
    | AProject(p) => projectOf(sessionOf(x)) == p
    | _ => false
  }
  /// A rule on a container covers what is in it: a node holds its tools, contexts, projects and
  /// sessions; a context its projects and their sessions; a project its sessions.
  pure def within(x: Thing, y: Thing): bool = x == y or inside(x, y)

  /// Every thing has an owner, who needs no rule: a session's is whoever opened it; of everything
  /// else on a node, the node's own operators.
  pure def owns(p: Person, x: Thing): bool = match x {
    | ASession(s) => p != "" and ownerOf(s) == p
    | _ => localOps.get(nodeOf(x)).contains(p)
  }

  // ================================================================ the state

  /// What an organisation says it is now: ONE document, signed with its key. Every change is the
  /// next number. It may name a provider ("" for none) and it names the nodes that were removed.
  type Entry = { name: Org, key: Key, number: int, provider: Provider, removed: Set[Node] }
  /// The organisation's word that a node is in. It names the node, has no end, and is no secret.
  type Admission = { key: Key, node: Node }
  /// What was signed with the organisations' keys, and the node each key is kept on. A signature
  /// cannot be taken back: an old entry stays a signed one. Every node sees every admission at
  /// once; an entry counts on a node only from the moment the node hears it.
  type Signed = { keptOn: Key -> Node, entries: Set[Entry], admissions: Set[Admission] }

  /// What a provider signs when a person signs in on a node: who, in which groups, on which node's key, until when.
  type SignIn = { provider: Provider, person: Person, groups: Set[Group], node: Node, until: int }
  type Via = Here | Chat | Link
  /// What a node did, and what it wrote down about it.
  type Done = {
    n: int, ask: Ask, via: Via, at: int, shown: Set[Project], before: Set[Tool], seq: int, wrote: Set[Rule],
    pins: Org -> Entry, hostPins: Org -> Entry   // what the deciding and the asking node held then
  }

  type Idp = { enabled: Provider -> Set[Person], disabledAt: Provider -> (Person -> int) }
  type Hub = { sent: Set[Ask], forged: Set[Ask] }
  type Cfg = {
    pins: Node -> (Org -> Entry),      // a node's organisation contexts: name -> the newest entry it heard;
                                       // the entry's key is the pin and stays, the rest follows the newest
    rules: Set[Rule],                  // every node's rules (a rule is kept by the node of its thing)
    plugged: Project -> Set[Tool],     // the tools plugged into a project: what its sessions can reach at all
    version: Node -> int
  }
  type Live = { signIns: Set[SignIn], seen: Node -> Set[int], nextId: int }
  /// What really happened. Only the invariants read it.
  type Hist = {
    done: Set[Done], rulesEver: Set[Rule], everPlugged: Project -> Set[Tool],
    joined: (Node, Org) -> Key,        // the key a node pinned when it joined
    pinnedAt: (Node, Org) -> int,      // when a node made the pin it holds now
    left: Set[(Node, Org)],            // the organisations a node has left
    madeOn: Key -> Node,               // the node an organisation's key was made on
    signers: Set[(Key, Node, Person)]  // who signed with a key, and where
  }

  var now: int
  var idp: Idp
  var hub: Hub
  var signed: Signed
  var cfg: Cfg
  var live: Live
  var hist: Hist

  // ================================================================ who is who [block 2]

  def hasCtx(b: Node, o: Org): bool = Nodes.contains(b) and cfg.pins.get(b).keys().contains(o)
  def entryOf(b: Node, o: Org): Entry = cfg.pins.get(b).get(o)
  def pinOf(b: Node, o: Org): Key = entryOf(b, o).key
  def providerOf(b: Node, o: Org): Provider = entryOf(b, o).provider

  /// `n` is a member node of `b`'s organisation `o`: the key `b` pinned admitted it, and the newest
  /// entry `b` heard does not name it as removed. No provider, no hub and no clock take part.
  def accepts(b: Node, o: Org, n: Node): bool = hasCtx(b, o) and and {
    signed.admissions.contains({ key: pinOf(b, o), node: n }),
    not(entryOf(b, o).removed.contains(n)),
  }

  /// `n` keeps the key of the organisation it holds as `o`. The entry it holds is then the newest there is.
  def keeps(n: Node, o: Org): bool =
    hasCtx(n, o) and signed.keptOn.keys().contains(pinOf(n, o)) and signed.keptOn.get(pinOf(n, o)) == n

  /// The sign-ins node `b` accepts for node `n` in organisation `o`: signed by the provider that the
  /// entry `b` holds names, bound to `n`'s key, not expired. They prove people, never the node.
  def validSignIns(b: Node, o: Org, n: Node): Set[SignIn] =
    if (hasCtx(b, o)) live.signIns.filter(s => s.provider == providerOf(b, o) and s.node == n and now < s.until)
    else Set()

  /// `b` can prove that person `p` is signed in on node `n`, in organisation `o`.
  def proves(b: Node, o: Org, n: Node, p: Person): bool = validSignIns(b, o, n).exists(s => s.person == p)

  /// The groups `b` can prove for person `p` acting from node `n`. Empty when `p` is not signed in there.
  def provenGroups(b: Node, o: Org, n: Node, p: Person): Set[Group] =
    validSignIns(b, o, n).filter(s => s.person == p).map(s => s.groups).flatten()

  // ================================================================ THE CHECK [block 3]

  def inForce(r: Rule): bool = r.since <= now and now < r.until

  /// An organisation's word counts only for its own things, and only in an ask made in its name.
  pure def reaches(o: Org, a: Ask): bool =
    (thingOrg(a.on) == "" or thingOrg(a.on) == o) and (a.from == a.to or a.org == o)

  /// Does this `who` cover the asker? Judged by the node that decides, from what it can verify itself.
  def covers(w: Who, a: Ask): bool = match w {
    | Local(p) => a.from == a.to and p == a.person
    | Member(m) => m._2 == a.person and reaches(m._1, a) and proves(a.to, m._1, a.from, a.person)
    | InGroup(g) => reaches(g._1, a) and provenGroups(a.to, g._1, a.from, a.person).contains(g._2)
    | From(x) => a.session != "" and hostOf(a.session) == a.from and within(ASession(a.session), x)
        and reaches(orgOf(a.session), a)
    | NodesOf(o) => a.from != a.to and reaches(o, a)
  }

  /// THE CHECK. The node that has the thing decides. It answers only for what it has; an ask from
  /// elsewhere must come from a member node of the organisation it is made in; and then either the
  /// thing's owner asks, on the node itself, or a rule in force covers the asker.
  /// A node's operators own what holds a session, so they may change it (write its rules). To
  /// watch it, write into it or approve for it they need a rule, like anybody else.
  def allowed(a: Ask): bool = and {
    nodeOf(a.on) == a.to,
    a.from == a.to or accepts(a.to, a.org, a.from),
    or {
      a.from == a.to and owns(a.person, a.on),
      a.from == a.to and a.act == Change and localOps.get(a.to).contains(a.person),
      cfg.rules.exists(r => r.may == a.act and within(a.on, r.on) and inForce(r) and covers(r.who, a)),
    },
  }

  // ---------------------------------------------------------------- what a Change may ask for [blocks 3, 5, 6]

  pure def same(r1: Rule, r2: Rule): bool = r1.who == r2.who and r1.may == r2.may and r1.on == r2.on
  /// Could this who cover an ask from node `n`, made in organisation `o`? It names that
  /// organisation's people, groups or nodes, or a thing that `n` has (the sessions in it).
  pure def opensTo(w: Who, o: Org, n: Node): bool = match w {
    | Member(m) => m._1 == o
    | InGroup(g) => g._1 == o
    | NodesOf(x) => x == o
    | From(x) => nodeOf(x) == n
    | Local(p) => false
  }
  /// The organisation a context is of ("" for any other thing).
  pure def contextOrg(x: Thing): Org = match x {
    | AContext(c) => c._2
    | _ => ""
  }
  /// The organisation a who names: its people, groups or nodes, or the sessions of a context of it.
  pure def namesOrg(w: Who): Org = match w {
    | Member(m) => m._1
    | InGroup(g) => g._1
    | NodesOf(o) => o
    | From(x) => contextOrg(x)
    | _ => ""
  }
  /// The organisations a rule names: in its who, or as the context it is about.
  pure def orgsNamed(r: Rule): Set[Org] = Set(namesOrg(r.who), contextOrg(r.on)).exclude(Set(""))
  /// A rule for one session is a grant and has to end. The exception: a session nobody owns, on
  /// the deciding node itself. A routine's session holds rules without an end, having no owner to act as.
  pure def timeBoxed(w: Who, n: Node): bool = match w {
    | From(x) => sessionOf(x) != "" and not(ownerOf(sessionOf(x)) == "" and hostOf(sessionOf(x)) == n)
    | _ => false
  }
  pure def isToolEdit(e: Edit): bool = match e {
    | AddTool(t) => true
    | RemoveTool(t) => true
    | UndoLast => true
    | _ => false
  }

  def plugged(p: Project): Set[Tool] = if (Projects.contains(p)) cfg.plugged.get(p) else Set()

  /// A tool a project could plug in: one of its own node, or one that a `call` rule, on the tool
  /// or on what holds it, opens to the project's organisation or to a thing of the project's node,
  /// on a node that accepts this one.
  def available(p: Project, t: Tool): bool = Projects.contains(p) and or {
    holder.get(t) == projectNode.get(p),
    and {
      accepts(holder.get(t), projectOrg.get(p), projectNode.get(p)),
      cfg.rules.exists(r => within(ATool(t), r.on) and r.may == Call and inForce(r)
        and opensTo(r.who, projectOrg.get(p), projectNode.get(p))),
    },
  }

  def toolEdits(p: Project): Set[Done] =
    hist.done.filter(d => theProject(d.ask.on) == p and d.seq > 0 and isToolEdit(d.ask.edit))
  def lastToolEdit(p: Project): Set[Done] = toolEdits(p).filter(d => toolEdits(p).forall(e => e.seq <= d.seq))

  /// The edit makes sense for the thing asked about. A rule is written about that very thing, ends
  /// later than now, and names only an organisation the node holds; a grant ends within the longest grant.
  def fits(a: Ask): bool = match a.edit {
    | NoEdit => a.act != Change
    | AddTool(t) => and { a.act == Change, available(theProject(a.on), t), not(plugged(theProject(a.on)).contains(t)) }
    | RemoveTool(t) => and { a.act == Change, plugged(theProject(a.on)).contains(t) }
    | UndoLast => and { a.act == Change, lastToolEdit(theProject(a.on)).size() > 0 }
    | Allow(r) => and { a.act == Change, r.on == a.on, r.until > now,
        orgsNamed(r).forall(o => hasCtx(a.to, o)),
        timeBoxed(r.who, a.to) implies r.until - now <= MaxGrant }
    | Revoke(r) => and { a.act == Change, r.on == a.on, cfg.rules.exists(x => same(x, r)) }
  }

  // ================================================================ the beginning

  pure val plugged0: Project -> Set[Tool] = Map(
    "caldora" -> Set("notes", "monitoring"), "shop" -> Set("monitoring", "orders"),
    "harborsite" -> Set(), "clientsite" -> Set()
  )

  pure def rule(w: Who, may: Action, x: Thing, until: int): Rule =
    { who: w, may: may, on: x, since: 0, until: until, by: "" }
  pure def ruleBy(w: Who, may: Action, x: Thing, by: Person): Rule =
    { who: w, may: may, on: x, since: 0, until: Forever, by: by }

  /// What the nodes' owners said before the story starts.
  pure val rules0: Set[Rule] = Set(
    // the server opens its monitoring to everybody in Bluefin, and its orders tool to Bluefin's operators
    ruleBy(InGroup(("bluefin", "staff")), Call, ATool("monitoring"), "mira"),
    ruleBy(InGroup(("bluefin", "operators")), Call, ATool("orders"), "mira"),
    // how it works today: what is plugged into the shop project, its sessions may use, whoever owns them
    ruleBy(From(AProject("shop")), Call, ATool("monitoring"), "mira"),
    // how it works today: the shop project's agent answers the organisation's other nodes
    ruleBy(NodesOf("bluefin"), Open, AProject("shop"), "mira"),
    // Owen lets Mira watch his session
    ruleBy(Member(("bluefin", "mira")), Watch, ASession("s1"), "owen"),
    // holding an organisation lets its operators see its context on the node...
    ruleBy(InGroup(("bluefin", "operators")), See, AContext(("server", "bluefin")), "mira"),
    ruleBy(InGroup(("bluefin", "operators")), See, AContext(("laptop", "bluefin")), "owen"),
    ruleBy(InGroup(("harbor", "operators")), See, AContext(("laptop", "harbor")), "owen"),
    // ...and the server lets them change it too: a managed node
    ruleBy(InGroup(("bluefin", "operators")), Change, AContext(("server", "bluefin")), "mira")
  )

  pure val bluefin1: Entry = { name: "bluefin", key: "keyBluefin", number: 1, provider: "idpBluefin", removed: Set() }
  pure val harbor1: Entry = { name: "harbor", key: "keyHarbor", number: 1, provider: "idpHarbor", removed: Set() }

  /// The server keeps Bluefin's key and admitted the laptop; the laptop keeps Harbor's.
  action init = all {
    now' = 0,
    idp' = { enabled: accounts0, disabledAt: Providers.mapBy(pr => People.mapBy(p => -1)) },
    hub' = { sent: Set(), forged: Set() },
    signed' = {
      keptOn: Map("keyBluefin" -> "server", "keyHarbor" -> "laptop"),
      entries: Set(bluefin1, harbor1),
      admissions: Set({ key: "keyBluefin", node: "server" }, { key: "keyBluefin", node: "laptop" },
                      { key: "keyHarbor", node: "laptop" }),
    },
    cfg' = {
      pins: Map(
        "laptop" -> Map("bluefin" -> bluefin1, "harbor" -> harbor1),
        "server" -> Map("bluefin" -> bluefin1),
        "vm" -> Map(),
        "stray" -> Map()
      ),
      rules: rules0,
      plugged: plugged0,
      version: Nodes.mapBy(n => 0),
    },
    live' = {
      signIns: Set(
        { provider: "idpBluefin", person: "owen", groups: groupsAt("idpBluefin", "owen"), node: "laptop", until: L },
        { provider: "idpHarbor", person: "owen", groups: groupsAt("idpHarbor", "owen"), node: "laptop", until: L },
        { provider: "idpBluefin", person: "mira", groups: groupsAt("idpBluefin", "mira"), node: "server", until: L }
      ),
      seen: Nodes.mapBy(n => Set()), nextId: 0,
    },
    hist' = {
      done: Set(), rulesEver: rules0, everPlugged: plugged0,
      joined: tuples(Nodes, Orgs).mapBy(c => realKey.get(c._2)),
      pinnedAt: tuples(Nodes, Orgs).mapBy(c => 0), left: Set(),
      madeOn: Map("keyBluefin" -> "server", "keyHarbor" -> "laptop"),
      signers: Set(("keyBluefin", "server", "mira"), ("keyHarbor", "laptop", "owen")),
    },
  }

  // ================================================================ time and the provider

  action tick = all {
    now < MaxTime,
    now' = now + 1,
    idp' = idp, hub' = hub, signed' = signed, cfg' = cfg, live' = live, hist' = hist,
  }

  /// The organisation disables an account at its provider. Nobody else is told.
  action disable(pr: Provider, p: Person): bool = all {
    pr != "idpEve",
    idp.enabled.get(pr).contains(p),
    idp' = {
      enabled: idp.enabled.setBy(pr, s => s.exclude(Set(p))),
      disabledAt: idp.disabledAt.setBy(pr, m => m.set(p, now)),
    },
    now' = now, hub' = hub, signed' = signed, cfg' = cfg, live' = live, hist' = hist,
  }

  // ================================================================ the hub, as an adversary [block 4]

  /// The hub makes an ask up. It cannot sign for a node, so the ask is not among `sent`.
  action hubForge(a: Ask): bool = all {
    not(hub.sent.contains(a)),
    hub' = { ...hub, forged: hub.forged.union(Set(a)) },
    now' = now, idp' = idp, signed' = signed, cfg' = cfg, live' = live, hist' = hist,
  }

  // ================================================================ an organisation and its nodes [blocks 2, 4]

  /// While a node holds an organisation, the organisation's operators may see its context there: one
  /// rule, in the table from the join to the leave. (The specification reads it from the pin; the
  /// model does not tell a rule that is read from one that was written.)
  def seeRule(n: Node, p: Person, o: Org): Rule =
    { who: InGroup((o, "operators")), may: See, on: AContext((n, o)), since: now, until: Forever, by: p }

  /// The node holds organisation `e.name` from now on, as entry `e` says.
  action pin(n: Node, p: Person, e: Entry, signers: Set[(Key, Node, Person)], madeOn: Key -> Node): bool = all {
    cfg' = { ...cfg, pins: cfg.pins.setBy(n, m => m.put(e.name, e)), rules: cfg.rules.union(Set(seeRule(n, p, e.name))) },
    hist' = {
      ...hist,
      rulesEver: hist.rulesEver.union(Set(seeRule(n, p, e.name))),
      joined: hist.joined.set((n, e.name), e.key),
      pinnedAt: hist.pinnedAt.set((n, e.name), now),
      signers: hist.signers.union(signers), madeOn: madeOn,
    },
  }

  /// `aven org create`: the node makes a key. That is the organisation: it has one node, the one that
  /// made it, and no provider. Anybody can do this, under any name.
  action create(n: Node, p: Person, o: Org, k: Key): bool = {
    val e: Entry = { name: o, key: k, number: 1, provider: "", removed: Set() }
    all {
      localOps.get(n).contains(p),
      not(hasCtx(n, o)),
      not(hist.madeOn.keys().contains(k)),             // a new key is nobody else's
      signed' = {
        keptOn: signed.keptOn.put(k, n), entries: signed.entries.union(Set(e)),
        admissions: signed.admissions.union(Set({ key: k, node: n })),
      },
      pin(n, p, e, Set((k, n, p)), hist.madeOn.put(k, n)),
      now' = now, idp' = idp, hub' = hub, live' = live,
    }
  }

  /// The node takes a newer entry. The sign-ins made on it under another provider go.
  def withEntry(n: Node, e: Entry): { cfg: Cfg, live: Live } = {
    cfg: { ...cfg, pins: cfg.pins.setBy(n, m => m.put(e.name, e)) },
    live: if (providerOf(n, e.name) == e.provider) live
      else { ...live, signIns: live.signIns.filter(s => not(s.node == n and s.provider == providerOf(n, e.name))) },
  }

  /// The operator of the node that keeps the key signs: the next entry, where `e` is not the one held
  /// now, and an admission, where there is one. Nothing is signed anywhere else.
  action sign(n: Node, p: Person, o: Org, e: Entry, admitted: Set[Node]): bool = all {
    localOps.get(n).contains(p),
    keeps(n, o),
    signed' = {
      ...signed, entries: signed.entries.union(Set(e)),
      admissions: signed.admissions.union(admitted.map(m => { key: e.key, node: m })),
    },
    cfg' = withEntry(n, e).cfg,
    live' = withEntry(n, e).live,
    hist' = { ...hist, signers: hist.signers.union(Set((e.key, n, p))) },
    now' = now, idp' = idp, hub' = hub,
  }

  /// `aven org admit`: a node is in, from now until it is removed. Admitting a removed node again is
  /// the next entry, which no longer names it.
  action admit(n: Node, p: Person, o: Org, m: Node): bool = all {
    hasCtx(n, o),
    sign(n, p, o,
      if (entryOf(n, o).removed.contains(m))
        { ...entryOf(n, o), number: entryOf(n, o).number + 1, removed: entryOf(n, o).removed.exclude(Set(m)) }
      else entryOf(n, o),
      Set(m)),
  }

  /// `aven org remove`: the next entry names the node as removed. The node that keeps the key is the
  /// last to go: it leaves.
  action remove(n: Node, p: Person, o: Org, m: Node): bool = all {
    hasCtx(n, o),
    m != n,
    signed.admissions.contains({ key: pinOf(n, o), node: m }),
    not(entryOf(n, o).removed.contains(m)),
    sign(n, p, o, { ...entryOf(n, o), number: entryOf(n, o).number + 1, removed: entryOf(n, o).removed.union(Set(m)) }, Set()),
  }

  /// `aven org provider`: the next entry names another provider, or none. Nodes and rules stay.
  action setProvider(n: Node, p: Person, o: Org, pr: Provider): bool = all {
    hasCtx(n, o),
    providerOf(n, o) != pr,
    sign(n, p, o, { ...entryOf(n, o), number: entryOf(n, o).number + 1, provider: pr }, Set()),
  }

  /// A node hears an entry: at an introduction, in a refusal, or from anybody who wants it to
  /// believe one. It takes the entry if its own organisation signed it and it is newer.
  action hear(b: Node, e: Entry): bool = {
    val takes = and {
      hasCtx(b, e.name),
      signed.entries.contains(e),                      // the signature holds
      e.key == pinOf(b, e.name),
      e.number > entryOf(b, e.name).number,
    }
    all {
      cfg' = if (takes) withEntry(b, e).cfg else cfg,
      live' = if (takes) withEntry(b, e).live else live,
      now' = now, idp' = idp, hub' = hub, signed' = signed, hist' = hist,
    }
  }

  /// `aven org join`: a node's own operator takes it into an organisation with the admission another
  /// operator gave for it, and the entry that came with it. The first time pins the key. Nobody is
  /// asked: not the hub, and no provider. WHOSE admission it is, the node cannot tell: an
  /// organisation of the same name looks the same but for its id, which the two operators compare (R1).
  action join(n: Node, p: Person, a: Admission, e: Entry): bool = all {
    localOps.get(n).contains(p),
    not(hasCtx(n, e.name)),
    // a rogue node holds what it likes
    Rogue.contains(n) or and {
      signed.entries.contains(e),                      // both signatures hold, and are of one key
      signed.admissions.contains(a),
      a.key == e.key,
      a.node == n,                                     // the admission is for this node
    },
    pin(n, p, e, Set(), hist.madeOn),
    now' = now, idp' = idp, hub' = hub, signed' = signed, live' = live,
  }

  /// `aven org leave`: the node's own operator takes it out of an organisation. A rule about an
  /// organisation lasts one stay in it: the rules on this node that name the organisation count no
  /// more, the sign-ins made on it are dropped, and then the pin. Whatever the node joins under that
  /// name later starts with the one rule of holding it. The node that keeps the key leaves last, and
  /// the key goes with it: the organisation ends.
  action leave(n: Node, p: Person, o: Org): bool = all {
    localOps.get(n).contains(p),
    hasCtx(n, o),
    keeps(n, o) implies Nodes.forall(m => m == n or not(accepts(n, o, m))),
    signed' = if (keeps(n, o))
        { ...signed, keptOn: signed.keptOn.keys().exclude(Set(pinOf(n, o))).mapBy(k => signed.keptOn.get(k)) }
      else signed,
    cfg' = {
      ...cfg,
      pins: cfg.pins.setBy(n, m => m.keys().exclude(Set(o)).mapBy(k => m.get(k))),
      rules: cfg.rules.filter(r => not(nodeOf(r.on) == n and orgsNamed(r).contains(o))),
    },
    live' = { ...live, signIns: live.signIns.filter(s => not(s.node == n and s.provider == providerOf(n, o))) },
    hist' = {
      ...hist,
      left: hist.left.union(Set((n, o))),
      rulesEver: hist.rulesEver.map(x =>
        if (nodeOf(x.on) == n and orgsNamed(x).contains(o) and x.until > now + 1) { ...x, until: now + 1 } else x),
    },
    now' = now, idp' = idp, hub' = hub,
  }

  // ================================================================ a person signs in [block 2]

  /// A person signs in on a node that holds the organisation, at the provider its entry names:
  /// `aven login` at the machine, a colleague in the chat of a shared node, or somebody talked into
  /// signing in on a machine that is not theirs. The provider cannot tell these apart. It says who
  /// the person is, for rules that name people; it makes no node a member and keeps none one.
  action signIn(n: Node, p: Person, o: Org): bool = all {
    hasCtx(n, o),
    Providers.contains(providerOf(n, o)),
    idp.enabled.get(providerOf(n, o)).contains(p),
    live' = { ...live, signIns: live.signIns.union(Set({
      provider: providerOf(n, o), person: p, groups: groupsAt(providerOf(n, o), p), node: n, until: now + L })) },
    now' = now, idp' = idp, hub' = hub, signed' = signed, cfg' = cfg, hist' = hist,
  }

  // ================================================================ doing what was asked

  /// The node does it, and writes it down. It stamps a new rule itself: who asked for it, and when.
  action perform(a: Ask, via: Via): bool = {
    val p = theProject(a.on)
    val stamped: Set[Rule] = match a.edit {
      | Allow(r) => Set({ ...r, since: now, by: a.person })
      | _ => Set()
    }
    val newPlugged: Project -> Set[Tool] = match a.edit {
      | AddTool(t) => cfg.plugged.setBy(p, s => s.union(Set(t)))
      | RemoveTool(t) => cfg.plugged.setBy(p, s => s.exclude(Set(t)))
      | UndoLast => cfg.plugged.set(p, lastToolEdit(p).map(d => d.before).flatten())
      | _ => cfg.plugged
    }
    val newRules: Set[Rule] = match a.edit {
      | Allow(r) => cfg.rules.union(stamped)
      | Revoke(r) => cfg.rules.filter(x => not(same(x, r)))
      | _ => cfg.rules
    }
    val edits = a.edit != NoEdit
    all {
      cfg' = {
        ...cfg, rules: newRules, plugged: newPlugged,
        version: if (edits) cfg.version.setBy(a.to, v => v + 1) else cfg.version,
      },
      hist' = {
        ...hist,
        done: hist.done.union(Set({
          n: hist.done.size(), ask: a, via: via, at: now,
          // seeing a container shows the projects in it that the asker may see, one by one
          shown: if (a.act == See) Projects.filter(x => within(AProject(x), a.on) and allowed({ ...a, on: AProject(x) })) else Set(),
          before: plugged(p),
          seq: if (edits) cfg.version.get(a.to) + 1 else 0,
          wrote: stamped, pins: cfg.pins.get(a.to), hostPins: cfg.pins.get(a.from) })),
        // a rule taken back at this hour may still have been used earlier in it
        rulesEver: match a.edit {
          | Allow(r) => hist.rulesEver.union(stamped)
          | Revoke(r) => hist.rulesEver.map(x => if (same(x, r) and x.until > now + 1) { ...x, until: now + 1 } else x)
          | _ => hist.rulesEver
        },
        everPlugged: if (Projects.contains(p)) hist.everPlugged.setBy(p, s => s.union(newPlugged.get(p))) else hist.everPlugged,
      },
    }
  }

  pure def mkAsk(i: int, f: Node, o: Org, p: Person, s: Session, act: Action, x: Thing, e: Edit,
                 speaker: Person, approver: Person): Ask =
    { id: i, from: f, to: nodeOf(x), org: if (f == nodeOf(x)) "" else o, person: p, session: s,
      act: act, on: x, edit: e, speaker: speaker, approver: approver }

  // ================================================================ asking

  /// May this person do this to that session, from the session's own node or from a node they
  /// are signed in on?
  def maySession(s: Session, p: Person, act: Action): bool =
    Nodes.exists(f => allowed(mkAsk(-1, f, orgOf(s), p, "", act, ASession(s), NoEdit, p, p)))

  /// What the node that runs a session checks before the session's ask leaves: whoever spoke may
  /// write into the session (nobody speaks when a routine's own schedule fires); a tool is plugged
  /// into its project; a risky call has the approval of somebody who may approve for the session.
  /// [blocks 3, 7]
  def hostAllows(s: Session, x: Thing, speaker: Person, approver: Person): bool = and {
    (speaker == "" and ownerOf(s) == "") or maySession(s, speaker, Write),
    toolOf(x) == "" or plugged(projectOf(s)).contains(toolOf(x)),
    Risky.contains(toolOf(x)) implies maySession(s, approver, Approve),
  }

  /// A SESSION asks: to call a tool, or to open a session with another project's agent. The ask names the
  /// session and its owner, never whoever spoke. On its own node it is decided at once; to another
  /// node it goes through the hub, and a node that heard that it was removed sends none. [blocks 4, 5]
  action sessionAsks(s: Session, act: Action, x: Thing, speaker: Person, approver: Person): bool = {
    val a = mkAsk(live.nextId, hostOf(s), orgOf(s), ownerOf(s), s, act, x, NoEdit,
                  speaker, if (Risky.contains(toolOf(x))) approver else "")
    all {
      not(Rogue.contains(hostOf(s))),
      (act == Call and toolOf(x) != "") or (act == Open and theProject(x) != "" and theProject(x) != projectOf(s)),
      hostAllows(s, x, speaker, approver),
      if (a.from == a.to) all { allowed(a), perform(a, Here), hub' = hub }
      else all { accepts(a.from, a.org, a.from), hub' = { ...hub, sent: hub.sent.union(Set(a)) }, cfg' = cfg, hist' = hist },
      live' = { ...live, nextId: live.nextId + 1 },
      now' = now, idp' = idp, signed' = signed,
    }
  }
  /// A session calls a tool.
  action call(s: Session, t: Tool, speaker: Person, approver: Person): bool =
    sessionAsks(s, Call, ATool(t), speaker, approver)
  /// Agent messaging: a session asks another project's agent, which opens a session for it.
  action asksAgent(s: Session, p: Project, speaker: Person): bool =
    sessionAsks(s, Open, AProject(p), speaker, "")

  /// A PERSON asks: to see, to change (a project's tools, a rule), to open a session, to watch,
  /// write into or approve for one. On the machine itself; or, signed in on one node, of another
  /// node. [blocks 1, 4, 7]
  action askAs(f: Node, p: Person, o: Org, act: Action, x: Thing, e: Edit): bool = {
    val a = mkAsk(live.nextId, f, o, p, "", act, x, e, p, "")
    all {
      not(Rogue.contains(f)),
      act != Call,
      if (a.from == a.to) all { allowed(a), fits(a), perform(a, Here), hub' = hub }
      else all { accepts(f, o, f), proves(f, o, f, p), hub' = { ...hub, sent: hub.sent.union(Set(a)) }, cfg' = cfg, hist' = hist },
      live' = { ...live, nextId: live.nextId + 1 },
      now' = now, idp' = idp, signed' = signed,
    }
  }

  /// A change asked IN THE CHAT. Anybody may ask; the bot makes it once somebody who could make
  /// the change themselves applies it. The chat is one more place to ask: the same check. [block 6]
  action chat(b: Node, asker: Person, applier: Person, x: Thing, e: Edit): bool = {
    val a = mkAsk(live.nextId, b, "", applier, "", Change, x, e, asker, "")
    all {
      not(Rogue.contains(b)),
      nodeOf(x) == b,
      allowed(a), fits(a),
      perform(a, Chat),
      live' = { ...live, nextId: live.nextId + 1 },
      now' = now, idp' = idp, hub' = hub, signed' = signed,
    }
  }

  /// A rogue node sends whatever it likes, under its own key.
  action rogueSend(a: Ask): bool = all {
    Rogue.contains(a.from),
    a.id == live.nextId,
    hub' = { ...hub, sent: hub.sent.union(Set(a)) },
    live' = { ...live, nextId: live.nextId + 1 },
    now' = now, idp' = idp, signed' = signed, cfg' = cfg, hist' = hist,
  }

  /// The hub hands a node an ask: any ask it holds, real or made up, in any order, as often as it
  /// likes. The node acts on it once, and only if it can verify everything itself. [block 4]
  action deliver(a: Ask): bool = {
    val ok = and {
      hub.sent.contains(a),                          // the sender's signature holds
      not(live.seen.get(a.to).contains(a.id)),       // not acted on before
      not(Rogue.contains(a.to)),
      a.from != a.to,
      allowed(a), fits(a),
      // a risky call names who approved it; that it is true, the node cannot check (R5)
      Risky.contains(toolOf(a.on)) implies a.approver != "",
    }
    all {
      hub.sent.union(hub.forged).contains(a),
      if (ok) all { perform(a, Link), live' = { ...live, seen: live.seen.setBy(a.to, s => s.union(Set(a.id))) } }
      else all { cfg' = cfg, hist' = hist, live' = live },
      now' = now, idp' = idp, hub' = hub, signed' = signed,
    }
  }

  // ================================================================ everything that can happen

  pure val Things: Set[Thing] =
    Tools.map(t => ATool(t)).union(Sessions.map(s => ASession(s))).union(Projects.map(p => AProject(p)))
      .union(tuples(Nodes, Orgs).map(c => AContext(c))).union(Nodes.map(n => ANode(n)))

  action deliverAny = {
    nondet a = hub.sent.union(hub.forged).oneOf()
    deliver(a)
  }

  /// One step of the simulator: any actor, honest or not, does any one thing.
  action step = {
    nondet n = Nodes.oneOf()
    nondet n2 = Nodes.oneOf()
    nondet p = People.oneOf()
    nondet p2 = People.oneOf()
    nondet anyone = People.union(Set("")).oneOf()
    nondet o = Orgs.oneOf()
    nondet g = Groups.oneOf()
    nondet pr = Providers.oneOf()
    nondet k = Keys.oneOf()
    nondet e = signed.entries.oneOf()
    nondet adm = signed.admissions.oneOf()
    nondet up = Set(0, 1, 5).oneOf()
    nondet t = Tools.oneOf()
    nondet s = Sessions.oneOf()
    nondet pj = Projects.oneOf()
    nondet x = Things.oneOf()
    nondet flag = Set(true, false).oneOf()
    nondet may = Actions.oneOf()
    nondet d = Set(1, 2, Forever).oneOf()
    // a rule somebody might write: the usual ones for this cast, or anything at all
    nondet shape = Set(
      (From(ASession(s)), Call, ATool(t)), (From(AProject(pj)), Call, ATool(t)),
      (InGroup((o, g)), Call, ATool(t)), (NodesOf(o), Call, ATool(t)),
      (Member((o, p2)), Write, ASession(s)), (Member((o, p2)), Approve, ASession(s)), (Member((o, p2)), Watch, ASession(s)),
      (Local(p2), Write, ASession(s)), (Local(p2), Approve, ASession(s)),
      (InGroup((o, "operators")), Change, AContext((n2, o))), (InGroup((o, g)), may, x),
      (NodesOf(o), may, x), (From(x), may, ATool(t)), (From(AProject(pj)), Open, x), (InGroup((o, g)), Open, AProject(pj))
    ).oneOf()
    val r = { who: shape._1, may: shape._2, on: shape._3, since: 0, until: now + d, by: "" }
    nondet old = cfg.rules.union(Set(r)).oneOf()
    // something somebody might ask
    nondet q = Set(
      (Change, AProject(pj), AddTool(t)), (Change, AProject(pj), RemoveTool(t)), (Change, AProject(pj), UndoLast),
      (Change, r.on, Allow(r)), (Change, old.on, Revoke(old)),
      (See, x, NoEdit), (Watch, ASession(s), NoEdit), (Write, ASession(s), NoEdit), (Approve, ASession(s), NoEdit),
      (Open, AProject(pj), NoEdit), (Call, ATool(t), NoEdit)
    ).oneOf()
    nondet f = Set(n, nodeOf(q._2)).oneOf()
    nondet fid = 0.to(live.nextId).oneOf()
    // what an adversary might write: any ask at all, to any node
    val made = { id: fid, from: n, to: if (flag) nodeOf(q._2) else n2, org: o, person: anyone, session: if (flag) s else "",
                 act: q._1, on: q._2, edit: q._3, speaker: p, approver: p2 }
    any {
      tick,
      disable(pr, p),
      hubForge(made),
      rogueSend({ ...made, id: live.nextId, from: "stray" }),
      create(n, p, o, k),
      create("stray", "eve", o, "keyEve"),
      admit(n, p, o, n2),
      admit("stray", "eve", o, n2),
      remove(n, p, o, n2),
      setProvider(n, p, o, if (flag) pr else ""),
      setProvider("stray", "eve", o, "idpEve"),
      join(n, p, adm, e),
      join("stray", "eve", adm, e),
      // any signed entry, old or new, of any organisation, or one nobody signed
      hear(n, e),
      hear(n, { ...e, number: e.number + up, provider: pr, removed: if (flag) Set(n2) else Set() }),
      leave(n, p, o),
      signIn(n, p, o),
      signIn("stray", p, o),
      call(s, t, p, p2),
      call(s, t, "", p2),
      asksAgent(s, pj, p),
      askAs(f, p, o, q._1, q._2, q._3),
      chat(f, p, p2, q._2, q._3),
      all { hub.sent.union(hub.forged).size() > 0, deliverAny },
    }
  }

  // ================================================================ what must always hold

  /// Ground truth, asked of the provider rather than of a token: was the asker who the rule names,
  /// by the provider that the entry of the deciding node named at that hour?
  pure def truly(w: Who, d: Done): bool = match w {
    | Local(p) => d.ask.from == d.ask.to and p == d.ask.person
    | Member(m) => m._2 == d.ask.person and reaches(m._1, d.ask) and d.pins.keys().contains(m._1) and
        accountsOf(d.pins.get(m._1).provider).contains(d.ask.person)
    | InGroup(g) => reaches(g._1, d.ask) and d.pins.keys().contains(g._1) and
        accountsOf(d.pins.get(g._1).provider).contains(d.ask.person) and
        groupsAt(d.pins.get(g._1).provider, d.ask.person).contains(g._2)
    | From(x) => d.ask.session != "" and hostOf(d.ask.session) == d.ask.from and within(ASession(d.ask.session), x)
        and reaches(orgOf(d.ask.session), d.ask)
    | NodesOf(o) => d.ask.from != d.ask.to and reaches(o, d.ask)
  }

  /// 1. NOTHING WITHOUT THE OWNER'S WORD. Whatever a node did, it did to a thing it has; and the
  ///    thing's owner asked for it on the node itself (or one of the node's operators changed it
  ///    there), or a rule of that node allowed it at that hour and the asker was who the rule
  ///    names, by the provider that node's entry named.
  invariant nothingWithoutARule = hist.done.forall(d => and {
    nodeOf(d.ask.on) == d.ask.to,
    or {
      d.ask.from == d.ask.to and owns(d.ask.person, d.ask.on),
      d.ask.from == d.ask.to and d.ask.act == Change and localOps.get(d.ask.to).contains(d.ask.person),
      hist.rulesEver.exists(r =>
        r.may == d.ask.act and within(d.ask.on, r.on) and r.since <= d.at and d.at < r.until and truly(r.who, d)),
    },
  })

  /// 2. RULES COME FROM OWNERS. Every rule was written by the thing's owner, or by a Change the
  ///    node acted on (which invariant 1 covers); a grant ends within the longest grant.
  invariant rulesComeFromOwners = hist.rulesEver.forall(r => and {
    timeBoxed(r.who, nodeOf(r.on)) implies r.until - r.since <= MaxGrant,
    or {
      owns(r.by, r.on),
      hist.done.exists(d => d.ask.act == Change and d.at == r.since and d.ask.person == r.by and
        d.wrote.exists(x => same(x, r))),
    },
  })

  /// 3. ONLY THE KEY ADMITS. Everything signed with an organisation's key was signed on the node the
  ///    key was made on, by one of its operators. What a node that is not rogue holds of an
  ///    organisation was signed with the key it pinned when it joined, and it did nothing for another
  ///    node but one that this key had admitted and that its entry did not name as removed.
  invariant onlyTheKeyAdmits = and {
    hist.signers.forall(w => hist.madeOn.get(w._1) == w._2 and localOps.get(w._2).contains(w._3)),
    Nodes.forall(b => Orgs.forall(o => (not(Rogue.contains(b)) and hasCtx(b, o)) implies
      (signed.entries.contains(entryOf(b, o)) and pinOf(b, o) == hist.joined.get((b, o))))),
    hist.done.forall(d => d.via != Link or and {
      d.pins.keys().contains(d.ask.org),
      signed.admissions.contains({ key: d.pins.get(d.ask.org).key, node: d.ask.from }),
      not(d.pins.get(d.ask.org).removed.contains(d.ask.from)),
    }),
  }

  /// 4. ONCE, AND REALLY SENT. What a node did for another node was sent by the node it names, and
  ///    was done once.
  invariant onceAndReallySent = and {
    hist.done.forall(d => d.via != Link or hub.sent.contains(d.ask)),
    hist.done.forall(d1 => hist.done.forall(d2 => d1.ask.id == d2.ask.id implies d1 == d2)),
  }

  /// 5. A PERSON'S REMOVAL IS BOUNDED. No sign-in of a disabled account outlives the disabling by
  ///    more than L. (A node's removal waits for the entry to be heard, and for no clock.)
  invariant removalIsBounded = live.signIns.forall(s =>
    (s.provider != "idpEve" and idp.disabledAt.get(s.provider).get(s.person) >= 0 and now < s.until)
      implies now < idp.disabledAt.get(s.provider).get(s.person) + L)

  /// 6. ORGANISATIONS DO NOT MIX. An ask made in one organisation's name touched nothing of
  ///    another's and was shown nothing of another's; a session asks only in its project's organisation.
  invariant organisationsDoNotMix = and {
    hist.done.forall(d => d.via != Link or and {
      thingOrg(d.ask.on) == "" or thingOrg(d.ask.on) == d.ask.org,
      d.shown.forall(p => projectOrg.get(p) == d.ask.org),
    }),
    hist.done.forall(d => d.ask.session == "" or Rogue.contains(d.ask.from) or d.ask.from == d.ask.to or
      d.ask.org == orgOf(d.ask.session)),
  }

  /// 7. A SESSION ACTS AS ITS OWNER, whoever speaks in it.
  invariant sessionActsAsOwner = hist.done.forall(d =>
    d.ask.session == "" or Rogue.contains(d.ask.from) or d.ask.person == ownerOf(d.ask.session))

  /// Ground truth for what happens inside a session: had this person been let do that to it by then?
  pure def named(w: Who, d: Done, p: Person): bool = match w {
    | Local(x) => x == p
    | Member(m) => m._2 == p
    | InGroup(g) => d.hostPins.keys().contains(g._1) and accountsOf(d.hostPins.get(g._1).provider).contains(p) and
        groupsAt(d.hostPins.get(g._1).provider, p).contains(g._2)
    | NodesOf(o) => true
    | From(x) => false
  }
  def could(p: Person, d: Done, act: Action): bool = owns(p, ASession(d.ask.session)) or
    hist.rulesEver.exists(r => r.may == act and within(ASession(d.ask.session), r.on) and r.since <= d.at and named(r.who, d, p))

  def fromHere(d: Done): bool = d.ask.session != "" and not(Rogue.contains(d.ask.from))

  /// 8. ON A NODE THAT IS NOT ROGUE: a session calls only tools plugged into its project; what is
  ///    risky had the approval of somebody who may approve for the session; and only somebody who
  ///    may write into a session made it act (or nobody, in a routine's). The last rests on an assumption
  ///    this model states and does not enforce: a session does not attack the others in its
  ///    sandbox (`borrow`).
  invariant onlyWhatIsPlugged = hist.done.forall(d => not(fromHere(d)) or d.ask.act != Call or
    hist.everPlugged.get(projectOf(d.ask.session)).contains(toolOf(d.ask.on)))
  invariant riskyWasApproved = hist.done.forall(d => not(fromHere(d)) or not(Risky.contains(toolOf(d.ask.on))) or
    could(d.ask.approver, d, Approve))
  invariant onlySpeakersCause = hist.done.forall(d => not(fromHere(d)) or
    (d.ask.speaker == "" and ownerOf(d.ask.session) == "") or could(d.ask.speaker, d, Write))

  /// 9. EVERY CHANGE IS RECORDED: a node's version counts exactly the changes in its record.
  invariant changesAreRecorded =
    Nodes.forall(b => cfg.version.get(b) == hist.done.filter(d => d.ask.to == b and d.seq > 0).size())

  /// 10. A RULE KEEPS TO ITS PIN. A rule that names an organisation, in its who or as the context
  ///     it is about, is on a node that holds that organisation, and was written under the pin the
  ///     node has now: no such rule outlives a leave.
  invariant rulesKeepToTheirPin = cfg.rules.forall(r => orgsNamed(r).forall(o => and {
    hasCtx(nodeOf(r.on), o),
    r.since >= hist.pinnedAt.get((nodeOf(r.on), o)),
  }))

  val safe = and {
    nothingWithoutARule, rulesComeFromOwners, onlyTheKeyAdmits, onceAndReallySent, removalIsBounded,
    organisationsDoNotMix, sessionActsAsOwner, onlyWhatIsPlugged, riskyWasApproved, onlySpeakersCause,
    changesAreRecorded, rulesKeepToTheirPin,
  }

  // ================================================================ what must be reachable
  // An invariant over a record that never fills proves nothing. The simulator has to reach these.

  observation aCallCrossedNodes = hist.done.exists(d => d.ask.act == Call and d.via == Link)
  observation aGrantWasUsed = hist.done.exists(d => d.ask.act == Call and
    hist.rulesEver.exists(r => r.who == From(ASession(d.ask.session)) and r.on == d.ask.on and r.since <= d.at and d.at < r.until))
  observation anOperatorChangedAnotherNode = hist.done.exists(d => d.via == Link and d.seq > 0)
  observation aRuleWasWrittenFromAfar = hist.done.exists(d => d.via == Link and d.wrote != Set())
  observation theChatWrote = hist.done.exists(d => d.via == Chat and d.ask.speaker != d.ask.person)
  observation aSessionWasEnteredFromAfar = hist.done.exists(d => d.via == Link and (d.ask.act == Write or d.ask.act == Watch))
  observation anAgentAskedAnAgent = hist.done.exists(d => d.ask.session != "" and d.ask.act == Open and d.via == Link)
  observation aNodeWasCaptured =
    Nodes.exists(n => not(Rogue.contains(n)) and hasCtx(n, "bluefin") and pinOf(n, "bluefin") == "keyEve")
  observation aNodeJoined = Nodes.exists(n => not(Rogue.contains(n)) and Orgs.exists(o =>
    hasCtx(n, o) and pinOf(n, o) == realKey.get(o) and signed.keptOn.keys().contains(pinOf(n, o)) and
    not(keeps(n, o)) and hist.pinnedAt.get((n, o)) > 0))
  observation aRemovalWasHeardElsewhere = Nodes.exists(n => Orgs.exists(o =>
    hasCtx(n, o) and not(keeps(n, o)) and entryOf(n, o).removed.size() > 0))
  observation aNodeServedAnotherWithNobodySignedInThere = hist.done.exists(d => d.via == Link and
    live.signIns.forall(s => s.node != d.ask.from))
  observation aRogueNodeWasServed = hist.done.exists(d => Rogue.contains(d.ask.from))
  observation aNodeCameBack = hist.left.exists(j => hasCtx(j._1, j._2))
  observation aRoutineActed = hist.done.exists(d => d.ask.session != "" and ownerOf(d.ask.session) == "" and d.ask.speaker == "")
  observation anOperatorEnteredASession = hist.done.exists(d => d.ask.from == d.ask.to and sessionOf(d.ask.on) != "" and
    d.wrote != Set() and not(owns(d.ask.person, d.ask.on)))

  // ================================================================ outside the guarantee

  /// Not part of `step`. One session of a sandbox uses the channel of another: the sessions of a
  /// project share one container and one UNIX user, and nothing inside it stops this. The bot still
  /// checks what is plugged in, and a risky call still waits for a person in the victim's thread.
  action borrow(thief: Session, victim: Session, t: Tool, approver: Person): bool = {
    val a = mkAsk(live.nextId, hostOf(victim), orgOf(victim), ownerOf(victim), victim, Call, ATool(t), NoEdit,
                  ownerOf(thief), if (Risky.contains(t)) approver else "")
    all {
      thief != victim,
      projectOf(thief) == projectOf(victim),
      a.from == a.to,
      plugged(projectOf(victim)).contains(t),
      Risky.contains(t) implies maySession(victim, approver, Approve),
      allowed(a),
      perform(a, Here),
      live' = { ...live, nextId: live.nextId + 1 },
      now' = now, idp' = idp, hub' = hub, signed' = signed,
    }
  }

  /// Not part of `step`. Somebody copies an organisation's key file to another machine, or the file
  /// is lost (`n` is ""): one node keeps the key, and the design does not protect it from whoever
  /// can read that node's files (R6).
  action moveKey(k: Key, n: Node): bool = all {
    signed' = {
      ...signed,
      keptOn: if (Nodes.contains(n)) signed.keptOn.set(k, n)
        else signed.keptOn.keys().exclude(Set(k)).mapBy(x => signed.keptOn.get(x)),
    },
    now' = now, idp' = idp, hub' = hub, cfg' = cfg, live' = live, hist' = hist,
  }
}
