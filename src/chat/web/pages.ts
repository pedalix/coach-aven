// The web chat's pages, pure (OpenSpec web-chat-driver, design D1; the layout of a team messenger: web-messenger-layout):
// one frame — the organisations' rail, the navigation of the one chosen with its menu, the content — and the content of
// Home, a room (its threads as a feed, a thread in the panel beside it), a person's private conversation, the login and
// the denied page. Messages are rendered to the same fragment on a page load and on the live stream (`messageHtml`,
// `feedItemHtml`), so what a viewer sees never depends on how it arrived. Every value goes through the `h` template;
// agent and core text through webformat.ts.

import type { ProjectConfig } from '../../projects.js';
import type { AssetUrls } from './assets.js';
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
import { authorKey, avatar, continues, type ThreadState } from './look.js';
import { chosen, orgList, type Org, type PersonalLink } from './switcher.js';

export interface Viewer {
  user: string;
  name?: string;
  csrf: string;
}

export interface Shell {
  ensembles?: { slug:string; peer?:string; path:string }[];
  ensemble?: string;
  personal?: PersonalLink;
  title: string;
  viewer?: Viewer;
  projects: ProjectConfig[]; // the rooms to list (webRoom !== false)
  active?: { slug: string; kind: 'room' | 'private' };
  /** The stream this page listens to, when it shows a live conversation; `panel`: the room's thread the page shows beside it. */
  stream?: { conv: string; thread?: string; panel?: string };
  /** The organisation the page shows (switcher.ts `chosen`, decided by the server); absent: the first. */
  org?: string;
  /** Home: on a narrow screen it opens with the navigation, the list of rooms being where a phone starts. */
  home?: boolean;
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
  /** The page *Map* (OpenSpec topology-map): the drawing library's address; the page fills the whole frame. */
  map?: { library: string };
  console?: boolean;
  consoleLink?: boolean;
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
  far?: { files?:boolean; node: string; why?: string; cut?: boolean };
}
export const ownRoom = (p: ProjectConfig): Place => ({ conv: roomConv(p.slug), slug: p.slug, path: `/r/${encodeURIComponent(p.slug)}`, about: p.repos.join(', ') });
export const ownPrivate = (p: ProjectConfig, user: string): Place => ({ conv: privateConv(user, p.slug), slug: p.slug, path: `/p/${encodeURIComponent(p.slug)}`, about: p.repos.join(', ') });
const farPath = (r: FarEntry): string => `/n/${[r.org, r.node, r.slug].map(encodeURIComponent).join('/')}`;
export const farPlace = (r: FarEntry, why?: string): Place => ({
  conv: r.conv, slug: r.slug, path: farPath(r), far: { node: r.node, ...(why ? { why } : {}) },
  about: h`On <code>${r.node}</code>, in ${r.org}. The agent works there, with that node's access.${r.description ? h` ${r.description}` : ''}`,
});

const MARK_LABEL: Record<Mark, string> = { working: '👀 seen', done: '✅ done', failed: '❌ failed', note: '🤫 note' };

// The frame's own icons: inline SVG in the text's colour, the same on every system (an emoji is drawn by each its own
// way). The agent's text keeps its emoji; these are the controls'. Markup of ours, no value in it.
const svg = (d: string): Html => raw(`<svg class="i" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`);
export const ICON = {
  menu: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  back: svg('<path d="M15 18l-6-6 6-6"/>'),
  close: svg('<path d="M18 6L6 18M6 6l12 12"/>'),
  expand: svg('<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>'),
  attach: svg('<path d="M21.4 11.1l-8.5 8.5a5.5 5.5 0 01-7.8-7.8l8.5-8.5a3.7 3.7 0 015.2 5.2l-8.5 8.5a1.8 1.8 0 01-2.6-2.6l7.8-7.8"/>'),
  send: svg('<path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"/>'),
  lock: svg('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/>'),
  home: svg('<path d="M3 11l9-8 9 8M5 10v10h14V10"/>'),
  reply: svg('<path d="M21 12a8 8 0 01-11.6 7.1L3 21l1.9-6.4A8 8 0 1121 12z"/>'),
};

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
  const url = (id: string) => (slug.startsWith('personal:') || slug.startsWith('far:')) ? `/node-files/${encodeURIComponent(slug)}/${encodeURIComponent(m.id)}/${encodeURIComponent(id)}` : `/files/${encodeURIComponent(slug)}/${encodeURIComponent(id)}`;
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
 * A message another node wrote (node-chat D8): only the buttons that act there, and one this release cannot
 * draw by its text, or by a line that says why. That node may run a newer release, and nothing it sends breaks a page.
 */
function farBody({ files: _files, ...m }: Message, nameOf: NameOf, node: string, conv?:string): Rendered {
  const drawn = (x: Message): Rendered | undefined => {
    try {
      const r = messageBody(conv ? {...x,files:_files} : x, nameOf, conv) as Rendered | undefined; // none for a kind the switch does not know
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
export const bodyAt = (at: Place, m: Message, nameOf: NameOf): Rendered => (at.far ? farBody(m, nameOf, at.far.node, at.far.files ? at.conv : undefined) : messageBody(m, nameOf, at.slug));

/** The author's avatar: initials on a tone (look.ts), the bot's own mark. */
const avatarHtml = (m: Message, who: string): Html => {
  if (!m.by) return raw('<span class="avatar bot" aria-hidden="true">CA</span>');
  const a = avatar(who, m.by.id);
  return h`<span class="avatar t${String(a.tone)}" aria-hidden="true">${a.initials}</span>`;
};
const whoOf = (m: Message, nameOf: NameOf): string => (m.by ? (nameOf(m.by.id) ?? m.by.name ?? m.by.id) : 'CoachAven');
/** Name, the app's tag on the bot's, the time, "only you", the marks: one line above the body. */
const msgHeader = (m: Message, who: string): Html =>
  h`<header><span class="who">${who}</span>${m.by ? '' : raw(' <span class="app">App</span>')} ${time(m.at)}${m.visibleTo ? h` <span class="tag">only you</span>` : ''}${m.marks.length ? h` <span class="marks">${m.marks.map((k) => h`<span class="mark mark-${k}">${MARK_LABEL[k]}</span>`)}</span>` : ''}</header>`;

/**
 * The whole message element — swapped in place by the client on an update. `cont`: it continues the one above
 * (look.ts `continues`), drawn without its avatar and name; `data-author` and `data-at` let app.js decide the same for
 * a message the stream appends.
 */
export function messageHtml(m: Message, nameOf: NameOf, at: Place, cont = false): Html {
  const body = bodyAt(at, m, nameOf);
  const who = whoOf(m, nameOf);
  const cls = ['msg', m.by ? 'person' : 'bot', m.visibleTo ? 'private' : '', cont ? 'cont' : '', m.by?.id].filter(Boolean).join(' ');
  return h`<article class="${cls}" id="msg-${m.id}" data-id="${m.id}"${m.thread ? h` data-thread="${m.thread}"` : ''} data-author="${authorKey(m)}" data-at="${m.at}">${avatarHtml(m, who)}<div class="msg-main">${msgHeader(m, who)}<div class="body">${body.html}</div></div></article>`;
}

/** A run of messages: each one that continues the one above it drawn under that one's header. */
const messagesHtml = (messages: Message[], nameOf: NameOf, at: Place): Html[] => messages.map((m, i) => messageHtml(m, nameOf, at, continues(messages[i - 1], m)));

/**
 * A thread in its room's feed (web-chat-driver "A room shows its threads as a feed"): the root as a message, and under
 * it the replies line — how many, the time of the last, the latest's plain preview, the unread count app.js paints.
 * `news`: when its messages became news for this viewer (unread.ts); `open`: the thread the page's panel shows.
 */
const STATE_LABEL: Record<ThreadState, Html> = {
  working: raw('<span class="state working"><span class="spinner" aria-hidden="true"></span>Working</span>'),
  asking: raw('<span class="state asking">Needs you</span>'),
  failed: raw('<span class="state failed">Failed</span>'),
};

export function feedItemHtml(at: Place, t: ThreadSummary, last: Message | undefined, nameOf: NameOf, news?: string[], open?: string, state?: ThreadState): Html {
  const root = t.root;
  const who = whoOf(root, nameOf);
  const href = `${at.path}/t/${encodeURIComponent(root.id)}`;
  const latest = last && last.id !== root.id ? bodyAt(at, last, nameOf).text : '';
  const line = t.replies
    ? h`<a class="replies" href="${href}"><span class="count">${String(t.replies)} ${t.replies === 1 ? 'reply' : 'replies'}</span>${state ? STATE_LABEL[state] : ''} <span class="meta">last ${time(t.lastAt)}</span>${latest && state !== 'working' ? h` <span class="latest">${latest.slice(0, 120)}</span>` : ''}</a>`
    : h`<a class="replies none" href="${href}" aria-label="Reply in thread" title="Reply in thread">${ICON.reply}</a>`;
  const cls = ['msg', 'feed-item', root.by ? 'person' : 'bot', root.visibleTo ? 'private' : '', open === root.id ? 'open' : ''].filter(Boolean).join(' ');
  return h`<article class="${cls}" id="thread-${root.id}" data-seen-key="${threadSeenKey(at.conv, root.id)}" data-news="${cardNews(news)}" data-id="${root.id}" data-at="${root.at}">${avatarHtml(root, who)}<div class="msg-main">${msgHeader(root, who)}<div class="body">${bodyAt(at, root, nameOf).html}</div>${line}</div></article>`;
}

// The composer: the text, the files picked (or dropped / pasted — app.js), the send button; `/` opens the verb
// suggestions. `required` is off because a file alone is a message (the core's FILES_ONLY). A page with a thread panel
// has two, so nothing in it is found by id: `data-thread` says where it posts.
// Another node must support files (node-chat), and a message it did not take stays, with the reason above it.
const composer = (placeholder: string, hint: Html, far = false, thread?: string, files = !far): Html =>
  h`<form class="composer" autocomplete="off"${thread ? h` data-thread="${thread}"` : ''}>${far ? h`<p class="notice not-sent" role="alert" hidden></p>` : ''}<ul class="suggest" hidden></ul><ul class="pending-files" hidden></ul><div class="box"><textarea name="text" rows="1" maxlength="20000" placeholder="${placeholder}" aria-label="${placeholder}"></textarea>${!files ? '' : h`<label class="icon attach" title="Attach files">${ICON.attach}<input type="file" class="file-input" multiple hidden></label>`}<button type="submit" class="icon send" title="Send" aria-label="Send">${ICON.send}</button></div><p class="hint">${hint}</p></form>`;

/** Why nothing comes from the other node now; the page's stream keeps it (`state`). */
const farState = (at: Place): Html => (at.conv.startsWith('personal:') ? h`<p class="notice" id="personal-state" hidden></p>` : at.far ? h`<p class="notice" id="far-state"${at.far.why ? '' : raw(' hidden')}>${at.far.why ?? ''}</p>${at.far.cut ? h`<p class="notice">Only the newest are shown: the whole conversation is too long for one page.</p>` : ''}` : raw(''));

// The conversation's header: the way to the navigation (a narrow screen's only one, app.css), the title, the line
// under it; a thread adds the way back to its room (narrow) or the panel's close (wide).
const NAV_BUTTON = h`<button type="button" class="icon nav-toggle" data-nav aria-label="Rooms and conversations" title="Rooms and conversations">${ICON.menu}</button>`;
// A thread's header has no ☰ (its ← goes to the room, whose header has it): on a phone the title needs the width.
const convHead = (title: Html | string, about: Html | string, before: Html = raw(''), after: Html = raw(''), nav = true): Html =>
  h`<header class="conv-head">${nav ? NAV_BUTTON : ''}${before}<div class="titles"><h1>${title}</h1>${about ? h`<p class="meta about">${about}</p>` : ''}</div>${after}</header>`;
// The feed scrolls alone; "New messages" shows over its bottom while the viewer reads further up (app.js).
const feed = (inner: Html): Html => h`<div class="feed" data-feed>${inner}</div><button type="button" class="new-msgs" hidden>New messages ↓</button>`;

export interface Panel {
  rootId: string;
  messages: Message[];
}

/**
 * A room: its threads as a feed, oldest first, the composer under the newest; with `panel`, the thread beside it (a
 * wide screen) or instead of it (a narrow one) — the thread's address opens both (web-chat-driver "A thread opens
 * beside its room on a wide screen").
 */
export function roomPage(at: Place, threads: { summary: ThreadSummary; last?: Message; news?: string[]; state?: ThreadState }[], nameOf: NameOf, panel?: Panel): Html {
  const hint = at.far ? h`A post starts a thread; <code>!</code> for a note. Commands are typed on <code>${at.far.node}</code>.` : h`A post starts a thread; <code>!</code> for a note; <code>/help</code> for commands.`;
  const farTag = at.far ? h` <span class="tag">${at.far.node}</span>` : '';
  const items = threads.length ? threads.map((t) => feedItemHtml(at, t.summary, t.last, nameOf, t.news, panel?.rootId, t.state)) : h`<p class="meta empty">No threads yet. The first post here starts one.</p>`;
  const room = h`<section class="room" data-conv="${at.conv}">${convHead(h`#${at.slug}${farTag}`, at.about)}${panel ? '' : farState(at)}${feed(h`<div class="threads" id="threads">${items}</div>`)}${composer(`Message #${at.slug}`, hint, !!at.far, undefined, at.far?.files)}</section>`;
  if (!panel) return room;
  const threadHint = at.far ? h`Replies continue the agent's session on <code>${at.far.node}</code>.` : h`Replies continue the agent's session. <code>/help</code> for commands.`;
  const back = h`<a class="icon back" href="${at.path}" aria-label="Back to #${at.slug}" title="Back to #${at.slug}">${ICON.back}</a>`;
  const close = h`<button type="button" class="icon expand" data-expand aria-pressed="false" aria-label="Thread on the whole width" title="Thread on the whole width">${ICON.expand}</button><a class="icon close" href="${at.path}" aria-label="Close the thread" title="Close the thread">${ICON.close}</a>`;
  // The header says what the thread is about (its first message, one line) and where it is; the title scrolls to it.
  const root = panel.messages.find((m) => m.id === panel.rootId);
  const topic = (root && (root.by ? plainText(root.text ?? '', 120) : bodyAt(at, root, nameOf).text.slice(0, 120))) || 'Thread';
  const replies = panel.messages.length - 1;
  const where = h`<a href="${at.path}">#${at.slug}</a>${farTag}${replies > 0 ? ` · ${replies} ${replies === 1 ? 'reply' : 'replies'}` : ''}`;
  const title = h`<a class="topic" href="#msg-${panel.rootId}" title="${topic}">${topic}</a>`;
  // The border between the room and its thread: dragged (or arrowed) to share the width, double-clicked for the whole
  // width (app.js; web-chat-driver "The thread panel's width is the viewer's").
  const divider = raw('<div class="divider" role="separator" aria-orientation="vertical" aria-label="Resize the thread (double-click: whole width)" title="Drag to resize · double-click: whole width" tabindex="0"></div>');
  const thread = h`<section class="thread" data-conv="${at.conv}" data-thread="${panel.rootId}">${convHead(title, where, back, close, false)}${farState(at)}${feed(h`<div class="messages" id="messages">${messagesHtml(panel.messages, nameOf, at)}</div>`)}${composer('Reply…', threadHint, !!at.far, panel.rootId, at.far?.files)}</section>`;
  return h`<div class="split">${room}${divider}${thread}</div>`;
}

export function personalPage(at: Place): Html {
  return h`<section class="private" data-conv="${at.conv}">${convHead(h`${ICON.lock} ${at.slug}`, h`Private on ${at.far?.node} · ${at.about}`)}<p class="notice" id="personal-state" hidden></p>${feed(h`<div class="messages" id="messages"></div>`)}${composer('Message privately…',h`Commands are available on the owning node.`,true,undefined,true)}</section>`;
}

export function privatePage(project: ProjectConfig, viewer: Viewer, messages: Message[], nameOf: NameOf): Html {
  const at = ownPrivate(project, viewer.user);
  return h`<section class="private" data-conv="${at.conv}">${convHead(h`${ICON.lock} ${at.slug}`, h`Only you see this conversation. ${at.about}`)}${feed(h`<div class="messages" id="messages">${messages.length ? messagesHtml(messages, nameOf, at) : h`<p class="meta empty">Ask the agent something — nobody else sees this conversation.</p>`}</div>`)}${composer(`Message ${at.slug} privately`, h`<code>/help</code> for commands.`)}</section>`;
}

export function homePage(content: Html): Html {
  return h`<section class="home">${content}</section>`;
}

/** A project on Home: its room (here or on another node), its private conversation, what its room holds now. */
export interface HomeRow {
  at: Place;
  private?: string;
  latest?: { summary: ThreadSummary; state?: ThreadState };
  working: number;
  asking: number;
}

/**
 * Home's list (web-chat-driver "Home lists the organisation's projects"): per project of the organisation shown, its
 * room, how many threads are at work and wait for a person, its private conversation, and its most recently active
 * thread — who started it, what about, where it stands, when — a click away.
 */
export function homeProjectsHtml(rows: HomeRow[], nameOf: NameOf): Html {
  if (!rows.length) return h`<p class="meta">This organisation has no project on this node yet.</p>`;
  return h`<div class="home-projects">${rows.map((r) => {
    const name = h`<a class="proj-name" href="${r.at.path}">#${r.at.slug}</a>${r.at.far ? h` <span class="far">${r.at.far.node}</span>` : h` <span class="meta proj-about">${r.at.about}</span>`}`;
    const states = h`${r.working ? h`<span class="state working"><span class="spinner" aria-hidden="true"></span>${String(r.working)} working</span>` : ''}${r.asking ? h`<span class="state asking">${String(r.asking)} ${r.asking === 1 ? 'needs' : 'need'} you</span>` : ''}`;
    const priv = r.private ? h`<a class="proj-private" href="${r.private}">${ICON.lock} Private</a>` : '';
    const root = r.latest?.summary.root;
    const latest = root && r.latest
      ? h`<a class="proj-latest" href="${r.at.path}/t/${encodeURIComponent(root.id)}">${avatarHtml(root, whoOf(root, nameOf))}<span class="proj-latest-text"><span class="who">${whoOf(root, nameOf)}</span> ${root.by ? plainText(root.text ?? '', 140) : bodyAt(r.at, root, nameOf).text.slice(0, 140)}</span>${r.latest.state ? STATE_LABEL[r.latest.state] : ''}${time(r.latest.summary.lastAt)}</a>`
      : h`<p class="meta proj-none">No threads yet — the first post in the room starts one.</p>`;
    return h`<div class="proj"><div class="proj-head">${name}${states}${priv}</div>${latest}</div>`;
  })}</div>`;
}

/** Home's cheat-sheet, folded: open on this browser's first visit (app.js), a click away after. */
export const homeManual = (content: Html): Html => h`<details class="manual"><summary>How to use CoachAven</summary>${content}</details>`;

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
  h`<li><a href="/p/${encodeURIComponent(p.slug)}" data-conv="${privateConv(user, p.slug)}" data-last="${s.activity?.[privateConv(user, p.slug)] ?? ''}"${s.active?.slug === p.slug && s.active.kind === 'private' ? ACTIVE : ''}>${ICON.lock} ${p.slug}</a></li>`;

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


/** An organisation's lists: its rooms (and other nodes' it opens here), its private conversations, or why it has none. */
function orgLists(o: Org, shown: boolean, shell: Shell, user: string): Html {
  const far = o.far?.rooms ?? [];
  const p = o.personal;
  const rooms = o.projects.length || far.length || p?.roomPath
    ? h`<h2>Rooms</h2><ul>${o.projects.map((p) => roomLink(p, shell))}${far.map((r) => farLink(r, shell))}${p?.roomPath ? h`<li><a href="${p.roomPath}" data-conv="${p.conv}:room" data-threads=""${shell.stream?.conv === p.conv+':room' ? ACTIVE : ''}># ${p.project} <span class="far">${p.peer}</span></a></li>` : ''}</ul>` : '';
  const shared = p ? h`<li><a href="${p.path}" data-personal data-conv="${p.conv}" data-last=""${shell.stream?.conv === p.conv ? ACTIVE : ''}>${ICON.lock} <span class="private-name">${p.project}</span> <span class="far">${p.peer}</span></a></li>` : '';
  const privates = o.projects.length || p
    ? h`<h2>Private</h2><ul>${o.projects.map((project) => privateLink(project, user, shell))}${shared}</ul>` : '';
  const lists = !rooms && !privates && o.held
    ? h`${(o.far?.missing ?? []).map((m) => missingLine(m, o.held!))}` : h`${rooms}${privates}`;
  return h`<section class="org-lists" data-group="${o.id}"${shown ? '' : raw(' hidden')}>${lists}</section>`;
}

/** An organisation's own buttons in the menu ("Sign in", "Nodes"), shown while it is the one chosen. */
const orgTools = (o: Org, shown: boolean): Html =>
  o.held?.signIn || o.held?.nodes
    ? h`<div class="org-tools" data-tools="${o.id}"${shown ? '' : raw(' hidden')}>${o.held.signIn ? h`<button type="button" class="btn small" data-org="signin" data-name="${o.held.name}">Sign in</button>` : ''}${o.held.nodes ? h`<button type="button" class="btn small" data-org="nodes" data-name="${o.held.name}">Nodes</button>` : ''}</div>`
    : raw('');

/** An organisation on the rail: its initials on a tone, as a person's avatar. */
const mark = (title: string) => avatar(title, title);

/** The page shell: the rail, the navigation with the organisation menu, the content, the dialog host. */
export function layout(shell: Shell, content: Html, assets: AssetUrls): string {
  const v = shell.viewer;
  const list = orgList(shell.projects, shell.orgs, shell.far, shell.personal);
  const cur = chosen(list, shell.org, undefined);
  const rail = v && list.length > 1
    ? h`<aside class="rail" aria-label="Organisations">${list.map((o) => h`<a class="org-pick t${String(mark(o.title).tone)}${o.id === cur.id ? ' active' : ''}${o.held?.signIn ? ' sign-in' : ''}" href="/?org=${encodeURIComponent(o.id)}" data-org-id="${o.id}" title="${o.title}${o.held?.signIn ? ' — not signed in' : ''}"><span class="org-mark">${mark(o.title).initials}</span></a>`)}</aside>`
    : raw('');
  const menu = v
    ? h`<details class="org-menu"><summary><span class="name">${cur.title}</span><span class="caret" aria-hidden="true">▾</span></summary><div class="menu"><p class="viewer-line"><span class="viewer">${v.name ?? v.user}</span></p>${list.map((o) => orgTools(o, o.id === cur.id))}<button type="button" class="btn small" id="notify" title="Browser notifications for answers while this tab is in the background">Desktop notifications</button>${shell.consoleLink && shell.orgs?.add ? h`<a class="btn small" href="/console">Agent console</a>` : ''}${shell.orgs?.add ? h`<a class="btn small node-link" href="/node">Node</a><button type="button" class="btn small add-org" data-org="add">Add organisation</button>` : ''}<form method="post" action="/logout" class="inline"><input type="hidden" name="csrf" value="${v.csrf}"><button type="submit" class="btn small">Sign out</button></form></div></details>`
    : raw('');
  const ensembles = shell.ensembles?.map(e => h`<a class="home-link${shell.ensemble === e.path ? ' active' : ''}" href="${e.path}" title="Ensemble · ${e.slug}">${ICON.lock} <span class="private-name">${e.slug}</span>${e.peer ? h`<span class="far">${e.peer}</span>` : ''}</a>`) ?? [];
  const nav = v
    ? h`<nav class="side"><div class="side-head">${menu}<button type="button" class="icon nav-close" data-nav aria-label="Close" title="Close">✕</button></div><a class="home-link${shell.home ? ' active' : ''}" href="/">${ICON.home} Home</a>${ensembles}${list.map((o) => orgLists(o, o.id === cur.id, shell, v.user))}</nav>`
    : raw('');
  // A page that is not a conversation (Home, the page Node, a refusal) gets the same frame: a header, its body scrolling.
  const body = !v
    ? h`<main class="out-page" id="main">${content}</main>`
    : h`<main class="main" id="main">${shell.stream ? content : shell.map || shell.console ? h`<section class="page">${convHead(shell.title, '')}${content}</section>` : h`<section class="page">${convHead(shell.title, '')}<div class="feed page-body">${content}</div></section>`}</main>`;
  const cls = [v ? 'in' : 'out', rail.html ? 'has-rail' : '', shell.stream?.panel ? 'has-panel' : '', shell.home ? 'nav-home' : ''].filter(Boolean).join(' ');
  const s = shell.stream;
  const streamUrl = s ? `/stream?conv=${encodeURIComponent(s.conv)}${s.thread ? `&thread=${encodeURIComponent(s.thread)}` : ''}${s.panel ? `&panel=${encodeURIComponent(s.panel)}` : ''}` : '';
  // The stylesheet's id is the drawing library's (Cytoscape.js, the page *Map*): it inserts a <style> of its own unless
  // an element with that id exists, and the CSP (style-src 'self') would refuse it. Its one rule is in app.css
  // (OpenSpec topology-map D6). On every page, so that no page can lose it.
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<title>${h`${shell.title}`.html} · CoachAven</title>
${v ? h`<meta name="csrf" content="${v.csrf}">`.html : ''}
${streamUrl ? h`<meta name="stream" content="${streamUrl}">`.html : ''}
${shell.verbs?.length ? h`<meta name="verbs" content="${shell.verbs.join(' ')}">`.html : ''}
${shell.maxFileMb ? h`<meta name="max-file-mb" content="${shell.maxFileMb}">`.html : ''}
${shell.now ? h`<meta name="now" content="${shell.now}">`.html : ''}
${shell.refresh ? h`<meta http-equiv="refresh" content="0;url=${shell.refresh}">`.html : ''}
<link rel="stylesheet" href="${assets.css}" id="__________cytoscape_stylesheet">
<script src="${assets.head}"></script>
${shell.map ? h`<script src="${shell.map.library}" defer></script><script src="${assets.map}" defer></script>`.html : ''}
${shell.console ? h`<link rel="stylesheet" href="${assets.consoleCss}"><script src="${assets.console}" id="ac-client" data-tool-list="${assets.toolList}" defer></script>`.html : ''}
${shell.ensemble ? h`<link rel="stylesheet" href="${assets.ensembleCss}"><script src="${assets.ensemble}" defer></script>`.html : ''}
</head>
<body class="${cls}">
${rail.html}${nav.html}
${body.html}
<dialog id="dlg"><div class="dlg-head"><h2 id="dlg-title"></h2><button type="button" class="btn small" id="dlg-close">Close</button></div><div id="dlg-body"></div></dialog>
<div id="toast" hidden></div>
<script src="${assets.app}" defer></script>
</body>
</html>
`;
}
