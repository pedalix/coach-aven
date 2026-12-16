# A change on a node's word

## Why

A change of another node's configuration was a signed-in person's alone: the sender sent nothing without a sign-in
through the organisation's identity provider, and the receiver refused an ask with no proof whatever its rules said.
An organisation that names no provider has no sign-ins, so there a project could be added, or a tool plugged in,
only on the node itself. And an agent in a conversation another node holds with its project could propose nothing:
its card would have waited where nobody could press Apply.

That closes the most useful loop between nodes. One person runs several nodes, talks to a project's agent on
another node from their own chat, and the agent knows best what its project lacks: it should be able to ask, and the
person to say yes where they sit.

## What changes

- **The node's word.** In an organisation that names no identity provider, a person's change of another node's
  configuration (a project to add, a tool plugged in or taken out, an undo) is sent without a sign-in, with the name
  the asking node gives the person. The deciding node takes it as that node's: only a rule for the organisation's
  nodes (`allow nodes:<org> change node`, or `change project:<slug>`) covers it. Its record names the node, the rule
  and whom the node says asked.
- **With a provider, as before.** A change from afar is the person's own, proven; a node's word is not enough.
- **A proposal in a conversation from another node.** A project's agent proposes there as anywhere. The card carries
  Apply and Dismiss in the other node's web chat; a press is decided on the project's node, as that node's word or as
  the proven person's. The project's node's own operators find it on their page *Node*.
- **A refusal says which rule.** The asker reads that the other node's rules decide and which rule its operators
  write; the presser reads the exact rule for that proposal.

## What does not change

Nothing is open without a rule the deciding node's operator wrote. An agent never applies, and a session's ask
changes no other node. A rule of another node is not changed on a node's word. A name another node gives is never
one of this node's people: its operators, and its rules for its own people, do not count for it. A risky call is
still approved only by people of the tool's node.

## Not built

- The operators' direct-message copy of a proposal made in a conversation from another node: it waits in that
  conversation and on the page *Node*.
- A proposal the project's node does not decide itself (a third node's project), pressed from afar: one of the
  node's own people sends it.
- One inbox over several nodes.
