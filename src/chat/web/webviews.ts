// The core's views as HTML fragments, pure (OpenSpec web-chat-driver, design D1/D4). The web driver owns
// the page, so every view renders natively: controls are buttons the client script posts back as the
// same action families the core handles for Slack and Teams (`cancel_turn`, `show_trail`, `answer_q`, …)
// with the same values, dialogs are forms with the same field names, private replies are ordinary
// fragments the server shows to one person. Every piece of text goes through webformat.ts: agent
// markdown and the core's mrkdwn become safe HTML, everything else is escaped by the `h` template.
//
// Golden-tested: src/chat/web/webviews.test.ts pins every kind (src/fixtures/chat/web/views.json).

import { ticketLabel } from '../../trackers/tracker.js';
import { decidedAt, proposalWaits, type DialogView, type HomeView, type MessageView, type PrivateView } from '../views.js';
import type { OrgDialog } from '../../org/webjoin.js';
import type { ProjectConfig } from '../../projects.js';
import { fmtElapsed, prUrls } from '../../format.js';
import { plural, shortRepo } from '../slack/blocks.js';
import { webHomeBullets } from './webhome.js';
import { BAD_REASONS, type Tally } from '../../feedback.js';
import { COPY_BUTTON, Html, h, markdownToHtml, mentionsToText, mrkdwnToHtml, plainText, raw } from './webformat.js';

export type NameOf = (id: string) => string | undefined;

export interface RenderCtx {
  nameOf?: NameOf;
  tally?: Tally; // the rating count of an answer, when the store has one
}

/** A rendered message: the fragment, and one line of text for notifications and thread cards. */
export interface Rendered {
  html: Html;
  text: string;
}

const btn = (label: string, action: string, value: string, cls = ''): Html =>
  h`<button type="button" class="btn${cls ? ` ${cls}` : ''}" data-action="${action}" data-value="${value}">${label}</button>`;
const link = (label: string, url: string): Html => h`<a class="btn" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
// A card with content takes the copy icon of the code blocks (webformat.ts, COPY_BUTTON) and copies as its text shows;
// the background notice has nothing worth taking and goes without.
const COPY = raw(COPY_BUTTON);
const actions = (items: Html[]): Html => (items.length ? h`<div class="actions">${items}</div>` : raw(''));
const md = (s: string, c?: RenderCtx): Html => markdownToHtml(s, c?.nameOf);
const mk = (s: string, c?: RenderCtx): Html => mrkdwnToHtml(s, c?.nameOf);

// The two rating buttons; with a tally the labels carry the per-turn count ("👍 Helped · 2"), which IS
// the click's confirmation (the message is re-rendered with it — refreshRating).
export function ratingButtons(rate: { turnId: string; slug: string; key: string }, tally: Tally = { good: 0, bad: 0 }): Html[] {
  const value = JSON.stringify({ t: rate.turnId, s: rate.slug, k: rate.key });
  const label = (base: string, n: number) => (n > 0 ? `${base} · ${n}` : base);
  return [btn(label('👍 Helped', tally.good), 'fb_good', value, 'rate'), btn(label('👎 Missed', tally.bad), 'fb_bad', value, 'rate')];
}

const liveActions = (turnId: string): Html => actions([btn('🧭 Show steps', 'show_trail', turnId), btn('✖ Cancel', 'cancel_turn', turnId, 'danger')]);

export function renderMessageView(v: MessageView, c: RenderCtx = {}): Rendered {
  switch (v.kind) {
    case 'status':
      return {
        html: h`<div class="status${v.queued ? ' queued' : ''}"><span class="spinner" aria-hidden="true"></span><div class="status-line">${mk(v.line || '…', c)}</div></div>${liveActions(v.turnId)}`,
        text: plainText(v.notify || v.line),
      };
    case 'text':
      return { html: h`<div class="text">${mk(v.text, c)}</div>`, text: plainText(v.text) };
    case 'line':
      return { html: h`<div class="line">${mk(v.text, c)}</div>`, text: plainText(v.text) };
    case 'background':
      return {
        html: h`<div class="card background"><p>🌙 <strong>Working in the background</strong> — running for ${fmtElapsed(v.elapsedMs)}, longer than usual.</p><p>I'll post the answer here as a new message when it's done. <strong>🧭 Show steps</strong> stays live; <strong>✖ Cancel</strong> stops me.</p></div>${liveActions(v.turnId)}`,
        text: 'Working in the background',
      };
    case 'backgroundDone':
      return { html: h`<div class="text">${mk(v.label, c)}<p class="meta">🧭 ${plural(v.steps, 'step')} · ${fmtElapsed(v.elapsedMs)}</p></div>`, text: plainText(v.label) };
    case 'answer':
      return { html: answerHtml(v, c), text: plainText(v.markdown) };
    case 'projectPicker':
      return {
        html: h`<p>Which project should I work on? <em>(this conversation isn't tied to a room)</em></p>${actions(v.projects.slice(0, 20).map((p: ProjectConfig) => btn(p.slug, 'dm_pick_project', `${v.pid}:${p.slug}`)))}`,
        text: 'Which project should I work on?',
      };
    case 'heldAsk': {
      // agent-messaging D9: the held message with Send / Dismiss while pending (the same action ids everywhere).
      const what = v.held.kind === 'task' ? h`a task for <strong>${v.held.target}</strong>` : h`a reply to <strong>${v.held.target}</strong>`;
      const head = v.state === 'pending' ? h`✋ <strong>Held for your Send:</strong> ${what}` : v.state === 'sent' ? h`✅ <strong>Sent:</strong> ${what}` : h`🚫 <strong>Dismissed:</strong> ${what}`;
      const foot = v.state === 'pending' ? h`Held because ${v.held.why}. Anyone who may drive this thread can send it.` : h`${v.state === 'sent' ? 'Sent' : 'Dismissed'}${v.note ? ` — ${v.note}` : ''}`;
      return {
        html: h`<div class="card held">${COPY}<p>${head}</p><blockquote>${v.held.text.slice(0, 2500)}</blockquote><p class="meta">${foot}</p></div>${v.state === 'pending' ? actions([btn('Send', 'held_send', v.held.id, 'primary'), btn('Dismiss', 'held_dismiss', v.held.id)]) : raw('')}`,
        text: `Held: ${v.held.kind} for ${v.held.target}`,
      };
    }
    case 'autofixNotice':
      return {
        html: h`<p>🔧 <strong>${shortRepo(v.watch.repo)}#${v.watch.number}</strong> — ${v.notes.join('; ')} <a href="https://github.com/${v.watch.repo}/pull/${v.watch.number}" target="_blank" rel="noopener noreferrer">View PR</a></p>${actions([btn('🔧 Fix it', 'autofix_apply', JSON.stringify({ slug: v.watch.slug, repo: v.watch.repo, number: v.watch.number, channel: v.watch.channel }), 'primary')])}`,
        text: `${shortRepo(v.watch.repo)}#${v.watch.number}: ${v.notes.join('; ')}`,
      };
    case 'ticketHeader':
      return { html: h`<p class="ticket-head">🎫 <a href="${v.url}" target="_blank" rel="noopener noreferrer">${ticketLabel(v.ticket)}</a> — ${v.ticket.summary}${v.extras ? h` <span class="meta">· ${v.extras}</span>` : ''}</p>`, text: `${ticketLabel(v.ticket)} — ${v.ticket.summary}` };
    case 'ticketCard': {
      const t = v.ticket;
      const meta = [t.reporter ? `👤 ${t.reporter}` : '', t.createdAt ? `created ${t.createdAt.slice(0, 10)}` : '', v.flaggedBy ? `🏷 flagged by ${v.flaggedBy}` : '', ...t.fields.map((f) => `${f.name}: ${f.value}`)].filter(Boolean);
      return {
        html: h`<div class="card ticket">${COPY}<p>🎫 <strong><a href="${v.url}" target="_blank" rel="noopener noreferrer">${ticketLabel(t)}</a></strong> — ${t.summary}</p><div class="md">${md(t.description.trim().slice(0, 1500) || '_(no description)_', c)}</div>${meta.length ? h`<p class="meta">${meta.join('  ·  ')}</p>` : ''}${t.links.length ? h`<ul class="links">${t.links.map((l) => h`<li>🔗 ${l.type} <strong>${l.id}</strong> — ${l.summary}${l.resolved ? ' (resolved)' : ''}</li>`)}</ul>` : ''}${v.attachmentNames.length ? h`<p class="meta">📎 ${v.attachmentNames.join(', ')}</p>` : ''}</div>${actions([btn('🔍 Full ticket', 'ticket_modal', t.id)])}`,
        text: `${ticketLabel(t)} — ${t.summary}`,
      };
    }
    case 'question':
      return renderQuestion(v);
    case 'proposal':
      return renderProposal(v, c);
  }
}

// A change of the configuration held for a person's Apply (chat-write-path D8), with the same action ids and value
// everywhere. A definition shows its address without the query, its headers' names and its secrets marked set or
// not, never a value. `h` escapes the HTML; the view already showed newlines and bidi controls as text (shownText).
const PROPOSAL_HEAD = { pending: '🛠 Proposed change', applied: '✅ Applied', dismissed: '🚫 Dismissed', expired: '⌛ Expired' } as const;
function renderProposal(v: Extract<MessageView, { kind: 'proposal' }>, c: RenderCtx): Rendered {
  const p = v.proposal;
  const code = (s: string): Html => h`<code>${s}</code>`;
  const codes = (xs: readonly string[]): Html => (xs.length ? h`${xs.map((x, n) => (n ? h`, ${code(x)}` : code(x)))}` : h`<em>none</em>`);
  const person = (id: string): string => mentionsToText(`<@${id}>`, c.nameOf);
  const edits = p.edits.map((e) => {
    if ('plug' in e) return h`<li>plug ${code(e.plug)}</li>`;
    if ('unplug' in e) return h`<li>unplug ${code(e.unplug)}</li>`;
    if ('undo' in e) return 'project' in e ? h`<li>undo the add of ${code(e.project)}</li>` : h`<li>undo the last change of ${code(p.project)}</li>`;
    if ('add' in e) {
      const a = e.add;
      return h`<li>add ${code(a.slug)} ${a.organisation !== undefined ? h`in the context of ${code(a.organisation)}` : 'as a local project'}<ul><li>repositories: ${codes(a.repos)}</li><li>plugs in: ${codes(a.plug)}</li></ul></li>`;
    }
    const d = e.define;
    const unset = d.secrets.filter((s) => !s.set);
    const secrets = d.secrets.map((s, n) => h`${n ? ', ' : ''}${code(s.name)} ${s.set ? 'set' : h`<strong>not set</strong>`}`);
    const how = unset.length ? h` — ${unset.map((s, n) => h`${n ? ', ' : ''}${code(`aven secret set ${d.name} ${s.name}`)}`)} there` : '';
    return h`<li>define ${code(d.name)} at ${d.address ? h`${code(d.address)}${d.query ? ' (with a query, not shown)' : ''}` : h`<em>no valid address</em>`}${d.headers.length || d.secrets.length ? h`<ul>${d.headers.length ? h`<li>headers: ${codes(d.headers)}</li>` : ''}${d.secrets.length ? h`<li>secrets, kept on ${code(p.node)}: ${secrets}${how}</li>` : ''}</ul>` : ''}</li>`;
  });
  const asked = p.asker ? `Asked by ${person(p.asker)}` : 'Asked in a session nobody owns';
  const outcome = v.state === 'expired' ? 'Expired after seven days — nothing was changed' : `${v.state === 'applied' ? 'Applied' : 'Dismissed'}${v.by ? ` by ${person(v.by)}` : ''}`;
  const foot = v.state === 'pending' ? h`${asked}. ${proposalWaits(p, code)}` : `${asked} · ${outcome}${v.at ? `, ${decidedAt(v.at)}` : ''}${v.note ? ` — ${v.note}` : ''}`;
  return {
    html: h`<div class="card proposal">${COPY}<p>${PROPOSAL_HEAD[v.state]}: ${code(p.project)} on ${code(p.node)}</p><ul class="edits">${edits}</ul>${p.tools ? h`<p>Tools of ${code(p.project)}: ${codes(p.tools.before)} → ${codes(p.tools.after)}</p>` : ''}<p class="meta">${foot}</p></div>${v.state === 'pending' ? actions([btn('Apply', 'proposal_apply', p.id, 'primary'), btn('Dismiss', 'proposal_dismiss', p.id)]) : raw('')}`,
    text: `${PROPOSAL_HEAD[v.state]}: ${p.project} on ${p.node}`,
  };
}

function answerHtml(v: Extract<MessageView, { kind: 'answer' }>, c: RenderCtx): Html {
  const o = v.opts ?? {};
  const items: Html[] = [];
  const prs = prUrls(v.markdown);
  for (const url of prs.slice(0, 5)) items.push(link(prs.length === 1 ? '🔗 View PR' : `🔗 PR #${url.split('/').pop()}`, url));
  if (o.trail && o.trail.steps > 0) items.push(btn('🧭 Show steps', 'show_trail', o.trail.turnId));
  if (o.followUp) items.push(btn('⚙️ Session', 'session_panel', JSON.stringify({ key: o.followUp.key, channel: o.followUp.channel, threadTs: o.followUp.threadTs })));
  if (o.rate) items.push(...ratingButtons(o.rate, c.tally));
  const meta = o.trail && o.trail.steps > 0 ? h`<p class="meta">🧭 ${plural(o.trail.steps, 'step')} · ${fmtElapsed(o.trail.elapsedMs)}</p>` : raw('');
  return h`<div class="answer md">${md(v.markdown, c)}</div>${meta}${actions(items)}`;
}

function renderQuestion(v: Extract<MessageView, { kind: 'question' }>): Rendered {
  // Answered: the questions stay with every option shown and the picked ones marked, buttons gone (as Slack's
  // `questionBlocks`) — a bare "Answered" left nobody able to tell later what was asked and what was chosen.
  if (v.done) {
    const blocks = v.questions.map((q, qi) => {
      const set = v.picks.get(qi) ?? new Set<number>();
      return h`<div class="question"><p><strong>${q.header ? `${q.header}: ` : ''}${q.question}</strong></p><ul class="options">${q.options.map((o, oi) => h`<li>${set.has(oi) ? '✅' : '•'} ${set.has(oi) ? h`<strong>${o.label}</strong>` : o.label}${o.description ? h` <span class="meta">— ${o.description}</span>` : ''}</li>`)}</ul></div>`;
    });
    const chosen = v.questions.map((q, qi) => q.options.filter((_, oi) => v.picks.get(qi)?.has(oi)).map((o) => o.label).join(', ')).filter(Boolean).join('; ');
    return { html: h`<div class="card ask">${COPY}<p>✅ <strong>Answered</strong></p>${blocks}</div>`, text: chosen ? `Answered: ${plainText(chosen, 100)}` : 'Answered' };
  }
  const blocks = v.questions.map((q, qi) => {
    const set = v.picks.get(qi) ?? new Set<number>();
    const shown = q.options.slice(0, 6);
    return h`<div class="question"><p><strong>${q.header ? `${q.header}: ` : ''}${q.question}</strong></p><ul class="options">${shown.map((o, oi) => h`<li>${btn(`${set.has(oi) ? '✅ ' : ''}${o.label.slice(0, 60)}`, 'answer_q', JSON.stringify({ qid: v.qid, qi, oi }), set.has(oi) ? 'picked' : '')}${o.description ? h` <span class="meta">— ${o.description}</span>` : ''}</li>`)}</ul></div>`;
  });
  return {
    html: h`<div class="card ask">${COPY}<p>❓ <strong>The agent needs your input</strong>${v.multi ? h` <em>(pick one or more, then Submit)</em>` : ''}</p>${blocks}</div>${v.multi ? actions([btn('Submit', 'submit_q', JSON.stringify({ qid: v.qid }), 'primary')]) : raw('')}`,
    text: `The agent needs your input: ${plainText(v.questions[0]?.question ?? '', 100)}`,
  };
}

// ── private replies ───────────────────────────────────────────────────────────────────────────────

type RoutineLike = Extract<PrivateView, { kind: 'routines' }>['routines'][number];
// One row per scheduled job, in the Slack list's vocabulary (`routineListBlocks`): the dot is the enabled
// state, a task is tagged.
function routineRow(r: RoutineLike): Html {
  const dot = r.enabled ? '🟢' : '⚪️';
  const last = r.lastRunAt ? ` · last ${r.lastRunAt.slice(0, 16).replace('T', ' ')}` : '';
  const p = r.prompt.length > 90 ? `${r.prompt.slice(0, 87)}…` : r.prompt;
  const tag = r.kind === 'task' ? ' 🛠 task' : '';
  const skipped = r.lastOutcome === 'skipped' ? ' ⏭ skipped (nothing new)' : '';
  return h`<li>${dot} <strong>${r.id}</strong>${tag} — <code>${r.spec}</code> (${r.tz})${last}${skipped} — ${p}</li>`;
}
const ROUTINES_MANAGE = h`<p class="meta"><em>Manage:</em> <code>/routines run|off|on|rm &lt;id&gt;</code> (<code>run</code> = fire now) · <code>/routines all</code> for every project</p>`;

export function renderPrivateView(v: PrivateView, c: RenderCtx = {}): Rendered {
  switch (v.kind) {
    case 'text':
      return { html: h`<div class="text">${mk(v.text, c)}</div>`, text: plainText(v.text) };
    case 'markdown':
      return { html: h`${v.title ? h`<p><strong>${v.title}</strong></p>` : ''}<div class="md">${md(v.markdown, c)}</div>${v.note ? h`<div class="meta">${mk(v.note, c)}</div>` : ''}`, text: plainText(v.title ?? v.markdown) };
    case 'statusReport': {
      const r = v.report;
      const rows = r.projects.map(
        (p) =>
          h`<li><strong>${p.slug}</strong> — ${p.state ?? 'not created'} · ${plural(p.repos, 'repo')} · ${plural(p.sessions, 'session')} (${p.active} active)${p.openPRs === undefined ? '' : ` · ${plural(p.openPRs, 'open PR')}`}${p.jobs ? ` · routines: ${p.jobs} jobs` : ''}${p.sources ? h`<br><span class="meta">sources: ${p.sources}</span>` : ''}</li>`,
      );
      const flags = [`sandboxes ${r.sandboxesOk ? '✅' : '⚠️'}`, `GitHub ${r.githubOk ? '✅' : '⚠️'}`, `${plural(r.turnsInFlight, 'turn')} in flight`];
      return { html: h`<p><strong>CoachAven status</strong></p><ul>${rows}</ul><p class="meta">${flags.join(' · ')}</p>${r.claudeQuota ? h`<div class="meta">${mk(r.claudeQuota, c)}</div>` : ''}`, text: 'CoachAven status' };
    }
    case 'access':
      return {
        html: h`<p><strong>Access for ${v.project.slug}</strong></p><ul><li>repos: ${v.project.repos.join(', ')}</li><li>tools: ${(v.project.mcp ?? []).map((m) => m.name).join(', ') || 'none'}</li></ul>`,
        text: `Access for ${v.project.slug}`,
      };
    case 'routines':
      return {
        html: v.routines.length
          ? h`<p><strong>Scheduled jobs</strong></p><ul class="routines">${v.routines.map(routineRow)}</ul>${ROUTINES_MANAGE}`
          : h`<p><em>No scheduled jobs in this room.</em></p><p>Create one: <code>/schedule weekdays 9:00 | one-line status on open PRs and active threads</code></p>`,
        text: 'Scheduled jobs',
      };
    case 'allRoutines':
      return {
        html: h`<p><strong>All scheduled jobs</strong></p>${v.groups.map((g) => h`<p><strong>${g.slug}</strong></p>${g.routines.length ? h`<ul class="routines">${g.routines.map(routineRow)}</ul>` : h`<p><em>none</em></p>`}`)}${ROUTINES_MANAGE}`,
        text: 'All scheduled jobs',
      };
    case 'memoryIndex':
      return {
        html: h`<p><strong>Memory — ${v.slug}</strong></p><div class="md">${md(v.markdown, c)}</div><div class="meta">${mk(v.note, c)}</div>${actions(v.topics.slice(0, 24).map((t) => btn((t.title || t.file).slice(0, 75), 'mem_open', JSON.stringify({ s: v.slug, f: t.file }))))}`,
        text: `Memory — ${v.slug}`,
      };
    case 'sessionPanel': {
      const i = v.info;
      const session = i.hasSession ? h`active${i.sessionSince ? h` <em>(since ${i.sessionSince.slice(0, 16).replace('T', ' ')})</em>` : ''}` : h`<em>none yet — the next message starts one</em>`;
      // With RULES=1 only (`i.session`): the id a rule names the session by (`session:<id>`) and its owner.
      return {
        html: h`${i.note ? h`<div class="note">${mrkdwnToHtml(i.note)}</div>` : ''}<div class="card session">${COPY}<p>⚙️ <strong>${i.slug}</strong> — this thread's session</p><ul><li><strong>Repos:</strong> ${i.repos.map((r) => h`<code>${shortRepo(r)}</code>`).map((x, n) => (n ? h`, ${x}` : x))}</li><li><strong>Tools (MCP):</strong> ${i.mcp?.length ? i.mcp.map((m) => h`<code>${m}</code>`).map((x, n) => (n ? h`, ${x}` : x)) : h`<em>none</em>`}</li><li><strong>Session:</strong> ${session}</li>${i.session ? h`<li><strong>Session id:</strong> <code>${i.session.id}</code></li><li><strong>Owner:</strong> ${i.session.owner !== undefined ? h`<code>${i.session.owner}</code>` : h`<em>nobody</em>`}</li>` : ''}<li><strong>Turn running:</strong> ${i.turnInFlight ? 'yes' : 'no'}</li>${i.prCreated ? h`<li><strong>PR:</strong> opened from this thread</li>` : ''}${i.operator ? h`<li>🛠 <strong>Operator</strong> — ${mrkdwnToHtml(i.operator.line)} <em>(change with <code>/model</code>, <code>/effort</code>, <code>/grant</code> in the room)</em></li>` : ''}</ul></div>${i.hasSession ? actions([btn('🔄 Restart session', 'session_restart', v.value, 'danger confirm')]) : raw('')}`,
        text: `Session — ${i.slug}`,
      };
    }
  }
}

// ── dialogs ───────────────────────────────────────────────────────────────────────────────────────
// A dialog is a titled fragment the client shows in a <dialog>; a form in it posts the dialog's id and its
// values to the dialog endpoint (data-dialog = the family; checkbox groups arrive as arrays, as the
// core's handlers expect). The form's family and private metadata
// (`submit`) stay on the server with the dialog (driver.ts): the browser never carries them, so nobody can
// submit a dialog with metadata of their choosing (the security review of 2026-10-30).

export interface RenderedDialog {
  title: string;
  html: Html;
  /** The form's submit handler and metadata, kept by the driver beside the dialog's id. */
  submit?: { id: string; meta: string };
}

const form = (id: string, meta: string, body: Html, submit: string): { html: Html; submit: { id: string; meta: string } } => ({
  html: h`<form class="dialog-form" data-dialog="${id}">${body}<div class="actions"><button type="submit" class="btn primary">${submit}</button></div></form>`,
  submit: { id, meta },
});

export function renderDialogView(v: DialogView, c: RenderCtx = {}): RenderedDialog {
  switch (v.kind) {
    case 'trail': {
      const t = v.trail;
      if (!t) return { title: '🧭 Steps', html: h`<p><em>This turn's step-by-step trail is no longer available (I've been restarted since it ran).</em></p>` };
      if (!t.steps.length) return { title: '🧭 Steps', html: h`<p><em>No steps yet — still preparing.</em></p>` };
      let steps = t.steps;
      let cut = false;
      while (steps.join('\n').length > 20_000 && steps.length > 1) {
        steps = steps.slice(1);
        cut = true;
      }
      return {
        title: '🧭 Steps',
        html: h`<p class="meta">🧭 ${plural(t.steps.length, 'step')} · ${fmtElapsed(t.elapsedMs)}${t.done ? '' : ' so far'}</p>${cut ? h`<p class="meta">… (earlier steps omitted)</p>` : ''}<ol class="trail">${steps.map((s) => h`<li>${mk(s, c)}</li>`)}</ol>${t.done ? '' : h`<p class="meta">⏳ Still running — this view updates live.</p>`}`,
      };
    }
    case 'feedback':
      return {
        title: '👎 What went wrong?',
        ...form(
          'feedback',
          JSON.stringify({ t: v.meta.turnId, s: v.meta.slug, k: v.meta.key, c: v.meta.channel, ts: v.meta.ts }),
          h`<fieldset class="reasons">${BAD_REASONS.map((r, i) => h`<label><input type="radio" name="reason" value="${r.value}"${i === 0 ? ' required' : ''}> ${r.label}</label>`)}</fieldset><label>Optional: what would have helped?<textarea name="note" rows="3" maxlength="2000" placeholder='e.g. "the file was in services/, not src/"'></textarea></label>`,
          'Send',
        ),
      };
    case 'ticketLoading':
      return { title: v.id, html: h`<p>⏳ Loading…</p>` };
    case 'ticket': {
      const t = v.issue;
      return {
        title: ticketLabel(t),
        html: h`<p><strong><a href="${v.url}" target="_blank" rel="noopener noreferrer">${ticketLabel(t)}</a></strong> — ${t.summary}</p>${t.fields.length ? h`<p class="meta">${t.fields.map((f) => `${f.name}: ${f.value}`).join('  ·  ')}</p>` : ''}<div class="md">${md((t.description || '_(no description)_').slice(0, 20_000), c)}</div>${t.links.length ? h`<ul class="links">${t.links.map((l) => h`<li>🔗 ${l.type} <strong>${l.id}</strong> — ${l.summary}${l.resolved ? ' (resolved)' : ''}</li>`)}</ul>` : ''}${v.attachmentNames.length ? h`<p class="meta">📎 ${v.attachmentNames.join(', ')}</p>` : ''}${v.comments.length ? h`<h3>Comments</h3>${v.comments.slice(-30).map((cm) => h`<div class="comment"><p class="meta">${cm.author}${cm.createdAt ? ` · ${cm.createdAt.slice(0, 16).replace('T', ' ')}` : ''}</p><div class="md">${md(cm.text.slice(0, 4000), c)}</div></div>`)}` : ''}`,
      };
    }
    case 'ticketUnavailable':
      return { title: v.id, html: v.url ? h`<p>Could not load <a href="${v.url}" target="_blank" rel="noopener noreferrer">${v.id}</a>.</p>` : h`<p>Could not load ${v.id}.</p>` };
  }
}

// The organisations' dialogs (organisation-membership D14): each step is a form the page posts to /dialog, whose answer is
// the next one. Nothing of them stays on the server, so what a form carries is checked there as if typed by hand.
const orgForm = (step: string, body: Html, submit: string, o: { danger?: string; again?: boolean } = {}): Html =>
  h`<form class="org-form" data-org="${step}"${o.danger ? h` data-ask="${o.danger}"` : ''}${o.again ? h` data-again` : ''}>${body}<div class="actions"><button type="submit" class="${o.danger ? 'btn danger' : 'btn primary'}">${submit}</button></div></form>`;
const hidden = (name: string, value: string): Html => h`<input type="hidden" name="${name}" value="${value}">`;
/** A long word to hand to somebody: whole, selectable, with a button that copies it. */
const copyable = (value: string, label: string): Html => h`<div class="copy"><textarea readonly rows="3" aria-label="${label}">${value}</textarea><button type="button" class="btn small" data-copy>Copy</button></div>`;
const whyHtml = (why: string | undefined, c: RenderCtx): Html => (why ? h`<div class="note">${mk(why, c)}</div>` : raw(''));

export function renderOrgDialog(v: OrgDialog, c: RenderCtx = {}): { title: string; html: Html } {
  switch (v.kind) {
    case 'add':
      return {
        title: 'Add organisation',
        html: h`${whyHtml(v.why, c)}<h3>Join one</h3><ol><li>Give this node's code to an operator of the node that keeps the organisation's key. They admit it there, and get an admission for you.${copyable(v.code, `The code of ${v.node}`)}</li><li>Paste that admission here. You see what it says before anything is joined.${orgForm('join', h`<textarea name="admission" rows="4" required spellcheck="false" aria-label="The admission"></textarea>`, 'Read the admission')}</li></ol><h3>Create one</h3><p>This node keeps its key, so its operators admit and remove the other nodes.</p>${orgForm('create', h`<label>Name <input name="org" required maxlength="32" pattern="[a-z0-9\\-]+" autocomplete="off" placeholder="bluefin"></label>`, 'Create')}`,
      };
    case 'confirm':
      return {
        title: `Join ${v.org}?`,
        html: h`<p>The admission of <strong>${v.node}</strong> to an organisation:</p><table class="rows">${v.rows.map(([k, x]) => h`<tr><th>${k}</th><td><code>${x}</code></td></tr>`)}</table><p>Compare the id with the one the admitting node shows for ${v.org}: another id is another organisation of that name.</p>${orgForm('confirm', hidden('admission', v.admission), `The id is the same: join ${v.org}`)}`,
      };
    case 'nodes': {
      const account = v.binding;
      const panel = account ? h`<h3>Personal node</h3><p><strong>${v.node}</strong> · ${account.person} · entry ${account.entry}</p><p><code>${account.key}</code></p><p>${account.confirmed ? 'This web account is connected.' : 'Use this account for authorised web conversations as this person. Other chat surfaces and scheduled work keep their own identity.'}</p>${orgForm(account.confirmed ? 'disconnect-owner' : 'connect-owner', h`${hidden('org',v.org)}${hidden('stamp',account.stamp)}`, account.confirmed ? 'Disconnect account' : 'Confirm this account')}` : '';
      if (v.localOnly) return {title:`Nodes of ${v.org}`, html:h`${panel}`};
      return {
        title: `Nodes of ${v.org}`,
        html: h`${panel}${whyHtml(v.why, c)}<ul class="org-nodes">${v.nodes.map((n) => h`<li><strong>${n.name}</strong> ${n.owner ?? 'shared'} <code title="${n.key}">${n.key.slice(0, 12)}…</code>${n.own ? h` <span class="meta">this node, which keeps the key</span>` : orgForm('remove', h`${hidden('org', v.org)}${hidden('node', n.name)}`, 'Remove', { danger: `Remove ${n.name} from ${v.org}? The nodes of ${v.org} refuse it from then on.` })}</li>`)}</ul><h3>Admit a node</h3>${orgForm('admit', h`${hidden('org', v.org)}<label>Its code, as that node shows it <textarea name="code" rows="2" required spellcheck="false"></textarea></label>`, 'Admit')}<p class="meta">The id of ${v.org}: <code>${v.id}</code></p>`,
      };
    }
    case 'admitted':
      return {
        title: `${v.node.name} is admitted to ${v.org}`,
        html: h`<p>${v.again ? 'It was admitted before; this is the same admission.' : 'Give this admission to its operator, who pastes it there.'}</p>${copyable(v.token, `The admission of ${v.node.name}`)}<table class="rows"><tr><th>its key</th><td><code>${v.node.key}</code></td></tr><tr><th>the id of ${v.org}</th><td><code>${v.id}</code></td></tr></table><p>Its operator compares the id with what that node shows before it joins; compare the key with the one in the code it shows.</p>${orgForm('nodes', hidden('org', v.org), 'Back to the nodes')}`,
      };
    case 'signIn':
      return {
        title: `Sign in to ${v.org}`,
        html: h`${whyHtml(v.why, c)}<p><a class="btn primary" href="${v.url}" target="_blank" rel="noopener noreferrer">Sign in at ${new URL(v.url).host}</a></p><p>The address works once, for ten minutes, and is yours alone: whoever completes it gives you their account in ${v.org} on ${v.node}. Your browser comes back to ${v.hub}, which asks before it hands the sign-in to ${v.node}.</p>${orgForm('signedin', hidden('org', v.org), 'I have signed in', { again: true })}`,
      };
    case 'said':
      return { title: v.title, html: h`<div class="text">${mk(v.text, c)}</div>` };
  }
}

// ── Home ──────────────────────────────────────────────────────────────────────────────────────────
// The web's own cheat-sheet (webhome.ts — a dedicated application: rooms, no mentions, no DM picker, one
// organization), with the room links the web serves.

/** `list: false`: without its list of projects — the web's Home lists them itself, with their activity, above it. */
export function renderHomeView(v: HomeView, rooms: (slug: string) => string | undefined = () => undefined, opts: { list?: boolean; console?: boolean } = {}): Html {
  // `empty`: a node that holds no project yet (views.ts). A command needs a room to be typed in, and there is none,
  // so the first project comes from the node's command line.
  if (v.kind === 'onboarding' && v.empty) {
    return h`<p>👋 I'm CoachAven. This node has no project yet. One of its operators adds the first from the node's command line:</p><p><code>aven add project:&lt;slug&gt; repo:&lt;owner&gt;/&lt;name&gt;</code></p><p>Its room then appears here.</p>`;
  }
  if (v.kind === 'onboarding') return h`<p>👋 I'm CoachAven. This installation serves no projects yet — ask your operator to add one.</p>`;
  const projects = v.projects.map((p) => {
    const url = rooms(p.slug);
    return h`<li>${url ? h`<a href="${url}"><strong>${p.slug}</strong></a>` : h`<strong>${p.slug}</strong>`} — ${p.repos.map(shortRepo).join(', ')}</li>`;
  });
  const bullets = webHomeBullets({ console: opts.console, ...(v.messaging ? { messaging: true } : {}), ...(v.outboundFiles ? { outboundFiles: true } : {}), ...(v.operatorControls ? { operatorControls: true } : {}), ...(v.rules ? { rules: true } : {}), ...(v.writes ? { writes: true } : {}), ...(v.organisations?.length ? { organisations: v.organisations } : {}) }).map((b) => h`<li>${mrkdwnToHtml(b.replace(/^•\s*/, ''))}</li>`);
  // The operator's section (operator-controls): a read-out; here the changes are typed in the project's room.
  const op = v.operator
    ? h`<h3>🛠 Operator</h3><p class="meta"><em>Only operators see this section.</em></p>${v.operator.note ? h`<div class="note">${mrkdwnToHtml(v.operator.note)}</div>` : ''}${mrkdwnToHtml(`*Operators:* ${v.operator.operators.join(', ') || '_none_'}`)}<ul class="operator">${v.operator.projects.map((p) => h`<li>${mrkdwnToHtml(p.line)}</li>`)}</ul><p class="meta"><em>Change with <code>/model</code>, <code>/effort</code>, <code>/grant</code> in a project's room; <code>/reload</code> re-reads the config.</em></p>`
    : v.notice
      ? h`<div class="note">${mrkdwnToHtml(v.notice)}</div>`
      : raw('');
  const list = opts.list === false ? '' : h`<h3>Projects</h3><ul class="projects">${projects.length ? projects : h`<li><em>none</em></li>`}</ul>`;
  return h`<h2>CoachAven — your coding agent</h2>${list}<h3>How to use me</h3><ul class="cheatsheet">${bullets}</ul><p class="meta"><em>Commands are <code>/verb …</code> in any room, thread or private conversation; their replies are for you alone.</em></p>${op}`;
}
