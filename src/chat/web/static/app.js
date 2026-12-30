// The web chat's client (OpenSpec web-chat-driver, design D1; the frame of web-messenger-layout): a few hundred lines,
// no framework. It listens to the page's live stream and swaps fragments in, keeps each feed at its newest message,
// posts the composers, forwards button clicks as actions and dialog forms as submissions — all to same-origin
// endpoints with the session's CSRF token. Nothing here renders agent text: the server sends finished, sanitized HTML.
// A page holds one conversation, or a room and one of its threads in the panel beside it: everything that belongs to a
// conversation is found from its <section data-conv>, never by a page-wide id.
(function () {
  'use strict';
  var meta = function (name) { var m = document.querySelector('meta[name="' + name + '"]'); return m ? m.getAttribute('content') : null; };
  var csrf = meta('csrf');
  var streamUrl;
  var body = document.body;
  var main = document.getElementById('main');
  // What the page shows — read again after a thread is swapped in (`bindMain`, below), never cached past that.
  var sections = [], roomSection = null, threadSection = null, conv = null, thread = null, roomPath = '';
  function readMain() {
    streamUrl = meta('stream');
    sections = main ? Array.prototype.slice.call(main.querySelectorAll('section[data-conv]')) : [];
    roomSection = sections.filter(function (s) { return s.classList.contains('room'); })[0] || null;
    threadSection = sections.filter(function (s) { return s.hasAttribute('data-thread'); })[0] || null;
    conv = sections.length ? sections[0].getAttribute('data-conv') : null;
    thread = threadSection ? threadSection.getAttribute('data-thread') : null; // the thread this page shows, if any
    // A room's own address, whatever thread its panel shows: where a new thread opens and the feed's position is kept.
    roomPath = location.pathname.replace(/\/t\/[^/]+\/?$/, '').replace(/\/$/, '');
    seenKey = thread && conv ? conv + '#' + thread : (sections[0] && sections[0].classList.contains('private') ? conv : null);
  }
  var dlg = document.getElementById('dlg');
  var toastEl = document.getElementById('toast');
  var verbs = (meta('verbs') || '').split(' ').filter(Boolean);
  var maxFileMb = Number(meta('max-file-mb') || '20');
  var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches; // a touch keyboard: Enter is a new line
  var narrow = function () { return window.matchMedia && window.matchMedia('(max-width: 760px)').matches; };

  // ── the viewport (design D2): a browser whose keyboard does not resize the layout (Safari on iOS) gets the visual
  // viewport's height and offset, so the composer sits above the keyboard; at another zoom than 1 nothing is forced.
  var vv = window.visualViewport;
  function fitViewport() {
    if (!vv || Math.abs(vv.scale - 1) > 0.01) return;
    var r = document.documentElement.style;
    r.setProperty('--app-h', vv.height + 'px');
    r.setProperty('--app-top', vv.offsetTop + 'px');
  }
  if (vv && body.classList.contains('in')) { vv.addEventListener('resize', fitViewport); vv.addEventListener('scroll', fitViewport); fitViewport(); }

  // ── seen / unread (per browser, localStorage; OpenSpec web-chat-driver "Unread counts") ──
  // The server says when each message became news for this viewer (unread.ts) and stamps the page with its clock
  // (meta "now"); this browser keeps, per thread and per private conversation, the server time it last saw it at.
  // A room's sidebar link counts its threads with news after that, a feed item its messages, a private
  // conversation gets a dot, an organisation on the rail the sum of its own. Opening a thread (or the private page)
  // marks it seen; opening the room marks nothing.
  // "aven.since": the first page this browser loaded with counts — older news is not unread, so a new browser (or
  // the first load after this shipped) starts clean.
  var SEEN_KEY = 'aven.seen';
  var SINCE_KEY = 'aven.since';
  var SEEN_MAX = 1000; // entries kept; the oldest go first
  var CARD_NEWS = 20; // the server's cap per feed item (unread.ts): all of them unread shows "20+"
  var SIDEBAR_THREADS = 50; // the server's cap per room link (unread.ts)
  var serverNow = meta('now') || '';
  var latestAt = serverNow; // the newest server time this page has shown
  var seenKey = null;
  try { localStorage.removeItem('aven.folded'); } catch (e) {} // the collapsible groups this layout replaced
  function seenMap() { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}'); } catch (e) { return {}; } }
  var since = (function () { try { var s = localStorage.getItem(SINCE_KEY); if (!s && serverNow) { localStorage.setItem(SINCE_KEY, serverNow); s = serverNow; } return s || ''; } catch (e) { return ''; } })();
  function seenOf(m, key) { var s = m[key] || ''; return s > since ? s : since; }
  function markSeen(key, at) {
    if (!key || !at) return;
    try {
      var m = seenMap();
      if ((m[key] || '') >= at) return;
      m[key] = at;
      var keys = Object.keys(m);
      if (keys.length > SEEN_MAX) keys.sort(function (a, b) { return m[a] < m[b] ? -1 : 1; }).slice(0, keys.length - SEEN_MAX).forEach(function (k) { delete m[k]; });
      localStorage.setItem(SEEN_KEY, JSON.stringify(m));
    } catch (e) {}
    paintUnread();
  }
  function setBadge(el, text) {
    if (!el) return;
    var b = el.querySelector(':scope > .badge');
    if (!text) { if (b) b.remove(); return; }
    if (!b) { b = document.createElement('span'); b.className = 'badge'; el.appendChild(b); }
    b.textContent = text;
  }
  function words(s) { return (s || '').split(' ').filter(Boolean); }
  function paintUnread() {
    var m = seenMap();
    document.querySelectorAll('nav.side a[data-threads]').forEach(function (a) {
      var c = a.getAttribute('data-conv');
      var n = words(a.getAttribute('data-threads')).filter(function (p) {
        var i = p.indexOf('@'); var key = c + '#' + p.slice(0, i);
        return key !== seenKey && p.slice(i + 1) > seenOf(m, key);
      }).length;
      setBadge(a, n ? String(n) : '');
      a.title = n ? n + (n === 1 ? ' thread' : ' threads') + ' with new messages' : '';
    });
    document.querySelectorAll('nav.side a[data-last]').forEach(function (a) {
      var last = a.getAttribute('data-last') || '';
      var c = a.getAttribute('data-conv');
      a.classList.toggle('unread', !!last && last > seenOf(m, c) && c !== seenKey);
    });
    document.querySelectorAll('.feed-item[data-seen-key]').forEach(function (item) {
      var news = words(item.getAttribute('data-news'));
      var key = item.getAttribute('data-seen-key');
      var seen = seenOf(m, key);
      var n = key === seenKey ? 0 : news.filter(function (t) { return t > seen; }).length;
      item.classList.toggle('unread', n > 0);
      setBadge(item.querySelector('.replies'), n ? (n === news.length && n >= CARD_NEWS ? CARD_NEWS + '+' : n) + ' new' : '');
    });
    // An organisation on the rail carries the sum of its lists' unread, the hidden ones' included.
    document.querySelectorAll('.rail .org-pick[data-org-id]').forEach(function (pick) {
      var lists = Array.prototype.find.call(document.querySelectorAll('nav.side .org-lists[data-group]'), function (x) { return x.getAttribute('data-group') === pick.getAttribute('data-org-id'); });
      var n = 0;
      if (lists) {
        n = lists.querySelectorAll('a[data-last].unread').length;
        lists.querySelectorAll('a[data-threads] > .badge').forEach(function (b) { n += Number(b.textContent) || 0; });
      }
      setBadge(pick, n ? String(n) : '');
    });
  }
  // ── the organisations (design D4): a switch goes back to the last page this browser opened there ──
  var LAST_KEY = 'aven.last.';
  // Only a conversation's page is remembered: its address names its organisation. Home, the page Node or a 404 show
  // whichever one the browser chose last, so going back to one of them could land in another organisation.
  function rememberLast() {
    var shown = document.querySelector('nav.side .org-lists:not([hidden])');
    if (shown && sections.length) { try { localStorage.setItem(LAST_KEY + shown.getAttribute('data-group'), location.pathname); } catch (e) {} }
  }
  // A project may have moved to another organisation or a personal grant may have
  // expired since the last visit. Only restore pages still linked in this group.
  function listedPage(group, last) {
    if (!last) return false;
    var section = Array.prototype.find.call(document.querySelectorAll('nav.side .org-lists'), function (s) {
      return s.getAttribute('data-group') === group;
    });
    return !!section && Array.prototype.some.call(section.querySelectorAll('a[data-conv]'), function (a) {
      var path = a.getAttribute('href');
      return path === last || (a.hasAttribute('data-threads') && last.indexOf(path + '/t/') === 0);
    });
  }
  document.querySelectorAll('.rail .org-pick[data-org-id]').forEach(function (pick) {
    pick.addEventListener('click', function (e) {
      if (pick.classList.contains('active')) { e.preventDefault(); return; }
      var last = null;
      try { last = localStorage.getItem(LAST_KEY + pick.getAttribute('data-org-id')); } catch (err) {}
      if (listedPage(pick.getAttribute('data-org-id'), last)) { e.preventDefault(); location.href = last; }
    });
  });

  // ── Home's cheat-sheet: open on this browser's first visit, folded after (web-chat-driver "Home lists …") ──
  var manual = document.querySelector('details.manual');
  if (manual) { try { if (!localStorage.getItem('aven.manual.seen')) { manual.open = true; localStorage.setItem('aven.manual.seen', '1'); } } catch (e) {} }

  // ── the navigation on a narrow screen (design D6): a layer, opened from every header; Home opens with it ──
  if (body.classList.contains('nav-home') && narrow()) body.classList.add('nav-open');
  document.addEventListener('click', function (e) {
    var t = e.target instanceof Element ? e.target : null;
    if (t && t.closest('[data-nav]')) { body.classList.toggle('nav-open'); return; }
    // The organisation's menu closes on a click anywhere else.
    var menu = document.querySelector('details.org-menu[open]');
    if (menu && t && !t.closest('details.org-menu')) menu.open = false;
  });

  // ── browser notifications while the tab is hidden (opt-in: the 🔔 button asks for the permission) ──
  var notifyBtn = document.getElementById('notify');
  function paintNotify() { if (!notifyBtn) return; var on = window.Notification && Notification.permission === 'granted'; notifyBtn.classList.toggle('on', !!on); notifyBtn.textContent = on ? 'Notifications: on' : 'Notifications: off'; notifyBtn.title = on ? 'Answers notify you while this tab is in the background' : 'Turn on browser notifications for answers while this tab is in the background'; }
  if (notifyBtn) {
    if (!window.Notification) notifyBtn.hidden = true;
    else notifyBtn.addEventListener('click', function () { Notification.requestPermission().then(paintNotify); });
    paintNotify();
  }
  function notify(text) {
    if (!window.Notification || Notification.permission !== 'granted' || !document.hidden || !text) return;
    try { var n = new Notification('CoachAven', { body: text.slice(0, 160), tag: 'aven-' + (conv || 'home') }); n.onclick = function () { window.focus(); n.close(); }; } catch (e) {}
  }

  function sayIn(el, text) {
    if (!el) return false;
    el.textContent = text || '';
    el.hidden = !text;
    return true;
  }
  function toast(text, ms) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(function () { toastEl.hidden = true; }, ms || 3000);
  }

  function post(path, data) {
    return fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf': csrf || '' }, body: JSON.stringify(data), credentials: 'same-origin' })
      .then(function (r) {
        if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname); throw new Error('signed out'); }
        return r.json().then(function (j) { if (!r.ok) throw new Error(j && j.error ? j.error : ('HTTP ' + r.status)); return j; });
      });
  }

  // ── the feeds (design D3): each keeps its newest message in view while the viewer is at its end ──
  // `stuck`: the viewer is at the end. While stuck, anything that changes the feed's size — a message, a late image
  // or font, the keyboard — scrolls back to the end; while reading further up, a message shows "New messages".
  function feedOf(section) {
    var el = section && section.querySelector('[data-feed]');
    if (!el) return null;
    var btn = section.querySelector('.new-msgs');
    var f = { el: el, stuck: true, ro: null };
    // A scroll this code made is not the viewer leaving the end: its event lands after the feed may have grown (a
    // late font, the local times, a day line), and would read as "scrolled up". Only a scroll of the viewer's counts.
    var ours = 0;
    function jump() { ours = Date.now(); el.scrollTop = el.scrollHeight; }
    f.atEnd = function () { return el.scrollHeight - el.scrollTop - el.clientHeight < 80; };
    f.toEnd = function () { jump(); f.stuck = true; if (btn) btn.hidden = true; };
    f.arrived = function () { if (f.stuck) f.toEnd(); else if (btn) btn.hidden = false; };
    el.addEventListener('scroll', function () {
      if (Date.now() - ours < 250) { if (f.stuck && !f.atEnd()) jump(); return; }
      f.stuck = f.atEnd();
      if (f.stuck && btn) btn.hidden = true;
    }, { passive: true });
    if (btn) btn.addEventListener('click', f.toEnd);
    if (window.ResizeObserver) {
      var ro = f.ro = new ResizeObserver(function () { if (f.stuck) jump(); });
      ro.observe(el);
      if (el.firstElementChild) ro.observe(el.firstElementChild);
    }
    return f;
  }
  var feeds = [];
  function feedIn(section) { var i = sections.indexOf(section); return i >= 0 ? feeds[i] : null; }
  // A room's feed keeps where the viewer was across opening one of its threads: a page load (kept in sessionStorage)
  // or a swap (`kept`, handed over by `swapTo`).
  var POS_KEY = 'aven.feed.';
  var roomFeed = null;
  function roomPlace() { return roomFeed ? { top: roomFeed.el.scrollTop, stuck: roomFeed.stuck } : null; }
  function bindFeeds(kept) {
    feeds.forEach(function (f) { if (f && f.ro) f.ro.disconnect(); });
    feeds = sections.map(function (s) { return feedOf(s); });
    roomFeed = feedIn(roomSection);
    feeds.forEach(function (f) { if (f) f.toEnd(); });
    if (!roomFeed) return;
    if (!kept) { try { kept = JSON.parse(sessionStorage.getItem(POS_KEY + roomPath) || 'null'); } catch (e) {} }
    if (kept && !kept.stuck && typeof kept.top === 'number') { roomFeed.el.scrollTop = kept.top; roomFeed.stuck = roomFeed.atEnd(); }
  }
  window.addEventListener('pagehide', function () {
    var p = roomPlace();
    if (p) { try { sessionStorage.setItem(POS_KEY + roomPath, JSON.stringify(p)); } catch (e) {} }
  });

  // ── the thread panel's width (web-chat-driver "The thread panel's width is the viewer's"): the share of the page
  // the viewer dragged the divider to, and whether the thread takes it all — this browser's, kept for the next thread.
  // head.js applied both before the first paint; here they change. Double-click on the divider: back to the default.
  var PANEL_W = 'aven.panel.w';
  var PANEL_FULL = 'aven.panel.full';
  var MIN_SHARE = 0.25, MAX_SHARE = 0.8;
  var html = document.documentElement;
  var split = null, divider = null, expandBtn = null;
  function keepShare(f) { try { if (f) localStorage.setItem(PANEL_W, String(f)); else localStorage.removeItem(PANEL_W); } catch (e) {} }
  function setShare(f) {
    if (f === null) { html.style.removeProperty('--panel-w'); return null; }
    f = Math.min(MAX_SHARE, Math.max(MIN_SHARE, f));
    html.style.setProperty('--panel-w', (f * 100).toFixed(1) + '%');
    return f;
  }
  function isFull() { return html.classList.contains('panel-full'); }
  function setFull(on) {
    html.classList.toggle('panel-full', on);
    paintExpand();
    try { if (on) localStorage.setItem(PANEL_FULL, '1'); else localStorage.removeItem(PANEL_FULL); } catch (e) {}
  }
  function paintExpand() {
    if (!expandBtn) return;
    var on = isFull();
    expandBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    expandBtn.title = on ? 'Show the room beside the thread' : 'Thread on the whole width';
    expandBtn.setAttribute('aria-label', expandBtn.title);
  }
  function bindPanel() {
  split = main && main.querySelector('.split');
  divider = split && split.querySelector('.divider');
  expandBtn = threadSection && threadSection.querySelector('[data-expand]');
  paintExpand();
  if (split && divider) {
    var share = null;
    divider.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      divider.setPointerCapture(e.pointerId);
      body.classList.add('resizing');
      share = 0;
    });
    divider.addEventListener('pointermove', function (e) {
      if (share === null) return;
      var r = split.getBoundingClientRect();
      share = setShare((r.right - e.clientX) / r.width);
    });
    function endDrag() {
      if (share === null) return;
      body.classList.remove('resizing');
      if (share) keepShare(share);
      share = null;
    }
    divider.addEventListener('pointerup', endDrag);
    divider.addEventListener('pointercancel', endDrag);
    divider.addEventListener('dblclick', function () { setShare(null); keepShare(null); });
    // The keyboard: ← and → move the divider by a twentieth of the width, Home and End to the limits.
    divider.addEventListener('keydown', function (e) {
      var cur = threadSection.getBoundingClientRect().width / split.getBoundingClientRect().width;
      var to = e.key === 'ArrowLeft' ? cur + 0.05 : e.key === 'ArrowRight' ? cur - 0.05 : e.key === 'Home' ? MAX_SHARE : e.key === 'End' ? MIN_SHARE : null;
      if (to === null) return;
      e.preventDefault();
      keepShare(setShare(to));
    });
  }
  if (expandBtn) expandBtn.addEventListener('click', function () { setFull(!isFull()); });
  }
  // Escape: out of the whole width first; then, with nothing typed and no dialog or menu open, back to the room.
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !threadSection || e.defaultPrevented) return;
    if ((dlg && dlg.open) || document.querySelector('details.org-menu[open]')) return;
    var t = e.target;
    if (t instanceof HTMLTextAreaElement && t.value.trim()) return;
    if (isFull() && window.matchMedia && window.matchMedia('(min-width: 1201px)').matches) { setFull(false); return; }
    go(roomPath);
  });

  // ── times and days, in the viewer's own clock: the server writes UTC; each <time> gets the local hour, its title
  // the whole date, and a feed a line at each day's first message ("Today", "Yesterday", "Mon 14 Dec").
  function dayKey(d) { return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); }
  function dayLabel(d) {
    var now = new Date();
    var y = new Date(now); y.setDate(now.getDate() - 1);
    if (dayKey(d) === dayKey(now)) return 'Today';
    if (dayKey(d) === dayKey(y)) return 'Yesterday';
    var o = { weekday: 'short', day: 'numeric', month: 'short' };
    if (d.getFullYear() !== now.getFullYear()) o.year = 'numeric';
    return d.toLocaleDateString(undefined, o);
  }
  function paintTimes(root) {
    (root || document).querySelectorAll('time[datetime]').forEach(function (t) {
      var d = new Date(t.getAttribute('datetime'));
      if (isNaN(d)) return;
      t.textContent = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
      t.title = d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    });
  }
  function atOf(el) { var d = el && el.getAttribute && el.getAttribute('data-at'); return d ? new Date(d) : null; }
  // The line before `el` when its day is not the day of the message before it (a day line itself counts as a break).
  function paintDay(el) {
    if (!el || !el.classList.contains('msg')) return;
    var d = atOf(el);
    if (!d || isNaN(d)) return;
    var p = el.previousElementSibling;
    if (p && p.classList.contains('day')) { if (p.getAttribute('data-day') === dayKey(d)) return; p.remove(); p = el.previousElementSibling; }
    var pd = atOf(p);
    if (pd && !isNaN(pd) && dayKey(pd) === dayKey(d)) return;
    var line = document.createElement('div');
    line.className = 'day'; line.setAttribute('data-day', dayKey(d)); line.setAttribute('role', 'separator');
    line.textContent = dayLabel(d);
    el.parentNode.insertBefore(line, el);
  }
  function paintMain() {
    paintTimes(main);
    document.querySelectorAll('#messages > .msg, #threads > .msg').forEach(paintDay);
    document.querySelectorAll('#messages > .msg').forEach(paintRun); // a day's first message keeps its header
  }

  // ── fragments ──
  var RUN_MS = 5 * 60000; // look.ts RUN_MS: a run of one author's messages within it is drawn under one header
  function paintRun(el) {
    if (!el || !el.classList.contains('msg')) return;
    var p = el.previousElementSibling;
    var gap = p ? Date.parse(el.getAttribute('data-at')) - Date.parse(p.getAttribute('data-at')) : NaN;
    el.classList.toggle('cont', !!p && p.classList.contains('msg') && p.getAttribute('data-author') === el.getAttribute('data-author') && gap >= 0 && gap < RUN_MS);
  }
  function replaceOrAppend(containerId, elId, html) {
    var tmp = document.createElement('template');
    tmp.innerHTML = html.trim();
    var el = tmp.content.firstElementChild;
    if (!el) return;
    var cur = document.getElementById(elId);
    if (cur) cur.replaceWith(el);
    else {
      var box = document.getElementById(containerId);
      if (!box) return;
      var empty = box.querySelector('.empty');
      if (empty) empty.remove();
      box.appendChild(el);
    }
    paintTimes(el);
    paintDay(el);
    if (containerId === 'messages') { paintRun(el); paintRun(el.nextElementSibling); }
    return el;
  }

  // ── the stream ──
  var unread = 0;
  var baseTitle = document.title;
  function onVisible() {
    if (document.hidden) return;
    unread = 0; document.title = baseTitle; markSeen(seenKey, latestAt);
    // Back from the identity provider's page: the open sign-in dialog asks how it stands.
    var waiting = dlg && dlg.open && dlg.querySelector('form.org-form[data-again]');
    if (waiting) orgStep('signedin', formValues(waiting));
  }
  document.addEventListener('visibilitychange', onVisible);
  function noteActivity() { if (document.hidden) { unread++; document.title = '(' + unread + ') ' + baseTitle; } }

  // One stream per page: a swap closes the old one and opens the new page's (its `panel` names the new thread).
  var es = null;
  function openStream() {
    if (es) { es.close(); es = null; }
    if (!streamUrl || !window.EventSource) return;
    es = new EventSource(streamUrl);
    var state = document.getElementById('personal-state');
    if (state) {
      function unavailable() {
        var list = document.getElementById('messages');
        if (list) list.textContent = '';
        state.hidden = false;
        var threads = document.getElementById('threads');
        if (threads) threads.textContent = '';
        state.textContent = 'Conversation unavailable. Check access and connection.';
      }
      es.addEventListener('personal', function () { state.hidden = true; });
      es.addEventListener('unavailable', unavailable);
      es.addEventListener('error', unavailable);
    }
    es.addEventListener('msg', function (e) {
      var d = JSON.parse(e.data);
      replaceOrAppend('messages', 'msg-' + d.id, d.html);
      var f = feedIn(threadSection || sections[0]);
      if (f) f.arrived();
      noteActivity();
      if (!d.own) notify(d.text);
      if (d.at && d.at > latestAt) latestAt = d.at;
      if (!document.hidden) markSeen(seenKey, latestAt);
    });
    // A thread of the room, re-rendered: a new one goes under the newest, an old one changes in its place.
    es.addEventListener('thread', function (e) {
      var d = JSON.parse(e.data);
      replaceOrAppend('threads', 'thread-' + d.id, d.html);
      if (roomFeed) roomFeed.arrived();
      paintUnread();
      if (d.id !== thread) noteActivity(); // the panel's own thread notes its message instead
    });
    // The sidebar, live: a room's thread or a private conversation got news somewhere (unread.ts sideNews).
    es.addEventListener('side', function (e) {
      var d = JSON.parse(e.data);
      var a = Array.prototype.find.call(document.querySelectorAll('nav.side a[data-conv]'), function (x) { return x.getAttribute('data-conv') === d.conv; });
      if (!a || !d.at) return;
      if (d.root && a.hasAttribute('data-threads')) {
        var prev = '';
        var rest = words(a.getAttribute('data-threads')).filter(function (p) {
          var i = p.indexOf('@');
          if (p.slice(0, i) !== d.root) return true;
          prev = p.slice(i + 1);
          return false;
        });
        rest.unshift(d.root + '@' + (prev > d.at ? prev : d.at));
        a.setAttribute('data-threads', rest.slice(0, SIDEBAR_THREADS).join(' '));
      } else if (!d.root && a.hasAttribute('data-last') && d.at > (a.getAttribute('data-last') || '')) {
        a.setAttribute('data-last', d.at);
      }
      paintUnread();
    });
    // Another node's room: why nothing comes from there now, or nothing while it does (node-chat).
    // Once it does, "offline, nothing was sent" is no longer why the text still waits in a composer.
    es.addEventListener('state', function (e) {
      var why = JSON.parse(e.data).text;
      sayIn(document.getElementById('far-state'), why);
      if (!why) document.querySelectorAll('.composer .not-sent').forEach(function (n) { sayIn(n, ''); });
    });
    es.addEventListener('dialog', function (e) { showDialog(JSON.parse(e.data)); });
    es.onerror = function () { toast('Connection lost — reconnecting…', 2500); };
    var mine = es;
    es.onopen = function () { if (mine.wasDown) toast('Reconnected', 1500); mine.wasDown = true; };
  }

  // ── dialogs ──
  var openDialogId = null;
  function showDialog(d) {
    if (!dlg) return;
    if (openDialogId && openDialogId !== d.id && dlg.open) return; // one dialog at a time: a stale update does not replace a new one
    openDialogId = d.id;
    document.getElementById('dlg-title').textContent = d.title || '';
    document.getElementById('dlg-body').innerHTML = d.html || '';
    if (!dlg.open) dlg.showModal();
  }
  function closeDialog() { if (dlg && dlg.open) dlg.close(); openDialogId = null; }
  // The organisations' dialogs ("Add organisation", "Nodes", "Sign in"): a step goes to /dialog and its answer is the
  // next dialog, so they work on a page without a stream. One that changed the organisations redraws the page when read.
  var redraw = false;
  function formValues(form) { var v = {}; new FormData(form).forEach(function (x, k) { if (typeof x === 'string') v[k] = x; }); return v; }
  function orgStep(step, values) {
    return post('/dialog', { org: step, values: values })
      .then(function (r) { openDialogId = 'org'; redraw = redraw || !!r.dialog.changed; showDialog({ id: 'org', title: r.dialog.title, html: r.dialog.html }); })
      .catch(function (err) { toast(err.message, 6000); });
  }
  var closeBtn = document.getElementById('dlg-close');
  if (closeBtn) closeBtn.addEventListener('click', closeDialog);
  if (dlg) dlg.addEventListener('close', function () { openDialogId = null; if (redraw) location.reload(); });

  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (form.classList.contains('dialog-form')) {
      e.preventDefault();
      var values = {};
      var fd = new FormData(form);
      fd.forEach(function (v, k) {
        if (typeof v !== 'string') return;
        if (form.querySelectorAll('[name="' + k + '"][type="checkbox"]').length) {
          if (!Array.isArray(values[k])) values[k] = [];
          values[k].push(v);
        } else values[k] = v;
      });
      post('/dialog', { dialog: openDialogId, values: values, conv: conv, thread: thread })
        .then(function () { closeDialog(); toast('Sent'); })
        .catch(function (err) { toast(err.message); });
      return;
    }
    if (form.classList.contains('org-form')) {
      e.preventDefault();
      var ask = form.getAttribute('data-ask');
      if (ask && !window.confirm(ask)) return;
      orgStep(form.getAttribute('data-org'), formValues(form));
      return;
    }
    if (form.classList.contains('composer') && form.composer) {
      e.preventDefault();
      form.composer.send();
    }
  });

  // ── the composers: text, files (picked, dropped or pasted), `/` suggestions; one per conversation on the page ──
  function fmtSize(b) { return b < 1024 ? b + ' B' : b < 1048576 ? Math.round(b / 1024) + ' KB' : (b / 1048576).toFixed(1) + ' MB'; }
  function setupComposer(form) {
    var section = form.closest('section[data-conv]');
    var formConv = section ? section.getAttribute('data-conv') : conv;
    var formThread = form.getAttribute('data-thread');
    var ta = form.querySelector('textarea');
    var pendingEl = form.querySelector('.pending-files');
    var suggestEl = form.querySelector('.suggest');
    var notSent = form.querySelector('.not-sent');
    var input = form.querySelector('.file-input');
    var pending = []; // files picked but not sent yet
    function grow() { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, Math.round(window.innerHeight * 0.4)) + 'px'; }
    function paintPending() {
      if (!pendingEl) return;
      pendingEl.innerHTML = '';
      pending.forEach(function (f, i) {
        var li = document.createElement('li');
        li.textContent = '📎 ' + f.name + ' · ' + fmtSize(f.size) + ' ';
        var x = document.createElement('button'); x.type = 'button'; x.className = 'btn small'; x.textContent = '✕'; x.title = 'Remove';
        x.addEventListener('click', function () { pending.splice(i, 1); paintPending(); });
        li.appendChild(x);
        pendingEl.appendChild(li);
      });
      pendingEl.hidden = !pending.length;
    }
    // The limit is checked here, before any byte leaves the browser: the post is not sent and the file is named.
    function addFiles(list) {
      if (!input) { toast('Files cannot be sent to a project of another node', 5000); return; }
      Array.prototype.forEach.call(list, function (f) {
        if (!f || !f.name) return;
        if (f.size > maxFileMb * 1048576) { toast(f.name + ' is too large (limit ' + maxFileMb + ' MB)', 5000); return; }
        if (pending.length >= 10) { toast('At most 10 files per message', 4000); return; }
        pending.push(f);
      });
      paintPending();
    }
    function upload(f) {
      return fetch('/upload?conv=' + encodeURIComponent(formConv) + '&name=' + encodeURIComponent(f.name), { method: 'PUT', headers: { 'content-type': f.type || 'application/octet-stream', 'x-csrf': csrf || '' }, body: f, credentials: 'same-origin' })
        .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j && j.error ? j.error : ('HTTP ' + r.status)); return j.id; }); });
    }
    var attempt, prior;
    function send() {
      if (ta.disabled) return;
      var text = ta.value.trim();
      if (formConv && formConv.indexOf('personal:') === 0) {
        var draft = JSON.stringify([text,pending.map(function(f){return [f.name,f.size,f.lastModified];})]);
        if (prior !== draft) attempt = crypto.randomUUID();
        prior = draft;
      }
      if ((!text && !pending.length) || !formConv) return;
      ta.disabled = true;
      var far = formConv.indexOf('far:') === 0; // another node's project: its node answers, which may take a moment
      if (far) { sayIn(notSent, ''); toast('Sending…', 40000); }
      var files = pending.slice();
      var ids = [];
      var chain = Promise.resolve();
      files.forEach(function (f, i) {
        chain = chain.then(function () { toast('Uploading ' + (i + 1) + '/' + files.length + ': ' + f.name, 60000); return upload(f).then(function (id) { ids.push(id); }); });
      });
      chain
        .then(function () { return post('/post', { conv: formConv, thread: formThread, text: text, files: ids, requestId: attempt }); })
        .then(function (r) {
          prior = null;
          ta.value = '';
          ta.disabled = false;
          grow();
          pending = []; paintPending();
          if (toastEl) toastEl.hidden = true;
          if (!coarse) ta.focus();
          // A post in the room opens its thread, beside the room (or instead of it, on a narrow screen).
          if (!formThread && (far || formConv.indexOf('room:') === 0) && r.thread) go(roomPath + '/t/' + encodeURIComponent(r.thread));
          else { var f = feedIn(section); if (f) f.toEnd(); }
        })
        .catch(function (err) {
          ta.disabled = false;
          // The text is still there; in another node's room the reason stays beside it until the next try.
          if (sayIn(notSent, err.message)) toastEl.hidden = true; else toast(err.message, 5000);
        });
    }
    // `/verb` suggestions: a list over the box while the text is a lone slash-word; click or Tab completes.
    function paintSuggest() {
      if (!suggestEl) return;
      var m = /^\/([a-z]*)$/i.exec(ta.value);
      if (!m) { suggestEl.hidden = true; return; }
      var hits = verbs.filter(function (v) { return v.indexOf(m[1].toLowerCase()) === 0; });
      suggestEl.innerHTML = '';
      hits.forEach(function (v) {
        var li = document.createElement('li');
        var b = document.createElement('button'); b.type = 'button'; b.className = 'btn small'; b.textContent = '/' + v;
        b.addEventListener('click', function () { ta.value = '/' + v + ' '; suggestEl.hidden = true; ta.focus(); });
        li.appendChild(b); suggestEl.appendChild(li);
      });
      suggestEl.hidden = !hits.length;
    }
    ta.addEventListener('keydown', function (e) {
      if (e.key === 'Tab' && suggestEl && !suggestEl.hidden) { var first = suggestEl.querySelector('button'); if (first) { e.preventDefault(); first.click(); return; } }
      if (e.key === 'Escape' && suggestEl) suggestEl.hidden = true;
      // Enter sends where there is a keyboard; on a touch keyboard it is a new line and ➤ sends (design D9).
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !coarse) { e.preventDefault(); send(); }
    });
    ta.addEventListener('input', function () { paintSuggest(); grow(); });
    ta.addEventListener('paste', function (e) { var items = e.clipboardData && e.clipboardData.files; if (items && items.length) { e.preventDefault(); addFiles(items); } });
    // The keyboard opening shrinks the feed: the ResizeObserver keeps it at its end while the viewer was there.
    if (input) input.addEventListener('change', function () { addFiles(input.files); input.value = ''; });
    form.addEventListener('dragover', function (e) { e.preventDefault(); form.classList.add('drop'); });
    form.addEventListener('dragleave', function () { form.classList.remove('drop'); });
    form.addEventListener('drop', function (e) { e.preventDefault(); form.classList.remove('drop'); if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files); });
    form.composer = { send: send, ta: ta };
  }
  function bindComposers() {
  var composers = Array.prototype.slice.call(main.querySelectorAll('form.composer'));
  composers.forEach(setupComposer);
  // Where to type first: the thread's composer when the page shows one, else the conversation's. Not on a touch screen,
  // where focusing opens the keyboard over what the person came to read.
  var firstComposer = (threadSection && threadSection.querySelector('form.composer')) || composers[0];
  if (firstComposer && !coarse) firstComposer.composer.ta.focus({ preventScroll: true });
  }

  // ── a touch screen: a tap on a thread's message in the feed opens the thread (there is no hover to show the way) ──
  if (coarse) document.addEventListener('click', function (e) {
    var t = e.target instanceof Element ? e.target : null;
    var item = t && t.closest('.feed-item');
    if (!item || t.closest('a, button, input, textarea, label, summary, pre, .actions, .card')) return;
    if (String(window.getSelection && window.getSelection()) !== '') return;
    var to = item.querySelector('a.replies');
    if (to) go(to.getAttribute('href'));
  });

  // ── actions ──
  document.addEventListener('click', function (e) {
    var org = e.target instanceof Element ? e.target.closest('button[data-org]') : null;
    if (org) return void orgStep(org.getAttribute('data-org'), org.hasAttribute('data-name') ? { org: org.getAttribute('data-name') } : {});
    var copy = e.target instanceof Element ? e.target.closest('button[data-copy]') : null;
    if (copy) {
      var field = copy.parentElement.querySelector('textarea');
      field.select();
      if (navigator.clipboard) navigator.clipboard.writeText(field.value).then(function () { toast('Copied'); }, function () {});
      return;
    }
    // The copy icon of a code block, a quote or a card (webformat.ts COPY_BUTTON): its block's text as shown — the
    // icon itself is CSS, so innerText leaves it out.
    var block = e.target instanceof Element ? e.target.closest('button[data-copy-block]') : null;
    if (block) {
      var text = block.parentElement.innerText.replace(/\n+$/, '');
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { toast('Copied'); }, function () { toast('Could not copy'); });
      return;
    }
    var btn = e.target instanceof Element ? e.target.closest('button[data-action]') : null;
    if (!btn) return;
    e.preventDefault();
    if (btn.classList.contains('confirm') && !window.confirm('Are you sure? This cannot be undone.')) return;
    // The conversation and thread a button is in: its message's, in the section it is drawn in. A thread's root in the
    // room's feed is its own thread; a click inside a dialog (a ticket's buttons) has neither, and the page is the context.
    var article = btn.closest('article.msg');
    var sec = btn.closest('section[data-conv]');
    var inThread = article ? (article.getAttribute('data-thread') || (sec && sec.classList.contains('room') ? article.getAttribute('data-id') : null)) : null;
    var data = { action: btn.getAttribute('data-action'), value: btn.getAttribute('data-value') || '', sig: btn.getAttribute('data-sig') || '', conv: sec ? sec.getAttribute('data-conv') : conv, thread: inThread || (sec ? sec.getAttribute('data-thread') : thread), msg: article ? article.getAttribute('data-id') : null };
    btn.disabled = true;
    post('/action', data)
      .then(function (r) {
        btn.disabled = false;
        // A press on a page with no stream (a proposal on the page Node): what it answered, then the page as it now is.
        if (r && r.reply) toast(r.reply, 6000);
        if (r && r.reload) setTimeout(function () { location.reload(); }, r.reply ? 4000 : 0);
      })
      .catch(function (err) { btn.disabled = false; toast(err.message, 5000); });
  });
  // ── a thread swapped in (web-chat-driver "A thread opens without a page load"): opening, changing or closing a
  // thread of the room on screen fetches that page as it would load, puts its <main> in place of this one and binds it
  // again — the navigation, the rail, the scroll of the room's feed and the browser's history stay; the stream is
  // reopened for the new thread. Anything else is a page load, and so is a swap that fails.
  var shownPath = location.pathname;
  function bindMain(kept) {
    readMain();
    shownPath = location.pathname;
    baseTitle = document.title.replace(/^\(\d+\) /, '');
    latestAt = meta('now') || latestAt;
    paintUnread();
    markSeen(seenKey, latestAt);
    rememberLast();
    bindPanel();
    paintMain();
    bindFeeds(kept);
    bindComposers();
    openStream();
  }
  function roomOfPath(path) { return path.replace(/\/t\/[^/]+\/?$/, '').replace(/\/$/, ''); }
  function sameRoom(url) { return !!roomSection && url.origin === location.origin && roomOfPath(url.pathname) === roomPath; }
  var swapping = 0;
  function swapTo(path, push) {
    var n = ++swapping;
    var kept = roomPlace();
    fetch(path, { credentials: 'same-origin', headers: { accept: 'text/html' } })
      .then(function (r) { if (!r.ok || r.redirected) throw new Error('not this page'); return r.text(); })
      .then(function (text) {
        if (n !== swapping) return; // a later click won
        var doc = new DOMParser().parseFromString(text, 'text/html');
        var next = doc.getElementById('main');
        if (!next || !next.querySelector('section.room')) throw new Error('not a room');
        ['stream', 'now'].forEach(function (k) {
          var cur = document.querySelector('meta[name="' + k + '"]');
          var got = doc.querySelector('meta[name="' + k + '"]');
          if (cur && got) cur.setAttribute('content', got.getAttribute('content'));
          else if (got) document.head.appendChild(got.cloneNode());
          else if (cur) cur.remove();
        });
        body.classList.toggle('has-panel', doc.body.classList.contains('has-panel'));
        document.title = doc.title;
        if (push) history.pushState({ swap: true }, '', path);
        main.innerHTML = next.innerHTML;
        bindMain(kept);
      })
      .catch(function () { location.href = path; });
  }
  function go(path) {
    var url = new URL(path, location.href);
    if (sameRoom(url) && window.DOMParser && history.pushState) { if (url.pathname !== location.pathname) swapTo(url.pathname, true); }
    else location.href = url.pathname;
  }
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target instanceof Element ? e.target.closest('a[href]') : null;
    if (!a || a.target || a.hasAttribute('download') || !main || !main.contains(a)) return;
    var url = new URL(a.getAttribute('href'), location.href);
    if (url.pathname === location.pathname || !sameRoom(url) || !window.DOMParser || !history.pushState) return;
    e.preventDefault();
    swapTo(url.pathname, true);
  });
  // Back and forward: within the room, the page swapped again; a hash jump (the thread's title) changes nothing.
  window.addEventListener('popstate', function () {
    if (location.pathname === shownPath) return;
    if (sameRoom(new URL(location.href))) swapTo(location.pathname, false); else location.reload();
  });
  if (history.replaceState) history.replaceState({ swap: true }, '');
  bindMain();
  // Other pages need just the time of the last answer. An open private page gets
  // the conversation from its own stream, and a background tab need not poll.
  // Opening the operator console must not contact a holder until a node is selected.
  var personalLink = !/^\/console\/?$/i.test(location.pathname) && document.querySelector('nav.side a[data-personal]');
  if (personalLink && personalLink.getAttribute('data-conv') !== conv) {
    var checking = false;
    function checkPersonal() {
      if (document.hidden || checking || !personalLink.isConnected) return;
      checking = true;
      fetch('/api/personal/activity?conv=' + encodeURIComponent(personalLink.getAttribute('data-conv')), { credentials: 'same-origin' })
        .then(function (r) {
          if (r.status === 404 || r.status === 401 || r.status === 403) personalLink.remove();
          if (r.ok) return r.json();
        })
        .then(function (d) {
          if (d) personalLink.setAttribute('data-last', d.at);
          paintUnread();
        }).catch(function () {}).finally(function () { checking = false; });
    }
    checkPersonal();
    document.addEventListener('visibilitychange', checkPersonal);
    setInterval(checkPersonal, 30000);
  }
})();
