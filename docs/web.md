# Web chat

CoachAven's third chat driver (OpenSpec `web-chat-driver`): a web chat the installation serves **itself**, behind a
login, with the Slack feature set and no workspace or tenant in between. A client gets a URL and signs in with the
accounts they already have. `orch web` makes it an installation's default surface; `CHAT_SURFACES=web` adds it beside
Slack or Teams (`docs/runtime-config.md` → *Chat surfaces*): same turn engine, same sandboxes, same `/aven` grammar,
same pollers. Mechanism only — your hostname, issuer and client ids live in your ops repo (`infra/<slug>/`).


<picture>
  <source media="(prefers-color-scheme: dark)" srcset="img/web-thread-dark.png">
  <img alt="The web chat: a room's threads as a feed and, beside it, the thread where the agent, asked to make divide() reject a zero divisor, shows the change, says what its tests cover and links the pull request it opened" src="img/web-thread-light.png" width="800">
</picture>

## The model

An operator can also have a dedicated [Ensemble workspace](ensemble.md) in the navigation. Its board, decisions,
checks and history live on the executing node. It has no ordinary room or private conversation.

- **The frame** is a team messenger's: the organisations on a rail at the left (when there is more than one), the
  navigation of the one chosen — its menu, Home, its rooms and private conversations — and the conversation. Only the
  messages scroll; the header and the composer stay. A conversation opens at its newest message and stays there as
  messages arrive; reading further up, "New messages" takes you back down. Times are your own clock, with a line at
  each day's first message. On a phone one part takes the screen at a time: ☰ in a room's header opens the navigation,
  ← takes a thread back to its room, a tap on a thread's message opens it, and Enter is a new line (➤ sends).
- **Rooms and threads.** Every project is a room (`webRoom: false` on a project hides it). A post in a room starts a
  thread and a turn — no mention needed; a post beginning with `!` is a note and starts nothing. The room is a feed of
  its threads' first messages, oldest at the top and the composer under the newest, each with its replies line (how
  many, the last one's time and words, how many are new). A thread opens in a panel beside its room (on a phone, in its
  place, and under 1200px wide too); a thread's address opens both. Drag the border between them to share the width
  (double-click: back to the default), or ⤢ in the thread's header for the whole width (again, or Escape, to give it
  back): this browser keeps both. A thread's header says the task it was started with; its line in the room says
  *Working*, *Needs you* (an agent question waits) or *Failed*. Opening, changing or closing a thread of the room on
  screen does not load the page again: the room keeps its place, back and forward work, the thread stays live. Replies
  in a thread continue that thread's session.
  Everyone who is signed in sees every room.
- **Home** lists the projects of the organisation shown: each with its room, how many threads are working or need a
  person, its private conversation, and its latest thread a click away. The cheat-sheet (the same as Slack's Home) is
  folded under it, open on a browser's first visit.
- **Private conversations.** Each person has one private conversation per project (the Slack DM): only they see it.
- **Commands** are `/<verb> …` typed in any room, thread or private conversation (`/aven <verb>` is accepted too), and
  their replies are visible to the person who typed them alone. `/<question>` that is not a verb is a private question,
  answered where it was asked, for the asker alone.
- **Live.** Every open page listens to a stream: status lines tick, answers land, buttons work (✖ Cancel, 🧭 Show
  steps, ⚙️ Session, 👍 / 👎, agent questions), dialogs open — for every viewer of the thread alike. A dropped connection
  catches up on its own. A background tab counts unread activity in its title.
- **History is ours.** Slack and Teams keep the messages; here the installation does: one append-only JSONL file per
  conversation under `<data dir>/web/<slug>/` (`room.jsonl`, `pc-<user>.jsonl`), the same data dir as `sources`
  (`AVEN_DATA_DIR`, default `data/`). Back it up with `state.json`; there is no deletion policy yet.
- **Identity is the surface's, access is the core's.** The web signs people in through **OIDC only** (authorization
  code + PKCE) against the issuer the installation names — the client's own identity provider or a broker the
  installation runs for them (the Teams staging installation uses the platform's Amazon Cognito staff pool). CoachAven
  never keeps passwords. Every logged-in person is an actor of ONE organization (`WEB_ORG`, the surface's tenant), so
  the core's gates see one open tenant: everyone may drive, the operators (`WEB_OPERATORS`) get the operator verbs.
  `WEB_ALLOW` narrows who may enter at all (e-mails or `group:<name>` from the groups claim); empty = everyone the
  issuer lets in. It is checked on every request, not only at sign-in, so taking someone off it (and restarting)
  shuts them out at once. An e-mail the provider marks `email_verified: false` does not count — in a pool where
  people may sign up or change their address, prefer `group:` entries or turn self-service off.

## Running a web installation

1. **An OIDC client** at your issuer: confidential, authorization code, redirect URI `https://<host>/auth/callback`
   (add `http://localhost:8787/auth/callback` for a local run), scopes `openid email profile`. For a Cognito pool the
   installation's Terraform creates it (the staging overlay's platform module has one); for Entra or Google it is an app
   registration. You need the issuer URL, the client id and the client secret.
2. **`.env`** (`ops.example/.env.example` → the Web block): `WEB_OIDC_ISSUER`, `WEB_OIDC_CLIENT_ID`,
   `WEB_OIDC_CLIENT_SECRET`, `WEB_BASE_URL=https://<host>`, `WEB_SESSION_SECRET` (`openssl rand -hex 32`), `WEB_ORG`,
   `WEB_OPERATORS`; `WEB_PORT` if not 8787; `WEB_ALLOW` when not everyone with a login may use the chat. Plus everything
   a Slack installation needs except the Slack tokens (sandbox driver, GitHub App, Claude token). All five login settings
   are required together — the surface refuses to start naming the missing one; a public listener never runs without a login.
3. **`deploy.env`**: `CHAT_DRIVER=web` for a web-only installation (`npm run ops -- <slug> install` renders `orch web`;
   `deploy` waits for `Web chat running` in the journal), or `CHAT_SURFACES=web` in `.env` beside an existing driver.
4. **nginx**: TLS terminated there, proxying to `127.0.0.1:8787` — on its own hostname, or at the root of a Teams
   installation's host (Teams uses only `/api/messages`; keep that location on the Teams port). The stream is
   Server-Sent Events: turn proxy buffering off and lift the read timeout for `/stream`:

   ```nginx
   location / {
     proxy_pass http://127.0.0.1:8787;
     proxy_http_version 1.1;
     proxy_set_header Host $host;
     proxy_set_header X-Forwarded-Proto https;
   }
   location /stream {
     proxy_pass http://127.0.0.1:8787;
     proxy_http_version 1.1;
     proxy_set_header Host $host;
     proxy_buffering off;
     proxy_cache off;
     proxy_read_timeout 1h;
   }
   ```
5. **Projects**: nothing to bind — every project has a room. `webRoom: false` hides one. `deliverTo: ["web"]` on a
   project sends its auto-reviews and ticket investigations to its room too when the web is an additional surface.

**Caching.** Keep the server's `Cache-Control` headers at the proxy or CDN. HTML and the old unversioned
asset paths use `no-store`. Each stylesheet and script has its SHA-256 in the filename, so a new page
fetches just the changed files after an upgrade. These paths and the versioned Cytoscape library can be
cached for a year.

**Local run, no login.** `WEB_AUTH=none` is accepted only when the listener is loopback (`WEB_BIND=127.0.0.1`) and the
base URL is a localhost one: a fixed local user, no identity provider — for development and the end-to-end harness.
Without `WEB_SESSION_SECRET` the secret is generated per boot, so a restart signs everyone out (one redirect to sign in
again); set it to keep sessions across restarts. Running beside a Slack or Teams bot of the same machine? Start it with
its own `SANDBOX_NAME_PREFIX`, `AVEN_DATA_DIR` and without the hub settings, or it shares their sandboxes and identity.

**Local installation, a sign-in link.** `WEB_AUTH=link` is the quickstart's mode ([`quickstart.md`](quickstart.md)): no
identity provider, one local user who is also the operator, and a sign-in link the bot prints at every start —
`Web chat sign-in: http://localhost:8787/login?key=…` (`docker compose logs bot | grep sign-in | tail -n 1`: the log keeps earlier starts' lines). The key is new at
every start, so a link in an old log line no longer signs in; without it every page answers 401. The listener may bind
any address — inside a container it must bind `0.0.0.0` for a published port to reach it, so publish that port on
`127.0.0.1` only — but the base URL must be a localhost one: a public host signs people in through OIDC. Sessions
survive restarts: without `WEB_SESSION_SECRET` the bot generates one on its first start and keeps it in
`web-session.secret` in the installation directory (owner-only). Cookies on `localhost` are not scoped by port, so
another local dev server on the same machine receives the session cookie too.

## Organisations

With `RULES=1` the navigation shows the organisations the node is in (what an organisation is, and the same at the
command line: [`runtime-config.md`](runtime-config.md#organisations-orgsjson-signins)).

- **One at a time.** The rail lists each organisation with its unread count. Local projects without
  an explicit organisation, including host projects, appear under the node's own organisation.
  When the node has no own organisation these projects stay together under its name. A device
  with a personal grant lists the remote conversation once under **Private** in the grant's
  organisation. The node badge identifies where the agent runs. This grouping leaves the host
  operator checks and personal grant in force.
- **Switching organisations.** Opening a room or private conversation selects its organisation.
  A switch returns to the last conversation still listed there. Other pages use the browser's
  most recent choice. An empty organisation shows why it has no rooms.
- **The organisation's menu** — its name at the top of the navigation — holds your name, 🔔 Notify, *Sign out* and the
  buttons below, each for whom it is offered.
- **Add organisation**, in the menu, for the node's operators (`WEB_OPERATORS`; under `link` the one local user). It
  shows this node's code, to give to whoever operates the organisation, and takes the admission they send back: the
  entry and the organisation's id are shown, and nothing is joined before you confirm that the id is the one the other
  node shows. It also creates an organisation, whose key this node then keeps.
- **Nodes**, in the menu of an organisation whose key this node keeps, for its operators: admit a node by its code and copy its
  admission, or remove one.
- **Sign in**, in the menu of an organisation that names an identity provider, for every viewer who is not signed in
  there (the rail marks it with a dot). The
  sign-in is the viewer's own in this chat; `/logout <organisation>` ends it. The node must be on a hub, whose page the
  browser comes back through.

Who may do it is asked again at every step: a step sent by hand by somebody else is refused with a sentence that says
who can. Naming the identity provider and leaving an organisation stay at the command line.

### The page *Node*

With `RULES=1` the node's operators have a link **Node** in the navigation. The page `/node` is the node as one
picture:

- **Organisations**: where each one's key is kept, its nodes (a removed one struck through; where the key is kept
  elsewhere, the member nodes this one has met), and who is signed in here and until when.
- **Projects**, one card each: its repositories, what its agent reaches (the MCP entries, the plugged tools, the
  bot's own servers; a reference the environment does not set is named, never a value) and who reaches the project:
  the rules on it and on the node.
- **The node's tools**, and what other nodes open to this one.
- **Rules in force**, each with what it is derived from or who allowed it, and the derived rules somebody revoked.

It is read from the registry and the state the bot runs on, so it shows a reload at once, and it says when the files
on disk are newer than what the bot loaded.

Where the node writes its configuration (`CONFIG_WRITES`), the page starts with **Waiting for your decision**: every
change a project's agent proposed that its reader could apply, as the card with *Apply* and *Dismiss*, whatever chat
it was proposed in ([`runtime-config.md`](runtime-config.md#changes-from-the-chat-config_writes)). A press decides
it as the card's press in the conversation does and marks that card too; pressed here, a card of another chat says
so in words (`by owen in the web chat`). The page is for whoever may see the node: somebody a rule lets change one
project, and not see the node, decides its proposals on their cards. Apart from that the page changes nothing:
rules and tools are changed with the commands.

The same document is JSON at `/api/node`, behind the same sign-in (401 as JSON without a session), for a script or
a page of your own. Its inventory part is the document of `orch inventory --json`.

Who may have it is one ask of the node's check, at every reading: `see` on the node, recorded as one line
([`rules.md`](rules.md)). The operators pass. Somebody else gets a 403 that says so; `/allow web:<id> see node`
lets them, and then they open `/node` by its address: the link is drawn for the operators only.

### The page *Map*

Open **Map** at the top of *Node* or go to `/map`. The page combines a timestamped snapshot of this
installation with live activity. **Refresh snapshot** reads the configuration and the latest available remote
listings again. A configuration change on disk can still be pending a bot reload.

- **Overview** shows each local project's entry points, agent, driver, organisation, tools and rules.
  Select a counter to list the local projects, running projects, projects waiting for a person's Send, or
  objects that need attention. A shared tool's warning includes the number of connected projects.
- **Network** shows how installations are linked through organisations. A pin in `hub.peers.json` permits
  agent tasks subject to the accept list. A pin alone creates no membership link. A remote project's retained
  conversation can outlive its sharing rule. The map flags it and drops that web route when sharing ends.
- **Inventory** gives keyboard access to every object. Search also matches details such as repository names,
  rule subjects and the names of missing settings.
- **Graph** has layers for local project routes, the network and all objects. Arrows follow the relationships
  in [the topology model](architecture.md#the-topology). A dashed line denotes an optional relationship.

Select an object to see its immediate neighbours, ten at a time. Open a tool under **Needs attention**, check
which setting is missing, then use **Connections** to follow it to a project. **Details** shows the settings
for new sessions, including agent services and scheduled work. **Access** separates effective permissions by
entry point and shows revoked project rules separately. Select an arrow to see both ends. Use the path above
the graph to return to an earlier object or Escape to step back.

Hook declarations show whether a usable signing secret is configured. The map cannot confirm that a listener
is running. Remote tool listings are dated answers from the holder. A configured connection alone provides
no guarantee that a call will succeed.

**Activity** comes from `/map/stream`. The page shows the last eight marks received in this tab with local
receipt times. Running and held states are synchronised when the stream connects. A refusal or failure stays
marked until the page reloads. If the stream disconnects the page labels the states as stale.

The stream carries only object or connection ids and marks. No message, conversation key, tool input or
result is sent. The tab keeps activity in memory only. Reconnecting after ten minutes checks access again.

Who may open it is decided as for the page *Node*: `see` on the node, one record line for the page and one for its
stream. The drawing library is [Cytoscape.js](https://js.cytoscape.org) (MIT), served by the web chat itself under its
unchanged CSP.

### Agent console

A local node operator with `see` on the node can open **Agent console** from *Node* or *Map*
or go to `/console`. Compare the instructions for a new session, try a draft, inspect saved MCP
function names and review feedback from agents. Connections and call permissions are separate.

**Installations** (`/console?view=nodes`) groups known nodes by organisation. Use the existing
membership and sign-in dialogs there. A member can show its scoped projects and tools after
it verifies your organisation operator role and `see context`. Changing a connection also
requires `change` on the project and enabled configuration writes there.

See the [agent console guide](agent-console.md) for a walkthrough, including what changes an active
configuration, what stays in a preview, and how an agent requests a missing function.

### Projects of other nodes

A project of another node of the organisation is listed here once that node opens it, with the node's name beside it.
On the node that has the project, its operator writes one rule ([`rules.md`](rules.md#opening-projects-to-other-nodes)):

```
aven allow nodes:bluefin open context:bluefin
```

The room works as any room: threads, live status, ✖ Cancel, the agent's questions, unread counts. The agent runs on
the project's node, with its sandbox, credentials and tools, and is told who wrote and from which node. What differs:

- **Files require support on the project node.** Set `NODE_FILES=desk/shop` there to accept attachments from the node `desk` in the room of `shop`. Anyone with access to that room can read its files. A `/` message is answered with the node where commands are typed. Steps, 👍 / 👎 and
  ⚙️ Session are not offered.
- **No approvals.** A risky call is refused there: only people of the project's node may allow one.
- **A proposed change has its buttons.** The agent's *🛠 Proposed change* card carries Apply and Dismiss here too. A
  press is decided on the project's node: as this node's word where the organisation names no identity provider (a
  rule `nodes:<org> change …` there lets it), as your own where a provider signed you in. Refused, you read which
  rule to ask that node's operators for, and the card stays for them
  ([`runtime-config.md`](runtime-config.md#changes-from-the-chat-config_writes)).
- **The other node is offline:** the threads can still be read, a message is not sent and stays in the composer. An
  answer that was on its way arrives when the node is back.
- **The rule is taken back:** nothing more arrives, and what was read stays here ([`security.md`](security.md#conversations-between-nodes)).

Both nodes need `RULES=1`, the organisation, a connection to the hub, and a release that has this. The node with the
project may run any chat, Slack only included. Nothing of these conversations is posted there.

## What differs for people (the parity matrix)

| Slack | Web |
|---|---|
| `@CoachAven <task>` in a project channel → a thread | any top-level post in the room → a thread; `!` for a note |
| DM with a project picker | a private conversation per project, in the sidebar — no picker |
| `/aven <verb>` | `/<verb>` in the composer; `/<question>` answers privately where you are |
| ephemeral replies | messages only you see, marked *only you* |
| 👀 / ✅ / ❌ / 🤫 reactions | *seen / done / failed / note* marks on your post |
| live status message, ✖ Cancel, 🧭 Show steps | the same, live for every viewer; Show steps opens a dialog that updates while the turn runs |
| answer with PR buttons, 👍 / 👎 with tally, ⚙️ Session | the same; the reason and the session panel are dialogs and a private message |
| agent questions | the same (buttons; Submit for multi-select) |
| App Home tab | the Home page at `/`; `/home` and `/help` show it as a dialog |
| files on a message | 📎 Attach, drop or paste in the composer: up to 10 files, each under `WEB_MAX_FILE_MB`, of the types the agent can read (images, PDF, text, office documents) — a file over the limit or of another type is named and the message is not sent. Stored beside the conversation; a download needs the session and is served as an attachment. With `OUTBOUND_FILES=1` the agent's own files (a chart, a CSV) arrive the same way in the thread, images shown inline ([capabilities](chat-drivers.md)) |
| routines, reviews, held cards | the same deliveries into the project's room (a routine opens a thread, replies there continue its session); autofix and YouTrack investigations later; ops alerts have no web channel yet |
| `/aven users` | the same: everyone who logs in may drive (open mode); the operators (`WEB_OPERATORS`) are the admins |
| notifications | the tab's title counts activity while it is in the background; a room's sidebar link counts its threads with news this browser has not seen (live, on any open page), and each thread's replies line in the room the new messages in it (another person's post, a finished bot message; never a status tick) until the thread is opened; a private conversation gets a dot; 🔔 Notify (once allowed) shows a browser notification for a bot answer while the tab is hidden |

## Security baseline

Agent output is untrusted and the web is the first surface where we render it as HTML (design D4): markdown with raw
HTML off, links only to `http(s)` and `mailto`, images shown as links, every attribute escaped, a strict
Content-Security-Policy with no inline script, `frame-ancestors 'none'`. The session is a signed HttpOnly cookie
(Secure on https, SameSite=Lax, 12 h), nothing of the identity provider's tokens is stored; every POST carries the
session's CSRF token and must be a same-origin fetch; bodies are capped (an upload's only after the session check);
posting is rate-limited per person, live streams are capped at ten per person. Hostile inputs are a test suite
(`src/chat/web/webformat.test.ts`).

Every code block and quote of rendered markdown, and every card with content, carries a copy icon in its top right
corner: a click copies the block's text as shown. The icon is CSS (`::before`) and the copying is `app.js`'s one click
handler, so nothing inline loosens the CSP and the copied text never holds the icon.

The core's action and dialog handlers trust what they are handed, as Slack's platform guarantees it there; on the
web the server does: a button is accepted only with the signature the server put on it when it rendered it
(`buttons.ts`), and a dialog's handler and metadata never leave the server — the browser sends the dialog's id and
the values, and only its person may submit it, once. Conversation ids are plain names (never a path). A sign-out
ends every session of that person issued before it, in every browser. Under `WEB_AUTH=none` and `link` the server
answers only to a loopback host name or the base URL's host. The independent review of 2026-10-30 is in the
OpenSpec change's design.

## Operations notes

- **Health.** `journalctl -u <service>` shows `Web chat running (https://<host> ← 127.0.0.1:8787) — N project(s), M room(s)`
  at boot. The identity provider is reached once at boot (discovery): a wrong issuer fails the boot by name.
- **Sign-out.** `Sign out` clears the session cookie and, when the issuer publishes an end-session endpoint (Cognito's
  hosted UI does), ends the identity provider's session too — otherwise `/login` would sign the person straight back
  in on the provider's live session. The browser passes through `/signing-out`, a page of ours that refreshes to the
  provider's endpoint: Chrome applies the page's `form-action 'self'` to the redirects of a form submission, so a
  redirect from the `Sign out` POST straight to the provider would be blocked. The provider returns the browser to
  `/signed-out` (register `https://<host>/signed-out` as the client's logout URL); without such an endpoint the
  sign-out is local only. The denied page links `/signing-out` too — the way to come back as someone else.
- **People.** Who logged in is in `state.json` (`webUsers`: id, name, e-mail, last login) — the names on posts,
  cards and the header come from there, resolved live, so a later login with a better name reaches every page; a
  record whose name is just the id shows its e-mail. The user id is the issuer's subject. The display name is the ID
  token's `name`, else given + family name, else `preferred_username`, else the e-mail, else `cognito:username` when it
  is not the subject (in a Cognito pool that signs people in by e-mail it is the subject's UUID).
- **Journal.** Logins (`web login: <e-mail>`), rejected POSTs (`web: rejected a POST … without a valid CSRF token`),
  denied people (`not on the allow-list`), a dialog with no open page (`dropped — no open page`). Failures on the
  core's path reach the thread and Sentry, as on every surface.
- **Data.** `<data dir>/web/<slug>/*.jsonl` — inspectable, one event per line; a torn last line (a crash mid-write) is
  dropped on load. Remove a file to forget a conversation; the session state in `state.json` is separate. Uploads live
  beside it in `files/room/` and `files/pc-<user>/` as `<id>__<name>`; nothing deletes them yet — part of the backup.
- **nginx and uploads.** `client_max_body_size` must allow `WEB_MAX_FILE_MB` (the staging template sets 25m).


## Private access between two machines

The web-only pilot connects one OIDC operator on a trusted node to the private web conversation of
a local operator on a second machine. The holder runs with loopback web auth `none` and explicitly
names `local` as a web operator. The viewer must use OIDC and name the operator. Both nodes must
already communicate over an organisation link with an open project. No extra SSH access is needed.

**Trust boundary.** The holder trusts the pinned viewer node to authenticate the exact issuer and subject.
A compromised viewer node can assert that identity. Host access permits running commands with the
machine user's credentials and reading prior personal history. Restrict it to machines under your control.

On each machine put a private `personal-access.json` in the installation directory. The holder uses
the following shape. On the viewing machine change `role` to `viewer`, `peer` to the holder name and
`key` to the holder's public signing key. Verify both keys directly. Replace the illustrative expiry
with an absolute Unix time in milliseconds. Use the same value at both ends.

```json
{
  "role": "holder", "peer": "desk", "key": "<public signing key>",
  "issuer": "https://id.example.org", "subject": "<web user id>",
  "org": "bluefin", "via": "shop", "project": "desk-host",
  "driver": "host", "until": 0
}
```

The existing open rule for `via` authorizes delivery of link requests. The private grant separately
authorizes the target project. The holder checks the configured driver, operator and pinned peer on
each request. For a sandbox use `sandbox` and set `via` equal to `project`. The sidebar link opens
`/p/<peer>/<project>`. The original `/personal` address redirects to the current grant. A page
with the link in its sidebar can check for new replies without copying the conversation. The
holder returns only the latest activity time. Each browser tracks its own read position. The holder uses its existing private conversation per project. Public threads and
command replies stay separate. File transfer is included in the private grant. The link carries
144 KiB chunks. Incomplete uploads expire after ten minutes or on restart.

Delete the holder's grant to revoke access. Reload the page after changing the viewer configuration.
Queued remote work is checked before starting and discarded on restart. A started turn can finish
locally. Previously downloaded files remain with the recipient. The host can still be controlled
locally at `/p/<project>`. Routine and approval permissions do not follow the grant.

## Personal nodes

An operator on the machine with the organisation key can assign a person to more than
one device. This is available in organisations without a provider. Upgrade that machine
and the participating devices. Other members can continue using node chat on older releases.

```sh
aven org owner bluefin desk owen@bluefin.example
aven org owner bluefin mini owen@bluefin.example
aven org owner bluefin mini
```

For a new device use `aven org admit bluefin <code> --owner owen@bluefin.example`.
The operator checks the key and confirms. Repeating an assignment leaves the entry number
and existing confirmations alone. The address identifies the person within the organisation.
Members can read it. A compromised device can act as the assigned person within the
holder's permissions. Leave shared devices unassigned.

On each device open the organisation menu, select **Nodes**, check the key and person,
then **Confirm this account**. Only the designated web operator can use the confirmation.
The web login must be the same issuer and subject, or the single local account.
For loopback `none`, set `WEB_OPERATORS=local`. Other chat surfaces and background
work never use the web binding.

A holder must still authorise the actual project and device. An existing pilot grant
keeps its previous scope and expiry until deliberately replaced. A direct grant in
`personal-access.json` on each end uses the existing role, peer, key, org, project,
driver and absolute expiry. Set `via` equal to the real project. Replace the pilot's
issuer and subject with the following object using that end's confirmed web user id,
the organisation key and the two assignment generations from the signed roster.

```json
{
  "owner": {
    "orgKey": "<organisation public key>",
    "person": "owen@bluefin.example",
    "viewer": 3,
    "holder": 2,
    "user": "local"
  }
}
```

That grant exposes the holder's project room and the operator's private history and
files to the same person. On a host it also permits running as the machine user.
For a sandbox an explicit person rule to open the project must match too.
Ordinary node conversations keep their own histories. Keep both grant files mode 0600.
Use **Disconnect account** to stop using this login. To isolate a device immediately
on the holder run `aven org owner bluefin mini --block` and use `--unblock` to restore it.
Disconnecting keeps the private history bound to its original owner. Keep the local
`owner-history-*.json` files with the installation when restoring a backup. Use a
separate account with its own history for a different person.
On the keeper, `aven org owner bluefin mini --clear` retains membership, while
`aven org remove bluefin mini` also revokes membership. Offline members apply revocations
when they learn the newer entry. A new assignment needs a fresh confirmation and grant.
Clear assignments and review person rules before configuring an organisation provider.
