// The core's views as WhatsApp messages, pure (OpenSpec whatsapp-chat-driver). A WhatsApp message is text, or text
// with controls: up to three reply buttons (a title of 20 characters), or one list of up to ten rows (24 characters,
// a description of 72) behind a button. Controls are the same families the core handles for Slack, Teams and the web
// (`cancel_turn`, `show_trail`, `answer_q`, …) with the same values: a control's id is `<family>|<value>`, which the
// person's reply carries back (events.ts). A control whose id would pass the Cloud API's limit is left off.
//
// What WhatsApp cannot show is said in words: the dialogs become messages (a trail, a ticket), the feedback form is
// not offered (the 👎 alone is the verdict), a link is its address in the text.

import { ticketLabel } from '../../trackers/tracker.js';
import { decidedAt, proposalWaits, type DialogView, type HomeView, type MessageView, type PrivateView } from '../views.js';
import { fmtElapsed } from '../../format.js';
import { plural, shortRepo } from '../slack/blocks.js';
import { whatsappHomeBullets } from './whatsapphome.js';
import { clip, markdownToWhatsApp, mentionsToText, mrkdwnToWhatsApp } from './format.js';
import type { Tally } from '../../feedback.js';

export interface WaControl {
  id: string; // `<family>|<value>`
  title: string;
  description?: string; // list rows only
}
/** A message as the driver sends it: the text, then the controls as buttons (≤ 3) or as one list (≤ 10 rows). */
export interface WaMessage {
  text: string;
  controls?: WaControl[];
  /** The list's button, when the controls are more than three. */
  menu?: string;
}

export const MAX_BUTTONS = 3;
export const MAX_ROWS = 10;
/** A reply button's id holds 256 characters, a list row's 200: one limit for both keeps a control's fate simple. */
export const MAX_ID = 200;

export type NameOf = (id: string) => string | undefined;

/** A control's id, and the family and value it carries back. The value may hold `|`; the family never does. */
export const controlId = (family: string, value: string): string => `${family}|${value}`;
export function parseControl(id: string): { family: string; value: string } | undefined {
  const i = id.indexOf('|');
  return i > 0 ? { family: id.slice(0, i), value: id.slice(i + 1) } : undefined;
}

const ctl = (title: string, family: string, value: string, description?: string): WaControl => ({ id: controlId(family, value), title, ...(description ? { description } : {}) });

/** The controls a message can carry: too long an id is dropped, buttons past three become a list, rows past ten are cut. */
function withControls(text: string, controls: WaControl[], menu = 'Choose'): WaMessage {
  const ok = controls.filter((c) => c.id.length <= MAX_ID);
  if (!ok.length) return { text };
  if (ok.length <= MAX_BUTTONS) return { text, controls: ok.map((c) => ({ id: c.id, title: clip(c.title, 20) })) };
  return { text, menu: clip(menu, 20), controls: ok.slice(0, MAX_ROWS).map((c) => ({ id: c.id, title: clip(c.title, 24), ...(c.description ? { description: clip(c.description, 72) } : {}) })) };
}

const RATING_LABEL = { fb_good: '👍 Helped', fb_bad: '👎 Missed' } as const;
function ratingControls(rate: { turnId: string; slug: string; key: string }, tally: Tally = { good: 0, bad: 0 }): WaControl[] {
  const value = JSON.stringify({ t: rate.turnId, s: rate.slug, k: rate.key });
  const label = (id: keyof typeof RATING_LABEL, n: number) => (n > 0 ? `${RATING_LABEL[id]} · ${n}` : RATING_LABEL[id]);
  return [ctl(label('fb_good', tally.good), 'fb_good', value), ctl(label('fb_bad', tally.bad), 'fb_bad', value)];
}
const liveControls = (turnId: string): WaControl[] => [ctl('🧭 Show steps', 'show_trail', turnId), ctl('✖ Cancel', 'cancel_turn', turnId)];

/**
 * A finished answer. The controls are three at most, so they stay buttons under the text: ⚙️ Session and the two
 * ratings when the answer carries them; 🧭 Show steps only while there is room (the working message had it).
 */
export function renderAnswer(v: Extract<MessageView, { kind: 'answer' }>, tally?: Tally, nameOf?: NameOf): WaMessage {
  const o = v.opts ?? {};
  const steps = o.trail && o.trail.steps > 0 ? o.trail : undefined;
  const controls: WaControl[] = [
    ...(o.followUp ? [ctl('⚙️ Session', 'session_panel', JSON.stringify({ key: o.followUp.key, channel: o.followUp.channel, threadTs: o.followUp.threadTs }))] : []),
    ...(o.rate ? ratingControls(o.rate, tally) : []),
  ];
  if (steps && controls.length < MAX_BUTTONS) controls.unshift(ctl('🧭 Show steps', 'show_trail', steps.turnId));
  const foot = steps ? `\n\n_🧭 ${plural(steps.steps, 'step')} · ${fmtElapsed(steps.elapsedMs)}_` : '';
  return withControls(`${markdownToWhatsApp(mentionsToText(v.markdown, nameOf))}${foot}`, controls);
}

const HEAD: Record<Extract<MessageView, { kind: 'proposal' }>['state'], string> = { pending: '🛠 *Proposed change:*', applied: '✅ *Applied:*', dismissed: '🚫 *Dismissed:*', expired: '⌛ *Expired:*' };
// What the asker wrote writes no markup of its own: WhatsApp's marks are taken out of it (a backtick becomes U+02CB,
// which looks like one), so a name cannot bold, strike or open a code span on the card.
const esc = (s: string): string => s.replace(/`/g, '\u{2cb}').replace(/[*_~]/g, (c) => ({ '*': '∗', _: '＿', '~': '∼' })[c]!);
const code = (s: string) => `\`${esc(s)}\``;
const codes = (xs: readonly string[]) => (xs.length ? xs.map(code).join(', ') : '_none_');

function renderProposal(v: Extract<MessageView, { kind: 'proposal' }>, nameOf?: NameOf): WaMessage {
  const p = v.proposal;
  const person = (id: string) => `@${esc(nameOf?.(id) ?? (/^\d+$/.test(id) ? `+${id}` : id))}`;
  const edits = p.edits.flatMap((e): string[] => {
    if ('plug' in e) return [`- plug ${code(e.plug)}`];
    if ('unplug' in e) return [`- unplug ${code(e.unplug)}`];
    if ('undo' in e) return ['project' in e ? `- undo the add of ${code(e.project)}` : `- undo the last change of ${code(p.project)}`];
    if ('add' in e) {
      const a = e.add;
      return [`- add ${code(a.slug)} ${a.organisation !== undefined ? `in the context of ${code(a.organisation)}` : 'as a local project'}`, `  repositories: ${codes(a.repos)}`, `  plugs in: ${codes(a.plug)}`];
    }
    const d = e.define;
    const unset = d.secrets.filter((s) => !s.set);
    return [
      `- define ${code(d.name)} at ${d.address ? `${code(d.address)}${d.query ? ' (with a query, not shown)' : ''}` : '_no valid address_'}`,
      ...(d.headers.length ? [`  headers: ${codes(d.headers)}`] : []),
      ...(d.secrets.length
        ? [`  secrets, kept on ${code(p.node)}: ${d.secrets.map((s) => `${code(s.name)} ${s.set ? 'set' : '*not set*'}`).join(', ')}${unset.length ? ` — ${unset.map((s) => code(`aven secret set ${d.name} ${s.name}`)).join(', ')} there` : ''}`]
        : []),
    ];
  });
  const asked = p.asker ? `Asked by ${person(p.asker)}` : 'Asked in a session nobody owns';
  const outcome = v.state === 'expired' ? 'Expired after seven days — nothing was changed' : `${v.state === 'applied' ? 'Applied' : 'Dismissed'}${v.by ? ` by ${person(v.by)}` : ''}`;
  const foot = v.state === 'pending' ? `_${asked}. ${proposalWaits(p, code).join('')}_` : `_${asked} · ${outcome}${v.at ? `, ${decidedAt(v.at)}` : ''}${v.note ? ` — ${esc(v.note)}` : ''}_`;
  const text = [`${HEAD[v.state]} ${code(p.project)} on ${code(p.node)}`, edits.join('\n'), ...(p.tools ? [`Tools of ${code(p.project)}: ${codes(p.tools.before)} → ${codes(p.tools.after)}`] : []), foot].join('\n\n');
  return withControls(text, v.state === 'pending' ? [ctl('Apply', 'proposal_apply', p.id), ctl('Dismiss', 'proposal_dismiss', p.id)] : []);
}

/**
 * An agent's question. Its options are written out in the text, numbered, and each one is a control: buttons while
 * they are three at most, else a list of ten (a multi-choice one ends with Submit). A pick re-renders the question
 * with ✅ on what is chosen.
 */
function renderQuestion(v: Extract<MessageView, { kind: 'question' }>): WaMessage {
  if (v.done) return { text: '✅ Answered' };
  const lines = [`❓ *The agent needs your input*${v.multi ? ' _(pick one or more, then Submit)_' : ''}`];
  const controls: WaControl[] = [];
  v.questions.forEach((q, qi) => {
    const set = v.picks.get(qi) ?? new Set<number>();
    lines.push(`*${q.header ? `${q.header}: ` : ''}${q.question}*`);
    q.options.forEach((o, oi) => {
      lines.push(`${set.has(oi) ? '✅' : `${oi + 1}.`} ${o.label}${o.description ? ` — ${o.description}` : ''}`);
      controls.push(ctl(`${set.has(oi) ? '✅ ' : ''}${o.label}`, 'answer_q', JSON.stringify({ qid: v.qid, qi, oi }), v.questions.length > 1 ? q.header || q.question : o.description));
    });
  });
  if (v.multi) controls.unshift(ctl('Submit', 'submit_q', v.qid)); // first: a list keeps ten rows
  return withControls(lines.join('\n'), controls, 'Answer');
}

export function renderMessageView(v: MessageView, nameOf?: NameOf): WaMessage {
  switch (v.kind) {
    case 'status':
      return withControls(`⏳ ${mrkdwnToWhatsApp(mentionsToText(v.line || 'Working…', nameOf))}`, liveControls(v.turnId));
    case 'text':
    case 'line':
      return { text: mrkdwnToWhatsApp(mentionsToText(v.text, nameOf)) };
    case 'background':
      return withControls(
        `🌙 *Working in the background* — running for ${fmtElapsed(v.elapsedMs)}, longer than usual.\n\nI'll send the answer as a new message when it's done. *🧭 Show steps* stays live; *✖ Cancel* stops me.`,
        liveControls(v.turnId),
      );
    case 'backgroundDone':
      return { text: `${mrkdwnToWhatsApp(v.label)}\n\n🧭 ${plural(v.steps, 'step')} · ${fmtElapsed(v.elapsedMs)}` };
    case 'answer':
      return renderAnswer(v, undefined, nameOf);
    case 'projectPicker': {
      const more = v.projects.length > MAX_ROWS ? `\n\n_Or start your message with the project's slug: ${v.projects.map((p) => p.slug).join(', ')}._` : '';
      return withControls(`Which project should I work on?${more}`, v.projects.map((p) => ctl(p.slug, 'dm_pick_project', `${v.pid}:${p.slug}`, p.repos.join(', '))), 'Projects');
    }
    case 'heldAsk': {
      const what = v.held.kind === 'task' ? `a task for *${esc(v.held.target)}*` : `a reply to *${esc(v.held.target)}*`;
      const quoted = v.held.text.slice(0, 2500).split('\n').map((l) => `> ${l}`).join('\n');
      const head = v.state === 'pending' ? `✋ *Held for your Send:* ${what}` : v.state === 'sent' ? `✅ *Sent:* ${what}` : `🚫 *Dismissed:* ${what}`;
      const foot = v.state === 'pending' ? `_Held because ${v.held.why}. Anyone who may drive this conversation can send it._` : `_${v.state === 'sent' ? 'Sent' : 'Dismissed'}${v.note ? ` — ${v.note}` : ''}_`;
      return withControls(`${head}\n\n${quoted}\n\n${foot}`, v.state === 'pending' ? [ctl('Send', 'held_send', v.held.id), ctl('Dismiss', 'held_dismiss', v.held.id)] : []);
    }
    case 'autofixNotice':
      return withControls(`🔧 *${shortRepo(v.watch.repo)}#${v.watch.number}* — ${v.notes.join('; ')}\nhttps://github.com/${v.watch.repo}/pull/${v.watch.number}`, [
        ctl('🔧 Fix it', 'autofix_apply', JSON.stringify({ slug: v.watch.slug, repo: v.watch.repo, number: v.watch.number, channel: v.watch.channel })),
      ]);
    case 'ticketHeader':
      return { text: `🎫 *${ticketLabel(v.ticket)}* — ${v.ticket.summary}${v.extras ? ` · ${v.extras}` : ''}\n${v.url}` };
    case 'ticketCard':
      return withControls(`🎫 *${ticketLabel(v.ticket)}* — ${v.ticket.summary}\n${v.url}${v.flaggedBy ? `\n_flagged by ${v.flaggedBy}_` : ''}`, [ctl('🔍 Full ticket', 'ticket_modal', v.ticket.id)]);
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

export function renderPrivateView(v: PrivateView): WaMessage {
  switch (v.kind) {
    case 'text':
      return { text: mrkdwnToWhatsApp(v.text) };
    case 'markdown':
      return { text: `${v.title ? `*${v.title}*\n\n` : ''}${markdownToWhatsApp(v.markdown)}${v.note ? mrkdwnToWhatsApp(v.note) : ''}` };
    case 'statusReport': {
      const r = v.report;
      const rows = r.projects.map(
        (p) =>
          `- *${p.slug}* — ${p.state ?? 'not created'} · ${plural(p.repos, 'repo')} · ${plural(p.sessions, 'session')} (${p.active} active)` +
          `${p.openPRs === undefined ? '' : ` · ${plural(p.openPRs, 'open PR')}`}${p.jobs ? ` · routines: ${p.jobs} jobs` : ''}${p.sources ? `\n  sources: ${p.sources}` : ''}`,
      );
      const flags = [`sandboxes ${r.sandboxesOk ? '✅' : '⚠️'}`, `GitHub ${r.githubOk ? '✅' : '⚠️'}`, `${plural(r.turnsInFlight, 'turn')} in flight`];
      return { text: `*CoachAven status*\n\n${rows.join('\n')}\n\n${flags.join(' · ')}${r.claudeQuota ? `\n\n${mrkdwnToWhatsApp(r.claudeQuota)}` : ''}` };
    }
    case 'access':
      return { text: `*Access for ${v.project.slug}*\n\n- repos: ${v.project.repos.join(', ')}\n- tools: ${(v.project.mcp ?? []).map((m) => m.name).join(', ') || 'none'}` };
    case 'routines':
      return {
        text: v.routines.length
          ? `*Scheduled jobs*\n\n${v.routines.map(routineLine).join('\n')}\n\n${ROUTINES_MANAGE}`
          : '_No scheduled jobs for this project._\n\nCreate one: `/schedule weekdays 9:00 | one-line status on open PRs and active threads`',
      };
    case 'allRoutines':
      return { text: `*All scheduled jobs*\n\n${v.groups.map((g) => `*${g.slug}*\n${g.routines.map(routineLine).join('\n') || '_none_'}`).join('\n\n')}\n\n${ROUTINES_MANAGE}` };
    case 'memoryIndex':
      return withControls(`*Memory — ${v.slug}*\n\n${markdownToWhatsApp(v.markdown)}${mrkdwnToWhatsApp(v.note)}`, v.topics.map((t) => ctl(t.title || t.file, 'mem_open', JSON.stringify({ s: v.slug, f: t.file }))), 'Topics');
    case 'sessionPanel': {
      const i = v.info;
      const lines =
        (i.note ? `${mrkdwnToWhatsApp(i.note)}\n\n` : '') +
        `⚙️ *Session — ${i.slug}*\n\n- repos: ${i.repos.join(', ')}\n- tools: ${i.mcp?.join(', ') || 'none'}\n- session: ${i.hasSession ? `since ${i.sessionSince ?? '?'}` : 'none yet'}\n` +
        (i.session ? `- session id: \`${esc(i.session.id)}\`\n- owner: ${i.session.owner !== undefined ? `\`${esc(i.session.owner)}\`` : 'nobody'}\n` : '') +
        `- turn: ${i.turnInFlight ? 'running' : 'idle'}\n- PR: ${i.prCreated ? 'created' : 'none'}` +
        (i.operator ? `\n\n🛠 *Operator* — ${mrkdwnToWhatsApp(i.operator.line)}\n_Change with \`/model\`, \`/effort\`, \`/grant\`._` : '');
      return withControls(lines, i.hasSession ? [ctl('🔄 Restart session', 'session_restart', v.value)] : []);
    }
  }
}

/**
 * A dialog as a message: WhatsApp has no dialogs. The trail and the ticket are read-outs and arrive as messages; the
 * feedback form has nothing to send (undefined): the 👎 itself is the verdict, as on a surface without dialogs.
 */
export function renderDialogView(v: DialogView): WaMessage | undefined {
  switch (v.kind) {
    case 'trail': {
      const t = v.trail;
      if (!t) return { text: "🧭 _This turn's step-by-step trail is no longer available (I've been restarted since it ran)._" };
      if (!t.steps.length) return { text: '🧭 _No steps yet — still preparing._' };
      let body = t.steps.map((s) => mrkdwnToWhatsApp(s)).join('\n');
      if (body.length > 3500) body = `…\n${body.slice(-3500)}`;
      return { text: `🧭 *${plural(t.steps.length, 'step')} · ${fmtElapsed(t.elapsedMs)}${t.done ? '' : ' so far'}*\n\n${body}${t.done ? '' : '\n\n_⏳ Still running — press Show steps again to catch up._'}` };
    }
    case 'feedback':
      return undefined;
    case 'ticketLoading':
      return { text: `⏳ Loading ${v.id}…` };
    case 'ticket':
      return { text: `🎫 *${ticketLabel(v.issue)}* — ${v.issue.summary}\n${v.url}\n\n${markdownToWhatsApp(v.issue.description ?? '')}` };
    case 'ticketUnavailable':
      return { text: `Could not load ${v.id}${v.url ? ` (${v.url})` : ''}.` };
  }
}

/** The Home: WhatsApp has no tab for it, so it is a message — the answer to `/home` and to a first message. */
export function renderHomeView(v: HomeView): WaMessage {
  if (v.kind === 'onboarding' && v.empty) return { text: "👋 I'm CoachAven. This node has no project yet. One of its operators adds the first: `/add project:<slug> repo:<owner>/<name>`." };
  if (v.kind === 'onboarding') return { text: "👋 I'm CoachAven. This installation serves no projects yet — ask your operator." };
  const projects = v.projects.map((p) => `- *${p.slug}* — ${p.repos.map(shortRepo).join(', ')}`);
  const bullets = whatsappHomeBullets({ ...(v.messaging ? { messaging: true } : {}), ...(v.operatorControls ? { operatorControls: true } : {}), ...(v.rules ? { rules: true } : {}), ...(v.writes ? { writes: true } : {}), ...(v.organisations?.length ? { organisations: v.organisations } : {}) }).map(mrkdwnToWhatsApp);
  const op = v.operator
    ? `\n\n*🛠 Operator* — only operators see this\n${v.operator.note ? `${mrkdwnToWhatsApp(v.operator.note)}\n` : ''}Operators: ${v.operator.operators.map(mrkdwnToWhatsApp).join(', ') || '_none_'}\n${v.operator.projects.map((p) => `- ${mrkdwnToWhatsApp(p.line)}`).join('\n')}`
    : v.notice
      ? `\n\n${mrkdwnToWhatsApp(v.notice)}`
      : '';
  return { text: `*CoachAven — your coding agent*\n\n*Projects*\n${projects.join('\n') || '_none_'}\n\n*How to use me*\n${bullets.join('\n')}${op}` };
}
