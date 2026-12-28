// Device evidence before a named project rule or expiring host grant is used.
// The source sees a browser session. The holder sees only its device's signed request.
// Run with quint test personalNodes.qnt alongside the general authorisation stories.
module personalNodes {
  type Binding = { orgKey: str, deviceKey: str, person: str, generation: int }
  type Grant = { viewer: Binding, holder: Binding, project: str, until: int }
  type Request = { signer: str, generation: int, project: str, op: str, otherIdentity: bool }
  type Context = { roster: Set[Binding], admitted: Set[str], blocked: Set[str], provider: str, now: int }

  pure val desk = { orgKey: "bluefin", deviceKey: "desk", person: "owen", generation: 2 }
  pure val mini = { ...desk, deviceKey: "mini", generation: 3 }
  pure val access = { viewer: mini, holder: desk, project: "shop", until: 10 }
  pure val current = {
    roster: Set(mini, desk), admitted: Set("desk", "mini", "server"),
    blocked: Set(), provider: "", now: 5
  }
  pure val request = { signer: "mini", generation: 3, project: "shop", op: "post", otherIdentity: false }

  pure def origin(surface: str, login: str, operator: bool, confirmed: str): bool =
    surface == "web" and operator and login != "" and login == confirmed

  // The host permission and the holder's local confirmation are independent of device identity.
  pure def permits(c: Context, g: Grant, r: Request, permission: bool, confirmed: bool): bool = and {
    c.provider == "", permission, confirmed, c.now < g.until, r.project == g.project,
    g.viewer.orgKey == g.holder.orgKey, g.viewer.person == g.holder.person,
    Set(g.viewer, g.holder).forall(b =>
      c.roster.contains(b) and c.admitted.contains(b.deviceKey) and not(c.blocked.contains(b.deviceKey))),
    r.signer == g.viewer.deviceKey, r.generation == g.viewer.generation, not(r.otherIdentity),
    Set("read", "post", "press", "file", "info", "activity").contains(r.op)
  }
  pure def readAt(c: Context): bool = permits(c, access, request, true, true)

  run personalPairTest = assert(and {
    origin("web", "local", true, "local"), origin("web", "user", true, "user"),
    readAt(current), not(permits(current, access, request, false, true)),
    not(permits(current, access, request, true, false)), not(readAt({ ...current, now: 10 }))
  })
  run sharedServerTest = assert(not(permits(current, access, { ...request, signer: "server" }, true, true)))
  run reassignedTest = assert(and {
    not(readAt({ ...current, roster: Set(desk, { ...mini, generation: 4 }) })),
    not(readAt({ ...current, roster: Set(mini, { ...desk, person: "sam" }) })),
    not(readAt({ ...current, roster: Set(desk, { ...mini, orgKey: "harbor" }) }))
  })
  run lostMembershipTest = assert(and {
    not(readAt({ ...current, admitted: Set("desk") })), not(readAt({ ...current, blocked: Set("mini") }))
  })
  run conflictingProofTest = assert(and {
    not(readAt({ ...current, provider: "idp" })),
    not(permits(current, access, { ...request, otherIdentity: true }, true, true))
  })
  run automatedTest = assert(and {
    Set("routine", "slack", "tool").forall(s => not(origin(s, "local", true, "local"))),
    not(origin("web", "sam", true, "owen")), not(origin("web", "owen", false, "owen"))
  })
  // A compromised assigned device can skip origin(). It still cannot exceed the holder grant.
  run rogueViewerTest = assert(and {
    readAt(current), not(permits(current, access, { ...request, project: "other" }, true, true)),
    Set("change", "call", "approve").forall(op =>
      not(permits(current, access, { ...request, op: op }, true, true)))
  })
}
