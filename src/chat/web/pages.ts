// The web chat's pages, pure (OpenSpec web-chat-driver, design D1): one layout with the rooms in a
// sidebar, and the content of Home, a room (its threads), a thread, a person's private conversation,
// the login and the denied page. Messages are rendered to the same fragment on a page load and on the
// live stream (`messageHtml`, `threadCardHtml`), so what a viewer sees never depends on how it arrived.
// Every value goes through the `h` template; agent and core text through webformat.ts.

import type { ProjectConfig } from '../../projects.js';
import { Html, h, markdownToHtml, plainText, raw } from './webformat.js';
import { fromStored, type Message, type ThreadSummary } from './history.js';
import { renderMessageView, renderPrivateView, type NameOf, type Rendered } from './webviews.js';
import { privateConv, roomConv } from './keys.js';
import { cardNews, threadSeenKey } from './unread.js';
import { fmtSize } from './files.js';
import { isImage, mimeOf } from '../../attachments.js';
import type { Mark } from '../driver.js';
import type { OrgNav } from '../../org/webjoin.js';
import type { FarEntry, FarNav, Missing } from '../node/far.js';
import { PRESSES } from '../node/keys.js';
import { onlyButtons } from './buttons.js';

export interface Viewer {
  user: string;
  name?: string;
  csrf: string;
}

export interface Shell {
  title: string;
  viewer?: Viewer;
  projects: ProjectConfig[]; // the rooms to list (webRoom !== false)
  active?: { slug: string; kind: 'room' | 'private' };
  /** The stream this page listens to, when it shows a live conversation. */
  stream?: { conv: string; thread?: string };
  /** The last activity (ISO) per private conversation the sidebar lists — the client marks the ones it has not seen. */
  activity?: Record<string, string>;
  /** Per room conversation, its threads' newest news for this viewer (unread.ts `sidebarThreads`): the client counts the unseen ones. */
  threadNews?: Record<string, string>;
  /** The server's clock at render (ISO): what the client records as seen, so a skewed browser clock marks nothing wrong. */
  now?: string;
  /** The command verbs the composer suggests after `/`. */
  verbs?: string[];
  /** The per-file upload limit, for the client's check before an upload. */
  maxFileMb?: number;
  /** The node's organisations for this viewer (organisation-membership D14); absent with the rules off. */
  orgs?: OrgNav;
  /** Per organisation, its other nodes' projects (OpenSpec node-chat). */
  far?: Record<string, FarNav>;
  /** A URL the page moves on to at once (`<meta http-equiv="refresh">`): the hand-off to the identity provider's sign-out. */
  refresh?: string;
}

/** A conversation's pages as they are drawn: a room or a private conversation of a project here, or the room of another node's project. */
export interface Place {
  conv: string;
  slug: string;
  /** The page; a thread's is `<path>/t/<id>`. */
  path: string;
  /** The line under the heading. */
  about: Html | string;
  /** Another node's project: the node, why nothing comes from there now, and whether the page shows only the newest (`cut`). */
  far?: { node: string; why?: string; cut?: boolean };
}
export const ownRoom = (p: ProjectConfig): Place => ({ conv: roomConv(p.slug), slug: p.slug, path: `/r/${encodeURIComponent(p.slug)}`, about: p.repos.join(', ') });
export const ownPrivate = (p: ProjectConfig, user: string): Place => ({ conv: privateConv(user, p.slug), slug: p.slug, path: `/p/${encodeURIComponent(p.slug)}`, about: p.repos.join(', ') });
const farPath = (r: FarEntry): string => `/n/${[r.org, r.node, r.slug].map(encodeURIComponent).join('/')}`;
export const farPlace = (r: FarEntry, why?: string): Place => ({
  conv: r.conv, slug: r.slug, path: farPath(r), far: { node: r.node, ...(why ? { why } : {}) },
  about: h`On <code>${r.node}</code>, in ${r.org}. The agent works there, with that node's access.${r.description ? h` ${r.description}` : ''}`,
});

const MARK_LABEL: Record<Mark, string> = { working: '👀 seen', done: '✅ done', failed: '❌ failed', note: '🤫 note' };

const time = (iso: string): Html => h`<time datetime="${iso}" title="${iso}">${iso.slice(11, 16)}</time>`;

/** A person's text: escaped, line breaks kept, a command shown as code. */
function personText(m: Message): Html {
  const text = m.text ?? '';
  if (m.cmd) return h`<p><code>${text}</code></p>`;
  return markdownToHtml(text);
}

/** The files on a message: download links (the session is checked on the way, server.ts); with `images`, an image is
 *  shown inline from the same URL (the agent's files, outbound-files — a person's uploads stay links, as before). */
function filesHtml(slug: string, m: Message, images = false): Html {
  if (!m.files?.length) return raw('');
  const url = (id: string) => `/files/${encodeURIComponent(slug)}/${encodeURIComponent(id)}`;
  return h`<ul class="files">${m.files.map((f) =>
    images && isImage(mimeOf(f.name), f.name)
      ? h`<li class="file-image"><a href="${url(f.id)}"><img src="${url(f.id)}" alt="${f.name}" loading="lazy"></a> <span class="meta">${f.name} · ${fmtSize(f.size)}</span></li>`
      : h`<li><a href="${url(f.id)}">📎 ${f.name}</a> <span class="meta">${fmtSize(f.size)}</span></li>`,
  )}</ul>`;
}

/** The body of a stored message: a person's post, the bot's view, a private reply, or the bot's files. */
export function messageBody(m: Message, nameOf: NameOf, slug = ''): Rendered {
  if (m.by) return { html: h`${personText(m)}${filesHtml(slug, m)}`, text: plainText(m.text ?? '') || (m.files?.length ? `📎 ${m.files.map((f) => f.name).join(', ')}` : '') };
  if (m.priv) return renderPrivateView(m.priv, { nameOf });
  if (m.view) return renderMessageView(fromStored(m.view), { nameOf, tally: m.tally });
  if (m.files?.length) return { html: filesHtml(slug, m, true), text: `📎 ${m.files.map((f) => f.name).join(', ')}` };
  return { html: h`<p class="meta">(empty)</p>`, text: '' };
}

/**
 * A message another node wrote (node-chat D8): only the buttons that act there, no files, and one this release cannot
 * draw by its text, or by a line that says why. That node may run a newer release, and nothing it sends breaks a page.
 */
function farBody({ files: _files, ...m }: Message, nameOf: NameOf, node: string): Rendered {
  const drawn = (x: Message): Rendered | undefined => {
    try {
      const r = messageBody(x, nameOf) as Rendered | undefined; // none for a kind the switch does not know
      return r && { html: raw(onlyButtons(r.html.html, PRESSES)), text: r.text };
    } catch {
      return undefined;
    }
  };
  const r = drawn(m);
  if (r) return r;
  const v = (m.view ?? m.priv ?? {}) as { text?: unknown; markdown?: unknown };
  const text = [v.text, v.markdown].find((x): x is string => typeof x === 'string' && !!x.trim());
  const { priv: _priv, ...rest } = m;
  return (text !== undefined && drawn({ ...rest, view: { kind: 'answer', markdown: text } })) || { html: h`<p class="meta">A message this release cannot show: <code>${node}</code> runs another one.</p>`, text: 'A message this release cannot show' };
}
export const bodyAt = (at: Place, m: Message, nameOf: NameOf): Rendered => (at.far ? farBody(m, nameOf, at.far.node) : messageBody(m, nameOf, at.slug));

/** The whole message element — swapped in place by the client on an update. */
export function messageHtml(m: Message, nameOf: NameOf, at: Place): Html {
  const body = bodyAt(at, m, nameOf);
  const who = m.by ? (nameOf(m.by.id) ?? m.by.name ?? m.by.id) : 'CoachAven';
  const cls = ['msg', m.by ? 'person' : 'bot', m.visibleTo ? 'private' : '', m.by?.id].filter(Boolean).join(' ');
  return h`<article class="${cls}" id="msg-${m.id}" data-id="${m.id}"${m.thread ? h` data-thread="${m.thread}"` : ''}><header><span class="who">${who}</span> ${time(m.at)}${m.visibleTo ? h` <span class="tag">only you</span>` : ''}${m.marks.length ? h` <span class="marks">${m.marks.map((k) => h`<span class="mark mark-${k}">${MARK_LABEL[k]}</span>`)}</span>` : ''}</header><div class="body">${body.html}</div></article>`;
}

/**
 * A thread in the room list: the root post, who, when, how many replies, the latest line. `news`: when its messages
 * became news for this viewer (unread.ts) — the client counts the ones after the viewer last opened the thread.
 */
export function threadCardHtml(at: Place, t: ThreadSummary, last: Message | undefined, nameOf: NameOf, news?: string[]): Html {
  const root = t.root;
  const who = root.by ? (nameOf(root.by.id) ?? root.by.name ?? root.by.id) : 'CoachAven';
  const title = root.by ? plainText(root.text ?? '', 140) || bodyAt(at, root, nameOf).text : bodyAt(at, root, nameOf).text || 'CoachAven';
  const latest = last && last.id !== root.id ? bodyAt(at, last, nameOf).text : '';
  return h`<a class="thread-card${root.visibleTo ? ' private' : ''}" id="thread-${root.id}" data-seen-key="${threadSeenKey(at.conv, root.id)}" data-news="${cardNews(news)}" href="${at.path}/t/${encodeURIComponent(root.id)}"><div class="title">${title || '(empty)'}${root.visibleTo ? h` <span class="tag">only you</span>` : ''}</div><div class="meta"><span class="who">${who}</span> · ${time(root.at)} · ${t.replies} ${t.replies === 1 ? 'reply' : 'replies'}${latest ? h` · <span class="latest">${latest.slice(0, 120)}</span>` : ''}</div></a>`;
}

// The composer: the text, the files picked (or dropped / pasted — app.js), the send button; `/` opens the verb
// suggestions. `required` is off because a file alone is a message (the core's FILES_ONLY).
// Another node's project takes no files (node-chat), and a message it did not take stays, with the reason above it.
const composer = (placeholder: string, hint: Html, far = false): Html =>
  h`<form class="composer" id="composer" autocomplete="off">${far ? h`<p class="notice" id="not-sent" role="alert" hidden></p>` : ''}<textarea name="text" rows="2" maxlength="20000" placeholder="${placeholder}"></textarea><ul class="suggest" id="suggest" hidden></ul><ul class="pending-files" id="pending" hidden></ul><div class="composer-row"><span class="hint">${hint}</span><span class="composer-tools">${far ? '' : h`<label class="btn small">📎 Attach<input type="file" id="file-input" multiple hidden></label>`}<button type="submit" class="btn primary">Send</button></span></div></form>`;

/** Why nothing comes from the other node now; the page's stream keeps it (`state`). */
const farState = (at: Place): Html => (at.far ? h`<p class="notice" id="far-state"${at.far.why ? '' : raw(' hidden')}>${at.far.why ?? ''}</p>${at.far.cut ? h`<p class="notice">Only the newest are shown: the whole conversation is too long for one page.</p>` : ''}` : raw(''));

export function roomPage(at: Place, threads: { summary: ThreadSummary; last?: Message; news?: string[] }[], nameOf: NameOf): Html {
  const hint = at.far ? h`A top-level post starts a thread; <code>!</code> for a note. Commands are typed on <code>${at.far.node}</code>.` : h`A top-level post starts a thread; <code>!</code> for a note; <code>/help</code> for commands.`;
  return h`<section class="room" data-conv="${at.conv}"><header class="page-head"><h1>${at.slug}</h1><p class="meta">${at.about}</p></header>${farState(at)}${composer('Start a new thread — a task for the agent, or a note beginning with !', hint, !!at.far)}<div class="threads" id="threads">${threads.length ? threads.map((t) => threadCardHtml(at, t.summary, t.last, nameOf, t.news)) : h`<p class="meta empty">No threads yet.</p>`}</div></section>`;
}

export function threadPage(at: Place, rootId: string, messages: Message[], nameOf: NameOf): Html {
  const hint = at.far ? h`Replies continue the agent's session on <code>${at.far.node}</code>.` : h`Replies continue the agent's session. <code>/help</code> for commands.`;
  return h`<section class="thread" data-conv="${at.conv}" data-thread="${rootId}"><header class="page-head"><p class="crumbs"><a href="${at.path}">${at.slug}</a> › thread${at.far ? h` <span class="tag">${at.far.node}</span>` : ''}</p></header><div class="messages" id="messages">${messages.map((m) => messageHtml(m, nameOf, at))}</div>${farState(at)}${composer('Reply in this thread…', hint, !!at.far)}</section>`;
}

export function privatePage(project: ProjectConfig, viewer: Viewer, messages: Message[], nameOf: NameOf): Html {
  const at = ownPrivate(project, viewer.user);
  return h`<section class="private" data-conv="${at.conv}"><header class="page-head"><h1>${at.slug} <span class="tag">private</span></h1><p class="meta">Only you see this conversation. ${at.about}</p></header><div class="messages" id="messages">${messages.length ? messages.map((m) => messageHtml(m, nameOf, at)) : h`<p class="meta empty">Ask the agent something — nobody else sees this conversation.</p>`}</div>${composer('Ask the agent privately…', h`<code>/help</code> for commands.`)}</section>`;
}

export function homePage(content: Html): Html {
  return h`<section class="home">${content}</section>`;
}

export function loginPage(error?: string): Html {
  return h`<section class="login"><h1>CoachAven</h1><p>Sign in to reach your projects' agent.</p>${error ? h`<p class="error">${error}</p>` : ''}<p><a class="btn primary" href="/login">Sign in</a></p></section>`;
}

/** WEB_AUTH=link without the key: where the sign-in link is (the quickstart's bot prints it at every boot). */
export function linkLoginPage(): Html {
  return h`<section class="login"><h1>CoachAven</h1><p>Open the sign-in link from the bot's log — it changes at every start. In the quickstart:</p><p><code>./coach-aven link</code></p></section>`;
}

export function signedOutPage(): Html {
  return h`<section class="login"><h1>CoachAven</h1><p>You are signed out.</p><p><a class="btn primary" href="/login">Sign in again</a></p></section>`;
}

/** The hand-off to the identity provider's sign-out (the layout's refresh does the moving; the link is for a browser that waits). */
export function signingOutPage(endSessionUrl: string): Html {
  return h`<section class="login"><h1>CoachAven</h1><p>Signing you out…</p><p><a class="btn primary" href="${endSessionUrl}">Continue</a></p></section>`;
}

/** Denied people hold no session of ours: the way out is the provider's sign-out, to come back as someone else. */
export function deniedPage(email: string | undefined): Html {
  return h`<section class="denied"><h1>No access</h1><p>${email ? h`<strong>${email}</strong> is signed in but not on this installation's list.` : 'Your account is not on this installation\'s list.'} Ask the operator to add you.</p><p><a class="btn" href="/signing-out">Sign in as someone else</a></p></section>`;
}

type Links = Pick<Shell, 'active' | 'threadNews' | 'activity' | 'stream'>;
const ACTIVE = raw(' class="active"'); // markup: a plain string would be escaped
const roomLink = (p: ProjectConfig, s: Links): Html =>
  h`<li><a href="/r/${encodeURIComponent(p.slug)}" data-conv="${roomConv(p.slug)}" data-threads="${s.threadNews?.[roomConv(p.slug)] ?? ''}"${s.active?.slug === p.slug && s.active.kind === 'room' ? ACTIVE : ''}>#${p.slug}</a></li>`;
const privateLink = (p: ProjectConfig, user: string, s: Links): Html =>
  h`<li><a href="/p/${encodeURIComponent(p.slug)}" data-conv="${privateConv(user, p.slug)}" data-last="${s.activity?.[privateConv(user, p.slug)] ?? ''}"${s.active?.slug === p.slug && s.active.kind === 'private' ? ACTIVE : ''}>🔒 ${p.slug}</a></li>`;

/** Another node's project: its name, its node, and why it cannot be reached now. */
const farLink = (r: FarEntry, s: Links): Html =>
  h`<li><a href="${farPath(r)}" data-conv="${r.conv}" data-threads="${s.threadNews?.[r.conv] ?? ''}"${s.stream?.conv === r.conv ? ACTIVE : ''}>#${r.slug} <span class="far">${r.node}${r.state ? ` · ${r.state}` : ''}</span></a></li>`;
/** Why an organisation lists nothing, a line per reason, each with what changes it. */
const missingLine = (m: Missing, org: OrgNav['held'][number]): Html => {
  const node = h`<code>${m.node ?? ''}</code>`;
  switch (m.why) {
    case 'alone':
      return h`<p class="meta">No other node yet; one that has just joined shows within a minute. ${org.nodes ? h`Admit one under <strong>Nodes</strong>.` : "One is admitted on the node that keeps the organisation's key."}</p>`;
    case 'offline':
      return h`<p class="meta">${node} is offline.</p>`;
    case 'silent':
      return h`<p class="meta">${node} has not answered yet. Reload the page in a minute.</p>`;
    case 'opens nothing':
      return h`<p class="meta">${node} opens no project to this node. To open its projects of ${org.name}, run there: <code>aven allow nodes:${org.name} open context:${org.name}</code></p>`;
  }
};

/** The rooms and the private conversations, as two lists: every node that holds no organisation. */
const plainNav = (shell: Shell, user: string): Html =>
  h`<h2>Rooms</h2><ul>${shell.projects.map((p) => roomLink(p, shell))}</ul><h2>Private</h2><ul>${shell.projects.map((p) => privateLink(p, user, shell))}</ul>`;

/**
 * One group per organisation the node holds, with the projects of this node and then those other nodes open to it, or
 * why there are none (node-chat); then the node's own projects under its name (web-chat-driver, "Organisations in the
 * navigation"). Which are collapsed is the browser's own matter (app.js), as is the count on a
 * heading. `data-name` is the organisation a heading's button is about.
 */
function groupedNav(shell: Shell, orgs: OrgNav, user: string): Html {
  const names = new Set(orgs.held.map((o) => o.name));
  const group = (id: string, title: Html | string, projects: ProjectConfig[], far?: FarNav, org?: OrgNav['held'][number]): Html =>
    h`<details class="org" data-group="${id}" open><summary><span class="name">${title}</span></summary>${projects.length || far?.rooms.length ? h`<ul>${projects.map((p) => h`${roomLink(p, shell)}${privateLink(p, user, shell)}`)}${(far?.rooms ?? []).map((r) => farLink(r, shell))}</ul>` : org ? (far?.missing ?? []).map((m) => missingLine(m, org)) : ''}</details>`;
  const own = shell.projects.filter((p) => !p.organisation || !names.has(p.organisation));
  return h`${orgs.held.map((o) => {
    const buttons = h`${o.signIn ? h`<button type="button" class="btn small" data-org="signin" data-name="${o.name}">Sign in</button>` : ''}${o.nodes ? h`<button type="button" class="btn small" data-org="nodes" data-name="${o.name}">Nodes</button>` : ''}`;
    return h`<div class="org-group">${group(`org:${o.name}`, o.name, shell.projects.filter((p) => p.organisation === o.name), shell.far?.[o.name], o)}${o.signIn || o.nodes ? h`<div class="org-tools">${buttons}</div>` : ''}</div>`;
  })}${own.length ? h`<div class="org-group">${group('node', orgs.node, own)}</div>` : ''}`;
}

/** The page shell: sidebar with rooms and private conversations, header with the person, the content, the dialog host. */
export function layout(shell: Shell, content: Html): string {
  const v = shell.viewer;
  const nav = v
    ? h`<nav class="side"><a class="brand" href="/">CoachAven</a>${shell.orgs?.held.length ? groupedNav(shell, shell.orgs, v.user) : plainNav(shell, v.user)}${shell.orgs?.add ? h`<a class="btn small node-link" href="/node">Node</a><button type="button" class="btn small add-org" data-org="add">Add organisation</button>` : ''}</nav>`
    : raw('');
  const head = v
    ? h`<header class="top"><button type="button" class="btn small" id="notify" title="Browser notifications for answers while this tab is in the background">🔔 Notify</button><span class="viewer">${v.name ?? v.user}</span><form method="post" action="/logout" class="inline"><input type="hidden" name="csrf" value="${v.csrf}"><button type="submit" class="btn small">Sign out</button></form></header>`
    : raw('');
  const streamUrl = shell.stream ? `/stream?conv=${encodeURIComponent(shell.stream.conv)}${shell.stream.thread ? `&thread=${encodeURIComponent(shell.stream.thread)}` : ''}` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h`${shell.title}`.html} · CoachAven</title>
${v ? h`<meta name="csrf" content="${v.csrf}">`.html : ''}
${streamUrl ? h`<meta name="stream" content="${streamUrl}">`.html : ''}
${shell.verbs?.length ? h`<meta name="verbs" content="${shell.verbs.join(' ')}">`.html : ''}
${shell.maxFileMb ? h`<meta name="max-file-mb" content="${shell.maxFileMb}">`.html : ''}
${shell.now ? h`<meta name="now" content="${shell.now}">`.html : ''}
${shell.refresh ? h`<meta http-equiv="refresh" content="0;url=${shell.refresh}">`.html : ''}
<link rel="stylesheet" href="/assets/app.css">
</head>
<body class="${v ? 'in' : 'out'}">
${nav.html}
<div class="main">${head.html}<main id="main">${content.html}</main></div>
<dialog id="dlg"><div class="dlg-head"><h2 id="dlg-title"></h2><button type="button" class="btn small" id="dlg-close">Close</button></div><div id="dlg-body"></div></dialog>
<div id="toast" hidden></div>
<script src="/assets/app.js" defer></script>
</body>
</html>
`;
}
