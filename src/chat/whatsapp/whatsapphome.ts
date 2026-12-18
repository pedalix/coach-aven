// The WhatsApp Home's cheat-sheet (OpenSpec whatsapp-chat-driver): its own list, not the Slack App Home's with words
// swapped. WhatsApp is a 1:1 chat with the installation's business number: no channels, threads or mentions, no
// dialogs, no message edits. A project is chosen per message (its slug first, or a picker), a reply to the agent's
// question or a control is a tap, commands are `/verb …`, and only the numbers the installation allows reach the
// bot. Written in the same mrkdwn as homeBullets (views.ts renders it with mrkdwnToWhatsApp). whatsapphome.test.ts
// keeps it in step with the Slack list: every `/aven <verb>` there is here as `/<verb>`, or in WHATSAPP_LACKS.
import { CLI_EFFORT_LEVELS, CLI_MODEL_NAMES } from '../../cliversion.js';

// The 24-hour window (Cloud API): the bot may write first only within 24 hours of the person's last message, unless
// it sends an approved template, which this driver does not. Whatever the bot starts on its own clock is refused then.
const WINDOW = 'WhatsApp refuses a message the bot starts more than 24 hours after the person last wrote (only approved templates pass), so a delivery on the bot\'s own clock may not arrive';

/** Slack verbs the WhatsApp surface does not offer, with why — the test reads this. */
export const WHATSAPP_LACKS: Record<string, string> = {
  schedule: WINDOW,
  routines: WINDOW,
  autofix: WINDOW,
};

export function whatsappHomeBullets(opts: { messaging?: boolean; operatorControls?: boolean; rules?: boolean; writes?: boolean; organisations?: readonly string[] } = {}): string[] {
  return [
    '• *Start a task* — write to me. With several projects, start the message with the project\'s slug (`shop fix the login bug`) or pick one from the list I send. Each project is its own conversation with me, and I remember it.',
    '• *Answer me* — when I ask, tap an option; the buttons under my messages work the same way.',
    '• *Jot a note* — start a message with `!` and I stay out of it.',
    '• *Share files* — send a photo, a PDF or a document, with a caption as the task or on its own; I read it as part of the task. _(Voice notes and videos not supported yet.)_',
    '• *Working on it* — 👀 on your message means I started; a task that takes a while sends a *⏳ working* message with *🧭 Show steps* and *✖ Cancel*; the answer always comes as a new message (WhatsApp does not let me edit one).',
    "• *Long and background work* — past ~15 minutes I send *🌙 Working in the background*, and the answer arrives as a new message; a background subagent that finishes after my answer sends a *🔔 Background update*.",
    '• *Review a PR* — `/review <PR url or #number> [low|med|high]` sends a read-only review here; `/review auto on|off [effort]` reviews new PRs automatically.',
    '• *What\'s here* — `/access` shows the project\'s repos and tools; `/status` the sandboxes, sessions and open PRs.',
    '• *Inspect my context* — `/memory` shows what I have learned (`/memory <topic>`, `/memory live`, `/memory log`); `/prompt` shows my system prompt.',
    '• *Upkeep* — memory is tidied at night by itself when my own check finds problems in it; the sandbox of a project that worked is cleaned at night too — `/housekeeping` for the last pass, `/housekeeping now` to run one.',
    '• *Check or restart a conversation* — *⚙️ Session* on an answer shows the session, repos, tools and PR, with *🔄 Restart session* to start the next message fresh.',
    '• *Tell me if it landed* — *👍 Helped* / *👎 Missed* on an answer.',
    '• *Who may use me* — only the numbers this installation allows reach me; `/users` shows who may drive me, and the operators manage it.',
    '• *Operators* — `/usage [days]` for tokens, cost and turns per project and how many answers helped; `/reload` re-reads the project registry (new conversations); `/grant workflows [30m|2h]` lets my GitHub token change CI workflows for a while, `/grant actions [30m|2h]` start, re-run and cancel workflow runs (`/grant` lists, `/grant <capability> off` ends one).',
    ...(opts.operatorControls
      ? [
          `• *Model and effort* — \`/model\` and \`/effort\` show what a project's agent runs on; an operator changes it with \`/model ${CLI_MODEL_NAMES.join('|')}\` or \`/effort ${CLI_EFFORT_LEVELS.join('|')}\` (\`default\` returns to the installation's setting). It applies to conversations that start afterwards — *🔄 Restart session* brings a running one over.`,
          '• *Operators* — `/operators` lists who may run the operator commands: the numbers the installation\'s settings name. _(Operators.)_',
        ]
      : []),
    ...(opts.rules
      ? [
          '• *Rules* — what people and sessions may do on this node is one table of rules. `/rules` lists those that reach the project, `/rules node` those of the whole node. `/allow session:<id> call tool:sources for 30m` writes one (a session\'s id and owner are on its *⚙️ Session* card), and `/revoke whatsapp:* write project:shop` takes one out, a derived one too. Another node\'s thing is written `<kind>:<node>/<name>`: `/allow project:vm/clientsite call tool:tracker` lets the sessions of `clientsite` on `vm` call this node\'s `tracker`. Who may: the operators, a session\'s owner for that session, and whoever a rule lets change the thing.',
        ]
      : []),
    ...(opts.writes
      ? [
          '• *Change a project\'s tools* — `/plug tool:tracker` plugs one of this node\'s tools into the project, `/unplug tool:tracker` takes it out and `/undo` takes back the project\'s last change; another project is named at the end (`/unplug tool:tracker from project:shop`, `/undo project:shop`), another node\'s tool as `tool:<node>/<name>`. `/add project:<slug> [in context:<org>] repo:<repo> [repo:<repo> …] [plug tool:<name> …]` adds a project. A change the rules let you make is made at once; any other is refused, and the answer says who can make it. The project\'s agent can propose a change of its own project when asked: its *🛠 Proposed change* message waits here until an operator taps *Apply* (or *Dismiss*; it expires after seven days).',
        ]
      : []),
    ...(opts.organisations?.length
      ? [
          `• *Organisations* — this node is in ${opts.organisations.map((o) => `\`${o}\``).join(', ')}. \`/login <organisation>\` signs you in there, so that other nodes know it is you who asks; \`/logout <organisation>\` signs you out, and \`/login\` alone says who you are in each.`,
        ]
      : []),
    ...(opts.messaging
      ? [
          '• *Agents asking agents* — an agent configured to send can ask other agents, here or in another installation; the answer arrives as quoted data. A message that would carry this project\'s data elsewhere waits as a *✋ Held* message until someone taps *Send* or *Dismiss*.',
          '• *Audit asks* — `/asks` lists the recent tasks between agents (held first, with cost), `/asks <task id>` shows one, `/asks cancel <task id>` cancels it. _(Operators.)_',
        ]
      : []),
    '• *Pasted secrets stay here* — passwords, tokens and connection strings you type are redacted before the model sees them. Prefer a vault reference to a pasted credential.',
  ];
}
