# Proposals: who makes one, and where it waits

## Why

Where a node writes its configuration (`CONFIG_WRITES`), every project's agent could propose any change of the node:
another project's tools, a project to add, a member node's project. Anybody in a workspace could type one too, and
it became a card. The card waited in the conversation it was asked in, where the node's operators may never look:
nobody was told, and after seven days it expired. On a node other people work on, that is noise in their channels
and a way to talk an agent into asking for more than its project.

## What changes

- **Only a project's agent proposes.** A change typed in the chat is the typist's own ask: made at once when the
  rules let them, refused otherwise, with who can make it. It is never a proposal.
- **Its own project, always.** An agent proposes a change of the project its session runs in — a tool plugged in or
  taken out, its last change undone, a new tool defined with its plug — wherever the node writes its configuration.
- **Beyond its project, by a rule.** Another project, a project to add, a member node's project: only where a rule
  lets the project's sessions change that thing (`allow project:ops change node`). That an operator opened the
  session opens nothing. The agent still never applies: a person does.
- **The inbox.** A proposal's card is also shown to each of the node's operators in their direct conversation with
  the bot, and the web chat's page *Node* lists what its reader could decide, with Apply and Dismiss. A decision
  marks every card.

## What does not change

`CONFIG_WRITES` stays an installation's setting: it says whether the process may rewrite the machine's file. Apply
is the presser's own ask, decided and recorded as before. A proposal for another node is still decided there. Cards
made before this change still apply.

## Not built

- One inbox for several nodes: deciding another node's proposal needs the person proved between nodes, which needs
  an organisation's identity provider (`control-plane-next`).
- Risky calls waiting for an approval are not in the inbox: they wait ten minutes, in their conversation.
- Operators a surface names in its settings (`TEAMS_OPERATORS`, `WEB_OPERATORS`) get no direct message; the web's
  see the page, Teams' the card in the conversation.
- A session with nowhere to show a card (a routine's) still proposes nothing.
