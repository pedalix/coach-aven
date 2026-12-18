// The core's views as WhatsApp text, pure (OpenSpec whatsapp-chat-driver). A linked WhatsApp account sends text and
// files, no buttons: what a control does on Slack is a word here (`/cancel`, `/steps`, `/new`, `/session`), an agent's
// question is answered with the option's number, and a card that needs a press elsewhere (a held message, a proposed
// change) says where. Every view is one string in WhatsApp's marks (format.ts).

import { ticketLabel } from '../../trackers/tracker.js';
import { decidedAt, proposalWaits, type DialogView, type HomeView, type MessageView, type PrivateView } from '../views.js';
import { fmtElapsed } from '../../format.js';
import { plural, shortRepo } from '../slack/blocks.js';
import { whatsappHomeBullets } from './whatsapphome.js';
import { markdownToWhatsApp, mentionsToText, mrkdwnToWhatsApp } from './format.js';

export type NameOf = (id: string) => string | undefined;

/** What the working message says it answers to: there are no buttons. */
export const LIVE_HINT = '_/steps — what I did so far · /cancel — stop_';

// What the asker wrote writes no markup of its own: WhatsApp's marks are taken out of it (a backtick becomes U+02CB,
// which looks like one), so a name cannot bold, strike or open a code span.
const esc = (s: string): string => s.replace(/`/g, '\u{2cb}').replace(/[*_~]/g, (c) => ({ '*': '∗', _: '＿', '~': '∼' })[c]!);
const code = (s: string) => `\`${esc(s)}\``;
const codes = (xs: readonly string[]) => (xs.length ? xs.map(code).join(', ') : '_none_');
const person = (id: string, nameOf?: NameOf) => `@${esc(nameOf?.(id) ?? (/^\d+$/.test(id) ? `+${id}` : id))}`;

function renderProposal(v: Extract<MessageView, { kind: 'proposal' }>, nameOf?: NameOf): string {
  const p = v.proposal;
  const head = { pending: '🛠 *Proposed change:*', applied: '✅ *Applied:*', dismissed: '🚫 *Dismissed:*', expired: '⌛ *Expired:*' }[v.state];
  const edits = p.edits.flatMap((e): string[] => {
    if ('plug' in e) return [`- plug ${code(e.plug)}`];
    if ('unplug' in e) return [`- unplug ${code(e.unplug)}`];
    if ('undo' in e) return ['project' in e ? `- undo the add of ${code(e.project)}` : `- undo the last change of ${code(p.project)}`];
    if ('add' in e) {
      const a = e.add;
      return [`- add ${code(a.slug)} ${a.organisation !== undefined ? `in the context of ${code(a.organisation)}` : 'as a local project'}`, `  repositories: ${codes(a.repos)}`, `  plugs in: ${codes(a.plug)}`];
    }
    const d = e.define;
    return [
      `- define ${code(d.name)} at ${d.address ? `${code(d.address)}${d.query ? ' (with a query, not shown)' : ''}` : '_no valid address_'}`,
      ...(d.headers.length ? [`  headers: ${codes(d.headers)}`] : []),
      ...(d.secrets.length ? [`  secrets, kept on ${code(p.node)}: ${d.secrets.map((s) => `${code(s.name)} ${s.set ? 'set' : '*not set*'}`).join(', ')}`] : []),
    ];
  });
  const asked = p.asker ? `Asked by ${person(p.asker, nameOf)}` : 'Asked in a session nobody owns';
  const outcome = v.state === 'expired' ? 'Expired after seven days — nothing was changed' : `${v.state === 'applied' ? 'Applied' : 'Dismissed'}${v.by ? ` by ${person(v.by, nameOf)}` : ''}`;
  // No buttons here: Apply and Dismiss are pressed where the node's operators see the card (the web chat's page Node).
  const foot = v.state === 'pending' ? `_${asked}. ${proposalWaits(p, code).join('')} Apply and Dismiss are on the node's page in the web chat._` : `_${asked} · ${outcome}${v.at ? `, ${decidedAt(v.at)}` : ''}${v.note ? ` — ${esc(v.note)}` : ''}_`;
  return [`${head} ${code(p.project)} on ${code(p.node)}`, edits.join('\n'), ...(p.tools ? [`Tools of ${code(p.project)}: ${codes(p.tools.before)} → ${codes(p.tools.after)}`] : []), foot].join('\n\n');
}

/** An agent's question: its options numbered, answered with the number (several: `1,3`; one per question: `2 1`). */
function renderQuestion(v: Extract<MessageView, { kind: 'question' }>): string {
  const lines = ['❓ *The agent needs your input*'];
  v.questions.forEach((q, qi) => {
    const set = v.picks.get(qi) ?? new Set<number>();
    lines.push('', `*${v.questions.length > 1 ? `${qi + 1}) ` : ''}${q.header ? `${q.header}: ` : ''}${q.question}*`);
    q.options.forEach((o, oi) => lines.push(`${set.has(oi) ? '✅' : `${oi + 1}.`} ${o.label}${o.description ? ` — ${o.description}` : ''}`));
  });
  if (v.done) return [...lines, '', '_Answered._'].join('\n');
  const how =
    v.questions.length > 1
      ? `Reply with one number per question, in order (\`2 1\`)${v.multi ? '; several for one question with commas (`1,3 2`)' : ''}.`
      : v.multi
        ? 'Reply with the numbers you pick (`1,3`).'
        : 'Reply with the number.';
  return [...lines, '', `_${how}_`].join('\n');
}

export function renderMessageView(v: MessageView, nameOf?: NameOf): string {
  switch (v.kind) {
    case 'status':
      return `⏳ ${mrkdwnToWhatsApp(mentionsToText(v.line || 'Working…', nameOf))}\n${LIVE_HINT}`;
    case 'text':
    case 'line':
      return mrkdwnToWhatsApp(mentionsToText(v.text, nameOf));
    case 'background':
      return `🌙 *Working in the background* — running for ${fmtElapsed(v.elapsedMs)}, longer than usual. I'll send the answer as a new message when it's done.\n${LIVE_HINT}`;
    case 'backgroundDone':
      return `${mrkdwnToWhatsApp(v.label)} · 🧭 ${plural(v.steps, 'step')} · ${fmtElapsed(v.elapsedMs)}`;
    case 'answer': {
      const t = v.opts?.trail;
      return `${markdownToWhatsApp(mentionsToText(v.markdown, nameOf))}${t && t.steps > 0 ? `\n\n_🧭 ${plural(t.steps, 'step')} · ${fmtElapsed(t.elapsedMs)}_` : ''}`;
    }
    case 'projectPicker':
      // Not sent in practice (every chat here is bound to its project), but a view the core may post.
      return `Which project? Start your message with its name: ${v.projects.map((p) => p.slug).join(', ')}.`;
    case 'heldAsk': {
      const what = v.held.kind === 'task' ? `a task for *${esc(v.held.target)}*` : `a reply to *${esc(v.held.target)}*`;
      const quoted = v.held.text.slice(0, 2500).split('\n').map((l) => `> ${l}`).join('\n');
      const head = v.state === 'pending' ? `✋ *Held:* ${what}` : v.state === 'sent' ? `✅ *Sent:* ${what}` : `🚫 *Dismissed:* ${what}`;
      const foot = v.state === 'pending' ? `_Held because ${v.held.why}. Send or Dismiss it from another chat of this node (the web chat or Slack)._` : `_${v.state === 'sent' ? 'Sent' : 'Dismissed'}${v.note ? ` — ${v.note}` : ''}_`;
      return `${head}\n\n${quoted}\n\n${foot}`;
    }
    case 'autofixNotice':
      return `🔧 *${shortRepo(v.watch.repo)}#${v.watch.number}* — ${v.notes.join('; ')}\nhttps://github.com/${v.watch.repo}/pull/${v.watch.number}\n_Reply with what to fix, and I'll work on it._`;
    case 'ticketHeader':
      return `🎫 *${ticketLabel(v.ticket)}* — ${v.ticket.summary}${v.extras ? ` · ${v.extras}` : ''}\n${v.url}`;
    case 'ticketCard':
      return `🎫 *${ticketLabel(v.ticket)}* — ${v.ticket.summary}\n${v.url}${v.flaggedBy ? `\n_flagged by ${v.flaggedBy}_` : ''}`;
    case 'question':
      return renderQuestion(v);
    case 'proposal':
      return renderProposal(v, nameOf);
  }
}

type RoutineLike = Extract<PrivateView, { kind: 'routines' }>['routines'][number];
function routineLine(r: RoutineLike): string {
  const last = r.lastRunAt ? ` · last ${r.lastRunAt.slice(0, 16).replace('T', ' ')}` : '';
  const p = r.prompt.length > 90 ? `${r.prompt.slice(0, 87)}…` : r.prompt;
  return `- ${r.enabled ? '🟢' : '⚪️'} *${r.id}*${r.kind === 'task' ? ' 🛠 task' : ''} — \`${r.spec}\` (${r.tz})${last}${r.lastOutcome === 'skipped' ? ' ⏭ skipped (nothing new)' : ''} — ${p}`;
}
const ROUTINES_MANAGE = '_Manage:_ `/routines run|off|on|rm <id>` (`run` = fire now) · `/routines all` for every project';

export function renderPrivateView(v: PrivateView): string {
  switch (v.kind) {
    case 'text':
      return mrkdwnToWhatsApp(v.text);
    case 'markdown':
      return `${v.title ? `*${v.title}*\n\n` : ''}${markdownToWhatsApp(v.markdown)}${v.note ? mrkdwnToWhatsApp(v.note) : ''}`;
    case 'statusReport': {
      const r = v.report;
      const rows = r.projects.map(
        (p) =>
          `- *${p.slug}* — ${p.state ?? 'not created'} · ${plural(p.repos, 'repo')} · ${plural(p.sessions, 'session')} (${p.active} active)` +
          `${p.openPRs === undefined ? '' : ` · ${plural(p.openPRs, 'open PR')}`}${p.jobs ? ` · routines: ${p.jobs} jobs` : ''}${p.sources ? `\n  sources: ${p.sources}` : ''}`,
      );
      const flags = [`sandboxes ${r.sandboxesOk ? '✅' : '⚠️'}`, `GitHub ${r.githubOk ? '✅' : '⚠️'}`, `${plural(r.turnsInFlight, 'turn')} in flight`];
      return `*CoachAven status*\n\n${rows.join('\n')}\n\n${flags.join(' · ')}${r.claudeQuota ? `\n\n${mrkdwnToWhatsApp(r.claudeQuota)}` : ''}`;
    }
    case 'access':
      return `*Access for ${v.project.slug}*\n\n- repos: ${v.project.repos.join(', ')}\n- tools: ${(v.project.mcp ?? []).map((m) => m.name).join(', ') || 'none'}`;
    case 'routines':
      return v.routines.length
        ? `*Scheduled jobs*\n\n${v.routines.map(routineLine).join('\n')}\n\n${ROUTINES_MANAGE}`
        : '_No scheduled jobs here._\n\nCreate one: `/schedule weekdays 9:00 | what to report`';
    case 'allRoutines':
      return `*All scheduled jobs*\n\n${v.groups.map((g) => `*${g.slug}*\n${g.routines.map(routineLine).join('\n') || '_none_'}`).join('\n\n')}\n\n${ROUTINES_MANAGE}`;
    case 'memoryIndex':
      return `*Memory — ${v.slug}*\n\n${markdownToWhatsApp(v.markdown)}${mrkdwnToWhatsApp(v.note)}${v.topics.length ? '\n\n_Open a topic with_ `/memory <topic>`' : ''}`;
    case 'sessionPanel': {
      const i = v.info;
      return (
        (i.note ? `${mrkdwnToWhatsApp(i.note)}\n\n` : '') +
        `⚙️ *Session — ${i.slug}*\n\n- repos: ${i.repos.join(', ')}\n- tools: ${i.mcp?.join(', ') || 'none'}\n- session: ${i.hasSession ? `since ${i.sessionSince ?? '?'}` : 'none yet'}\n` +
        (i.session ? `- session id: \`${esc(i.session.id)}\`\n- owner: ${i.session.owner !== undefined ? `\`${esc(i.session.owner)}\`` : 'nobody'}\n` : '') +
        `- turn: ${i.turnInFlight ? 'running' : 'idle'}\n- PR: ${i.prCreated ? 'created' : 'none'}` +
        (i.operator ? `\n\n🛠 *Operator* — ${mrkdwnToWhatsApp(i.operator.line)}` : '') +
        (i.hasSession ? '\n\n_/new starts the next message fresh._' : '')
      );
    }
  }
}

/** A dialog as a message: the trail and a ticket are read-outs; the feedback form has nothing to send (undefined). */
export function renderDialogView(v: DialogView): string | undefined {
  switch (v.kind) {
    case 'trail': {
      const t = v.trail;
      if (!t) return "🧭 _This turn's step-by-step trail is no longer available (I've been restarted since it ran)._";
      if (!t.steps.length) return '🧭 _No steps yet — still preparing._';
      let body = t.steps.map((s) => mrkdwnToWhatsApp(s)).join('\n');
      if (body.length > 3500) body = `…\n${body.slice(-3500)}`;
      return `🧭 *${plural(t.steps.length, 'step')} · ${fmtElapsed(t.elapsedMs)}${t.done ? '' : ' so far'}*\n\n${body}`;
    }
    case 'feedback':
      return undefined;
    case 'ticketLoading':
      return `⏳ Loading ${v.id}…`;
    case 'ticket':
      return `🎫 *${ticketLabel(v.issue)}* — ${v.issue.summary}\n${v.url}\n\n${markdownToWhatsApp(v.issue.description ?? '')}`;
    case 'ticketUnavailable':
      return `Could not load ${v.id}${v.url ? ` (${v.url})` : ''}.`;
  }
}

/** The Home: WhatsApp has no tab for it, so it is a message — the answer to `/home`. */
export function renderHomeView(v: HomeView): string {
  if (v.kind === 'onboarding' && v.empty) return "👋 I'm CoachAven. This node has no project yet. One of its operators adds the first.";
  if (v.kind === 'onboarding') return "👋 I'm CoachAven. No project is connected here yet — ask your operator.";
  const projects = v.projects.map((p) => `- *${p.slug}*`);
  const bullets = whatsappHomeBullets({ ...(v.messaging ? { messaging: true } : {}), ...(v.operatorControls ? { operatorControls: true } : {}), ...(v.rules ? { rules: true } : {}), ...(v.writes ? { writes: true } : {}), ...(v.organisations?.length ? { organisations: v.organisations } : {}) }).map(mrkdwnToWhatsApp);
  const op = v.operator
    ? `\n\n*🛠 Operator* — only operators see this\n${v.operator.note ? `${mrkdwnToWhatsApp(v.operator.note)}\n` : ''}${v.operator.projects.map((p) => `- ${mrkdwnToWhatsApp(p.line)}`).join('\n')}`
    : v.notice
      ? `\n\n${mrkdwnToWhatsApp(v.notice)}`
      : '';
  return `*CoachAven*\n\n*Projects*\n${projects.join('\n') || '_none_'}\n\n*How to use me*\n${bullets.join('\n')}${op}`;
}
