# Agent console

Open **Agent console** from *Node*, or choose a project or a tool in *Map*. The direct address is
`/console` on a web chat running with `RULES=1`. The heading gives the node and the time of the
snapshot. **Refresh** takes another snapshot. Download drafts you want to keep before leaving.

## What will this agent see?

As a node operator, open **Agent start**, select a local project, then pick an entry point.
For instance, open a payment webhook and **Compare** it with YouTrack. The webhook wraps the
signed payload as data. The tracker asks for a read-only investigation for support. Choosing Asana
instead shows the developer instructions. With English taggers configured you can simulate that
choice on YouTrack.

- **Starts when** describes the trigger and its conditions. **Inactive** gives a reason, such as a
  missing mapping or a stopped listener. **Example** is a template you can inspect. **Configured**
  describes the loaded setup. A real request still needs to pass delivery, queue and access checks.
- **Layers** shows the prompt built into CoachAven, the project's instructions and the first turn.
  Look here for the source of each part. A nonempty `projects.d/<slug>.md` wins over `systemPrompt`
  in `projects.config.json`. A hook's `prompt` and a scheduled task's instructions belong to that
  entry point. Expanding **Tool instructions** shows the instructions CoachAven supplies for
  `propose_change` and `sources` when present.
- **Assembled text** shows the system prompt and the first message separately. **Compare** shares
  identical system text across the two columns. File delivery, for instance, can change both
  the system instructions and the first message.
- **Session versions** compares the loaded project instruction with the last open recorded for
  each saved session. A reattach keeps the existing fingerprint. Older records can be unknown.
  System fingerprints also cover runtime details, so two opens of the same version of a project
  may have different system fingerprints. These counts describe saved bindings, including idle ones.

The preview models an ordinary new session with synthetic input. Pick **Change example** to try
your own fictional ticket, message or payload. There is no model call or hook delivery. The preview
does not fetch repository files, memory, tickets, channels or MCP servers. Conversation history,
links, attachments and prior run summaries are omitted. Host home and file roots use placeholders.
Repository rules, provider instructions and third-party MCP handshakes can add context when the
agent runs. Team assignments have separate instructions per member and are outside this preview.

### Try a draft

Choose **Edit draft** on a project, webhook or routine. Review the changed lines, then choose
**Preview draft**. A project draft applies to every entry point in this tab. The other drafts
and examples belong to the selected entry point. **Reset** abandons that draft.
**Download draft** saves Markdown for a project or text for a trigger. Review the file against the
original before using your normal configuration process. The base prompt and tracker templates
are code.

Drafts live in the tab and travel to the node by same-origin POST for rendering. The complete JSON
request has a 64 KiB limit. Previewing never updates the registry, runs the agent or changes
existing sessions. The node masks recognisable secrets in previews. Detection is best effort.
Keep credentials, personal information and production payloads out of examples, drafts and goals.
A downloaded draft contains the text you typed.

## Which tools are connected?

**Project tools** opens **Connected** for that project. **Available** shows potential new connections
with no known conflict. **All** includes entries that need attention. Open **Tools** from the
top bar for the matrix across projects. Search by name, method or project, or filter by source.
Select a cell for the owner, the call policy, saved function names and how to extend the server.
On a small screen select the tool, then the project in its detail view.

- A direct MCP entry belongs to a single project. Its own credentials govern calls.
- A shared tool or project memory can be plugged into a project. A connection and permission to
  call it are separate. A session can have its own restrictions. A risky tool needs approval.
- A remote tool belongs to its holder in an organisation. The holder checks each call. Check
  the timestamp of its last saved reply.
- Built-in tools vary by project. For example, the functions of `host` depend on messaging,
  memory and whether proposals are enabled.

**Check** collects known problems, including missing settings, missing membership and a failed
or empty tool listing. Opening the catalogue makes no discovery calls. A blank listing can simply
mean that no session has asked yet. Operators can use **Open local tools/list** to inspect a
saved MCP JSON response for a connection without a listing. The browser keeps only the names
and a partial-list indicator for this tab. It never uploads the file or updates the node's cache.

With `CONFIG_WRITES=1`, a node operator can **Connect** or **Disconnect** a tool for an eligible
local project. Check the project and the before and after lists, then confirm. The same writer
as the [configuration commands](web.md) checks permissions, writes history and reloads the
configuration. If the file changed or has pending edits, refresh after resolving them.
New sessions use the new list. Use the existing `/undo project:shop` command to reverse the
last change to `shop` after checking what changed.

## What does the agent need?

Where `host.propose_change` is served, a session can propose a connection for review.

```json
{ "plug": "tracker", "goal": "Check the status of an issue before suggesting a fix" }
```

The usual **Apply** and **Dismiss** card appears for people who can decide it. The same card
is available in **Tools → Requests**. A single local connection proposal also appears at its
cell. A goal provides context to local operators. It never becomes an instruction to the writer.

If the project already has the tool, the agent can instead identify a missing function.

```json
{ "need": { "tool": "tracker", "method": "issue_history" }, "goal": "Identify when an issue reopened" }
```

Use the exact entry, including `holder/name` for a remote tool. A suggestion can only concern
the caller's own connection. Repeats count together within the workspace, organisation and
project. Operators can **Plan** or **Dismiss** a suggestion. Neither action grants access,
calls an MCP, creates a ticket or installs code. Suggestions expire after 90 days without a
repeat, with up to 50 distinct suggestions per project in that workspace and organisation
and 1,000 per node.

## What the node exposes

```text
web session → see on node → node picture → connection matrix + cards the reader may decide
             + operator   → loaded project + synthetic input → shared prompt builders → preview
             + operator   → confirmed edit → change ask → existing writer → history + reload
agent session → host.propose_change → edit → signed proposal → person's decision → change ask
                                   → need → bounded suggestions → operator's planning decision
```

The operator check runs on each preview, manual connection change and suggestion decision.
The page and API use `no-store`. Project prompt text stays out of the initial HTML, map,
`/api/node` and activity stream. A reader with only `see` can inspect the matrix and any
proposal cards already available to them. The operator view adds instructions, saved MCP
method names, goals and suggestions. Access to this view deserves review before rollout,
especially for installations serving multiple teams.
