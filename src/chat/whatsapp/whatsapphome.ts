// The WhatsApp Home's cheat-sheet (OpenSpec whatsapp-chat-driver): its own list, not the Slack App Home's with words
// swapped. On WhatsApp the bot is a linked account: a person's 1:1 chat with it is bound to one project, a group to
// one project; in a group it answers a mention or a reply to it; there are no buttons, so a word or a number does what
// a button does elsewhere. Written in the same mrkdwn as homeBullets (views.ts renders it with mrkdwnToWhatsApp).
// whatsapphome.test.ts keeps it in step with the Slack list: every `/aven <verb>` there is here as `/<verb>`, or in
// WHATSAPP_LACKS with the reason.
import { CLI_EFFORT_LEVELS, CLI_MODEL_NAMES } from '../../cliversion.js';

/** Slack verbs the WhatsApp surface does not offer, with why — the test reads this. */
export const WHATSAPP_LACKS: Record<string, string> = {};

export function whatsappHomeBullets(opts: { messaging?: boolean; operatorControls?: boolean; rules?: boolean; writes?: boolean; organisations?: readonly string[] } = {}): string[] {
  return [
    '• *Your chat with me* — just write. Our 1:1 chat belongs to one project, set up by the operator; I remember the conversation.',
    '• *In a group* — mention me (`@` and my name) to start, then mention me again or reply to one of my messages to go on. The group is one conversation.',
    '• *While I work* — 👀 on your message and "typing…" until the answer comes. `/steps` shows what I did so far, `/cancel` stops me.',
    '• *Answer my questions* — when I ask with numbered options, reply with the number (`2`), several with commas (`1,3`).',
    '• *Start fresh* — `/new` forgets the conversation, so the next message starts anew; `/session` shows it (repos, tools, PR).',
    '• *Jot a note* — start a message with `!` and I stay out of it.',
    '• *Files* — send a photo, a PDF or a document, with a caption as the task or on its own; I read it as part of the task. Files I make for you come back here. _(Voice notes and videos are not read yet.)_',
    "• *Long work* — a long task just takes longer: \"typing…\" goes on and the answer comes when it is ready; a background subagent that finishes after my answer sends a *🔔 Background update*.",
    '• *Schedule* — `/schedule weekdays 9:00 | what to report` sends a recurring read-only summary here; `/schedule task weekdays 19:30 | what to do` runs a job that may edit and commit as the project\'s instructions say; `/routines` lists and manages them (`/routines all` every project\'s).',
    '• *Review a PR* — `/review <PR url or #number> [low|med|high]` sends a read-only review here; `/review auto on|off [effort]` reviews new PRs automatically. `/autofix <PR>` tells you here about failing CI and new reviews (`/autofix off <PR>` / `list`); reply with what to fix.',
    '• *What\'s here* — `/access` shows the project\'s repos and tools; `/status` the sandboxes, sessions and open PRs.',
    '• *Inspect my context* — `/memory` shows what I have learned (`/memory <topic>`, `/memory live`, `/memory log`); `/prompt` shows my system prompt.',
    '• *Upkeep* — memory is tidied at night by itself when my own check finds problems in it; the sandbox of a project that worked is cleaned at night too — `/housekeeping` for the last pass, `/housekeeping now` to run one.',
    '• *Who may use me* — only the numbers the projects\' settings name reach me; `/users` shows who may drive me, and the operators manage it.',
    '• *Operators* — `/usage [days]` for tokens, cost and turns per project and how many answers helped; `/reload` re-reads the project registry (new conversations); `/grant workflows [30m|2h]` lets my GitHub token change CI workflows for a while, `/grant actions [30m|2h]` start, re-run and cancel workflow runs (`/grant` lists, `/grant <capability> off` ends one).',
    ...(opts.operatorControls
      ? [
          `• *Model and effort* — \`/model\` and \`/effort\` show what the project's agent runs on; an operator changes it with \`/model ${CLI_MODEL_NAMES.join('|')}\` or \`/effort ${CLI_EFFORT_LEVELS.join('|')}\` (\`default\` returns to the installation's setting). It applies to conversations that start afterwards — \`/new\` brings this one over. A Codex project takes Codex's own names instead; a name it does not know is refused with the list.`,
          '• *Operators* — `/operators` lists who may run the operator commands: the numbers the installation\'s settings name. _(Operators.)_',
        ]
      : []),
    ...(opts.rules
      ? [
          '• *Rules* — what people and sessions may do on this node is one table of rules. `/rules` lists those that reach the project, `/rules node` those of the whole node. `/allow session:<id> call tool:sources for 30m` writes one (a session\'s id and owner are in `/session`), and `/revoke whatsapp:* write project:shop` takes one out, a derived one too. Another node\'s thing is written `<kind>:<node>/<name>`: `/allow project:vm/clientsite call tool:tracker` lets the sessions of `clientsite` on `vm` call this node\'s `tracker`. Who may: the operators, a session\'s owner for that session, and whoever a rule lets change the thing.',
        ]
      : []),
    ...(opts.writes
      ? [
          '• *Change a project\'s tools* — `/plug tool:tracker` plugs one of this node\'s tools into the project, `/unplug tool:tracker` takes it out and `/undo` takes back the project\'s last change; another project is named at the end (`/unplug tool:tracker from project:shop`, `/undo project:shop`), another node\'s tool as `tool:<node>/<name>`. `/add project:<slug> [in context:<org>] repo:<repo> [repo:<repo> …] [plug tool:<name> …]` adds a project. A change the rules let you make is made at once; any other is refused, and the answer says who can make it. A change the agent proposes waits for an operator in the web chat.',
        ]
      : []),
    ...(opts.organisations?.length
      ? [
          `• *Organisations* — this node is in ${opts.organisations.map((o) => `\`${o}\``).join(', ')}. \`/login <organisation>\` signs you in there, so that other nodes know it is you who asks; \`/logout <organisation>\` signs you out, and \`/login\` alone says who you are in each.`,
        ]
      : []),
    ...(opts.messaging
      ? [
          '• *Agents asking agents* — an agent configured to send can ask other agents, here or in another installation; the answer arrives as quoted data. A message that would carry this project\'s data elsewhere is held until someone sends or dismisses it from the web chat.',
          '• *Audit asks* — `/asks` lists the recent tasks between agents (held first, with cost), `/asks <task id>` shows one, `/asks cancel <task id>` cancels it. _(Operators.)_',
        ]
      : []),
    '• *Pasted secrets stay here* — passwords, tokens and connection strings you type are redacted before the model sees them.',
  ];
}
