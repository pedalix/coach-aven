# Every project in an organisation; every door in one

## Why

A conversation's scope is decided today by a *tenant*: the Slack workspace, Teams tenant, web organisation or
WhatsApp number a message came through, and the `workspaces` block that lists projects per tenant. The idea comes
from one Slack bot serving several companies, where a tenant was a client. It no longer fits: two doors of the same
person count as two clients (a project listed for a node's own Slack workspace and its own web chat loses agent
messaging), and the organisations of the control plane (a key, its nodes, its people) say the same thing better.
CoachAven's target already puts each project in one organisation's context.

## What changes

- **Every project has an organisation.** The registry names the node's own organisation once (top-level
  `organisation`); a project without the field is in it. A project may name another (`"organisation": "harbor"`).
  The name is configuration: joining the organisation (its key, `aven org join`) is only for reaching other nodes.
- **Every door is in one organisation at a time.** Slack: each workspace is mapped to an organisation (the
  installation's own workspace to the node's organisation; a client workspace installed by OAuth to the client's).
  Teams: its one tenant to the node's organisation. WhatsApp: the organisation of the project a chat is bound to.
  Web: the organisation the person is in (the web's own context switch, a separate change, chooses it; until it
  lands, the web shows every organisation it may, grouped as today). Between nodes: the organisation the ask is
  made in, as today.
- **A door shows the projects of its organisation**, and only those. The map "Slack workspace → organisation"
  (`slackWorkspaces`) replaces the `workspaces` block. A registry that has the block keeps it working as before (it
  still narrows each door, so nothing changes on any installation), and the boot log says what to write instead.
- **Agent messaging's domain is one organisation of one installation** instead of one tenant: data of one
  organisation does not reach another's agents without a person, on one node too. The check "a project several
  tenants share gets no messaging" goes: a project is in one organisation by construction.
- **Slack OAuth stays**: one bot in several workspaces, each workspace an organisation.

## What does not change

Who may drive (`/users`, the gates), the rules (`RULES=1`), the node's organisations and sign-ins, the link between
nodes, conversation keys and stored records. The Teams check that refuses another Entra tenant stays.

## Not built here

The web's context switch (another change). An organisation's own provider for the web (a web without one keeps
its local person, who sees every organisation of the node). Removing the word "tenant" from the code where it means
a platform's workspace id: it stays as that, and only that.
