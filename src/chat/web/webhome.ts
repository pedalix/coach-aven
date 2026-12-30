// The web chat's Home cheat-sheet (OpenSpec web-chat-driver): its own list, not the Slack App Home's with words
// swapped. The web is the installation's own application, not a shared workspace tool: there is nothing to mention,
// no DM picker, no Slack Connect and no workspace — a project is a room, every top-level post starts a thread, each
// person has a private conversation per project, and everyone signed in belongs to one organization. Written in the
// same mrkdwn as homeBullets (rendered by mrkdwnToHtml). webhome.test.ts keeps it in step with the Slack list: every
// `/aven <verb>` there is here as `/<verb>`, or in WEB_LACKS with the reason.
import { CLI_EFFORT_LEVELS, CLI_MODEL_NAMES } from '../../cliversion.js';

/** Slack verbs the web chat does not offer yet (web-chat-driver task 5.1), with why — the test reads this. */
export const WEB_LACKS: Record<string, string> = {
  autofix: 'the autofix watcher posts its Fix button to Slack or Teams only (web-chat-driver 5.1)',
};

export function webHomeBullets(opts: { messaging?: boolean; outboundFiles?: boolean; operatorControls?: boolean; rules?: boolean; writes?: boolean; organisations?: readonly string[] } = {}): string[] {
  return [
    '• *Start a task* — post in a project\'s room: every post there starts a thread, no mention needed, and the thread opens beside the room (on a phone, in its place; ← goes back). Reply in the thread to continue; I remember the conversation. ☰ in the header opens your rooms on a phone.',
    '• *Ask privately* — each project has a 🔒 private conversation in the navigation that only you see. Or type `/<your question>` anywhere: I answer where you are, for you alone.',
    '• *Jot a note* — start a post with `!` and I stay out of it.',
    '• *Share files* — 📎 Attach, drop or paste screenshots, PDFs, text or office documents into a post (up to 10 files); I read them as part of the task. A file I cannot use is named before anything is sent.' +
      (opts.outboundFiles ? ' Files come back too: ask for a chart, a screenshot or a CSV and it lands in the thread, images shown right there.' : ''),
    '• *Stop me* — *✖ Cancel* on any working message.',
    '• *See how I got there* — *🧭 Show steps* on a working message (live) or a finished answer opens the tool-by-tool trail.',
    "• *Long and background work* — past ~15 minutes the working message turns into *🌙 Working in the background* and the answer arrives as a new message in the thread; a background subagent that finishes after my answer posts a *🔔 Background update*.",
    '• *Review a PR* — `/review <PR url or #number> [low|med|high]` posts a read-only review in the room; `/review auto on|off [effort]` reviews new PRs automatically.',
    '• *Schedule* — `/schedule weekdays 9:00 | what to report` posts a recurring read-only summary in the room; `/schedule task weekdays 19:30 | what to do` runs a job that may edit and commit as the project\'s instructions say; `/routines` lists and manages them. A routine\'s result is a thread — reply there to continue with its context.',
    '• *What\'s here* — `/access` shows the project\'s repos and tools; `/status` the sandboxes, sessions and open PRs.',
    '• *Inspect my context* — `/memory` shows what I have learned (`/memory <topic>`, `/memory live`, `/memory log`); `/prompt` shows my system prompt.',
    '• *Upkeep* — memory is tidied at night by itself when my own check finds problems in it; the sandbox of a project that worked is cleaned at night too — `/housekeeping` for the last pass, `/housekeeping now` to run one.',
    '• *Check or restart a thread* — *⚙️ Session* on a finished answer shows the session, repos, tools and PR, with *🔄 Restart session* to start the next message fresh.',
    '• *Tell me if it landed* — *👍 Helped* / *👎 Missed* on every answer; a thumbs-down asks what went wrong.',
    '• *Notifications* — *🔔 Notify* in the organisation\'s menu (once your browser allows it) shows a notification for an answer while the tab is hidden; the tab title counts new activity.',
    '• *Who may use me* — `/users`: everyone who signs in; the operators administer it.',
    '• *Operators* — `/usage [days]` for tokens, cost and turns per project and how many answers helped; `/reload` re-reads the project registry (new conversations); `/grant workflows [30m|2h]` in a project\'s room lets my GitHub token change CI workflows for a while, `/grant actions [30m|2h]` start, re-run and cancel workflow runs (`/grant` lists, `/grant <capability> off` ends one).',
    ...(opts.operatorControls
      ? [
          `• *Model and effort* — \`/model\` and \`/effort\` in a project's room show what its agent runs on; an operator changes it with \`/model ${CLI_MODEL_NAMES.join('|')}\` or \`/effort ${CLI_EFFORT_LEVELS.join('|')}\` (\`default\` returns to the installation's setting). It applies to threads that start afterwards — *🔄 Restart session* brings a running one over. A Codex project takes Codex's own names instead; a name it does not know is refused with the list.`,
          '• *Operators* — `/operators` lists who may run the operator commands. Here they are the people the installation\'s settings name. An operator\'s Home and *⚙️ Session* card also show each project\'s model, effort and grants. _(Operators.)_',
        ]
      : []),
    // RULES=1 and CONFIG_WRITES in force, as on the Slack list (homeBullets): the same verbs and grammar. Nobody is
    // mentioned here, so the rules' example names a session and everyone signed in (`web:*`), never one person.
    ...(opts.rules
      ? [
          '• *Rules* — what people and sessions may do on this node is one table of rules. `/rules` lists those that reach this room\'s project, `/rules node` those of the whole node. `/allow session:<id> call tool:sources for 30m` writes one (a session\'s id and owner are on its *⚙️ Session* card), and `/revoke web:* write project:shop` takes one out, a derived one too. Another node\'s thing is written `<kind>:<node>/<name>`: `/allow project:vm/clientsite call tool:tracker` lets the sessions of `clientsite` on `vm` call this node\'s `tracker`. Who may: the operators, a session\'s owner for that session, and whoever a rule lets change the thing; the answer is yours alone. The whole node on one page — its organisations, each project with what its agent reaches and who reaches it, and every rule in force — is the link Node in the organisation\'s menu (its name at the top of the navigation), for an operator; whoever a rule lets see the node opens the address /node. Its link Map draws the same as a live map: the doors, projects, tools, rules and the other nodes linked to this one, a click on any of them for its details, and the work as it happens — the project where a turn runs, an edge that lights when a tool is called or an agent asks another, a held message and a refusal marked.',
          '• *Agent console* — open it from Node or Map to check which tools each project has and who handles calls. Node operators can compare how chat, a webhook and a tracker start the agent, try a draft and review requests for missing functions.',
        ]
      : []),
    ...(opts.writes
      ? [
          '• *Change a project\'s tools* — `/plug tool:tracker` plugs one of this node\'s tools into this room\'s project, `/unplug tool:tracker` takes it out and `/undo` takes back the project\'s last change; another project is named at the end (`/unplug tool:tracker from project:shop`, `/undo project:shop`), another node\'s tool as `tool:<node>/<name>` (`/plug tool:server/monitoring`). `/add project:<slug> [in context:<org>] repo:<repo> [repo:<repo> …] [plug tool:<name> …]` adds a project. A change the rules let you make is made at once; any other is refused, and the answer says who can make it. The project\'s agent can propose a change of its own project when asked: its *🛠 Proposed change* card waits in the room, and on the page Node for the node\'s operators, until one of them presses *Apply* (or *Dismiss*; it expires after seven days). On another node\'s project (`project:<node>/<slug>`) that node decides, and so it does for the *Apply* of a card its agent shows in that project\'s room here: by its rule for the organisation\'s nodes, or for you where you signed in. The answer is yours alone.',
        ]
      : []),
    // The organisations the node holds (OpenSpec organisation-membership): signing in is the viewer's, the rest its operators'.
    ...(opts.organisations?.length
      ? [
          `• *Organisations* — this node is in ${opts.organisations.map((o) => `\`${o}\``).join(', ')}; each is one entry on the rail at the left, and the navigation shows the rooms of the one you chose, with the projects its other nodes open to this one: write there as in any room, and the agent of that node answers (no files or commands there). *Sign in* in its menu, or \`/login <organisation>\`, signs you in there, so that other nodes know it is you who asks; \`/logout <organisation>\` signs you out, and \`/login\` alone says who you are in each. An operator joins or creates one with *Add organisation* in the menu, and admits or removes nodes there where the organisation's key is kept.`,
        ]
      : []),
    ...(opts.messaging
      ? [
          '• *Agents asking agents* — an agent configured to send can ask other agents, here or in another installation; the answer arrives in its own thread as quoted data. A message that would carry this project\'s data elsewhere waits as a *✋ Held* card until someone *Sends* or *Dismisses* it.',
          '• *Audit asks* — `/asks` lists the recent tasks between agents (held first, with cost), `/asks <task id>` shows one, `/asks cancel <task id>` cancels it. _(Operators.)_',
        ]
      : []),
    '• *Pasted secrets stay here* — passwords, tokens and connection strings you type are redacted before the model sees them. Prefer a vault reference to a pasted credential.',
  ];
}

