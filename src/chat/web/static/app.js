// The web chat's client (OpenSpec web-chat-driver, design D1): a few hundred lines, no framework. It
// listens to the page's live stream and swaps fragments in, posts the composer, forwards button clicks
// as actions and dialog forms as submissions — all to same-origin endpoints with the session's CSRF
// token. Nothing here renders agent text: the server sends finished, sanitized HTML.
(function () {
  'use strict';
  var meta = function (name) { var m = document.querySelector('meta[name="' + name + '"]'); return m ? m.getAttribute('content') : null; };
  var csrf = meta('csrf');
  var streamUrl = meta('stream');
  var main = document.getElementById('main');
  var section = main && main.querySelector('[data-conv]');
  var conv = section ? section.getAttribute('data-conv') : null;
  var thread = section ? section.getAttribute('data-thread') : null;
  var dlg = document.getElementById('dlg');
  var toastEl = document.getElementById('toast');
  var verbs = (meta('verbs') || '').split(' ').filter(Boolean);
  var maxFileMb = Number(meta('max-file-mb') || '20');

  // ── seen / unread (per browser, localStorage; OpenSpec web-chat-driver "Unread counts") ──
  // The server says when each message became news for this viewer (unread.ts) and stamps the page with its clock
  // (meta "now"); this browser keeps, per thread and per private conversation, the server time it last saw it at.
  // A room's sidebar link counts its threads with news after that, a thread card its messages, a private
  // conversation gets a dot. Opening a thread (or the private page) marks it seen; opening the room marks nothing.
  // "aven.since": the first page this browser loaded with counts — older news is not unread, so a new browser (or
  // the first load after this shipped) starts clean.
  var SEEN_KEY = 'aven.seen';
  var SINCE_KEY = 'aven.since';
  var SEEN_MAX = 1000; // entries kept; the oldest go first
  var CARD_NEWS = 20; // the server's cap per card (unread.ts): all of them unread shows "20+"
  var SIDEBAR_THREADS = 50; // the server's cap per room link (unread.ts)
  var serverNow = meta('now') || '';
  var latestAt = serverNow; // the newest server time this page has shown
  var seenKey = thread && conv ? conv + '#' + thread : (section && section.classList.contains('private') ? conv : null);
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
    document.querySelectorAll('.thread-card[data-seen-key]').forEach(function (card) {
      var news = words(card.getAttribute('data-news'));
      var seen = seenOf(m, card.getAttribute('data-seen-key'));
      var n = news.filter(function (t) { return t > seen; }).length;
      var title = card.querySelector('.title');
      card.classList.toggle('unread', n > 0);
      if (title) setBadge(title, n ? (n === news.length && n >= CARD_NEWS ? CARD_NEWS + '+' : n) + ' new' : '');
    });
    // An organisation's heading carries the sum of its links' unread; app.css shows it while the group is collapsed.
    document.querySelectorAll('nav.side details.org').forEach(function (g) {
      var n = g.querySelectorAll('a[data-last].unread').length;
      g.querySelectorAll('a[data-threads] > .badge').forEach(function (b) { n += Number(b.textContent) || 0; });
      setBadge(g.querySelector('summary'), n ? String(n) : '');
    });
  }
  // Which organisations' groups are collapsed: this browser's own, kept across pages and reloads.
  var FOLDED_KEY = 'aven.folded';
  function folded() { try { var f = JSON.parse(localStorage.getItem(FOLDED_KEY) || '[]'); return Array.isArray(f) ? f : []; } catch (e) { return []; } }
  document.querySelectorAll('nav.side details.org').forEach(function (g) {
    var id = g.getAttribute('data-group');
    if (folded().indexOf(id) >= 0) g.open = false;
    g.addEventListener('toggle', function () {
      var f = folded().filter(function (x) { return x !== id; });
      if (!g.open) f.push(id);
      try { localStorage.setItem(FOLDED_KEY, JSON.stringify(f)); } catch (e) {}
    });
  });
  paintUnread();
  markSeen(seenKey, latestAt);

  // ── browser notifications while the tab is hidden (opt-in: the 🔔 button asks for the permission) ──
  var notifyBtn = document.getElementById('notify');
  function paintNotify() { if (!notifyBtn) return; var on = window.Notification && Notification.permission === 'granted'; notifyBtn.classList.toggle('on', !!on); notifyBtn.textContent = on ? '🔔 On' : '🔔 Notify'; }
  if (notifyBtn) {
    if (!window.Notification) notifyBtn.hidden = true;
    else notifyBtn.addEventListener('click', function () { Notification.requestPermission().then(paintNotify); });
    paintNotify();
  }
  function notify(text) {
    if (!window.Notification || Notification.permission !== 'granted' || !document.hidden || !text) return;
    try { var n = new Notification('CoachAven', { body: text.slice(0, 160), tag: 'aven-' + (conv || 'home') }); n.onclick = function () { window.focus(); n.close(); }; } catch (e) {}
  }

  function sayIn(id, text) {
    var el = document.getElementById(id);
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

  function post(path, body) {
    return fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf': csrf || '' }, body: JSON.stringify(body), credentials: 'same-origin' })
      .then(function (r) {
        if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname); throw new Error('signed out'); }
        return r.json().then(function (j) { if (!r.ok) throw new Error(j && j.error ? j.error : ('HTTP ' + r.status)); return j; });
      });
  }

  // ── fragments ──
  function replaceOrAppend(containerId, elId, html) {
    var tmp = document.createElement('template');
    tmp.innerHTML = html.trim();
    var el = tmp.content.firstElementChild;
    if (!el) return;
    var cur = document.getElementById(elId);
    if (cur) { cur.replaceWith(el); return el; }
    var box = document.getElementById(containerId);
    if (!box) return;
    var empty = box.querySelector('.empty');
    if (empty) empty.remove();
    if (containerId === 'threads') box.prepend(el); else box.appendChild(el);
    return el;
  }
  function nearBottom() { return (window.innerHeight + window.scrollY) >= (document.body.offsetHeight - 240); }
  function scrollBottom() { window.scrollTo(0, document.body.scrollHeight); }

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

  if (streamUrl && window.EventSource) {
    var es = new EventSource(streamUrl);
    es.addEventListener('msg', function (e) {
      var d = JSON.parse(e.data);
      var stick = nearBottom();
      replaceOrAppend('messages', 'msg-' + d.id, d.html);
      if (stick) scrollBottom();
      noteActivity();
      if (!d.own) notify(d.text);
      if (d.at && d.at > latestAt) latestAt = d.at;
      if (!document.hidden) markSeen(seenKey, latestAt);
    });
    es.addEventListener('thread', function (e) {
      var d = JSON.parse(e.data);
      var el = replaceOrAppend('threads', 'thread-' + d.id, d.html);
      // Fresh activity moves the thread to the top, as the server orders them.
      var box = document.getElementById('threads');
      if (el && box && box.firstElementChild !== el) box.prepend(el);
      paintUnread();
      noteActivity();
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
    // Once it does, "offline, nothing was sent" is no longer why the text still waits in the composer.
    es.addEventListener('state', function (e) { var why = JSON.parse(e.data).text; sayIn('far-state', why); if (!why) sayIn('not-sent', ''); });
    es.addEventListener('dialog', function (e) { showDialog(JSON.parse(e.data)); });
    es.onerror = function () { toast('Connection lost — reconnecting…', 2500); };
    es.onopen = function () { if (es.wasDown) toast('Reconnected', 1500); es.wasDown = true; };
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
    if (form.id === 'composer') {
      e.preventDefault();
      send(form);
    }
  });

  // ── the composer: text, files (picked, dropped or pasted), `/` suggestions ──
  var pending = []; // files picked but not sent yet
  var pendingEl = document.getElementById('pending');
  function fmtSize(b) { return b < 1024 ? b + ' B' : b < 1048576 ? Math.round(b / 1024) + ' KB' : (b / 1048576).toFixed(1) + ' MB'; }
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
    if (!document.getElementById('file-input')) { toast('Files cannot be sent to a project of another node', 5000); return; }
    Array.prototype.forEach.call(list, function (f) {
      if (!f || !f.name) return;
      if (f.size > maxFileMb * 1048576) { toast(f.name + ' is too large (limit ' + maxFileMb + ' MB)', 5000); return; }
      if (pending.length >= 10) { toast('At most 10 files per message', 4000); return; }
      pending.push(f);
    });
    paintPending();
  }
  function upload(f) {
    return fetch('/upload?conv=' + encodeURIComponent(conv) + '&name=' + encodeURIComponent(f.name), { method: 'PUT', headers: { 'content-type': f.type || 'application/octet-stream', 'x-csrf': csrf || '' }, body: f, credentials: 'same-origin' })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j && j.error ? j.error : ('HTTP ' + r.status)); return j.id; }); });
  }
  function send(form) {
    var ta = form.querySelector('textarea');
    var text = ta.value.trim();
    if ((!text && !pending.length) || !conv) return;
    ta.disabled = true;
    var far = conv.indexOf('far:') === 0; // another node's project: its node answers, which may take a moment
    if (far) { sayIn('not-sent', ''); toast('Sending…', 40000); }
    var files = pending.slice();
    var ids = [];
    var chain = Promise.resolve();
    files.forEach(function (f, i) {
      chain = chain.then(function () { toast('Uploading ' + (i + 1) + '/' + files.length + ': ' + f.name, 60000); return upload(f).then(function (id) { ids.push(id); }); });
    });
    chain
      .then(function () { return post('/post', { conv: conv, thread: thread, text: text, files: ids }); })
      .then(function (r) {
        ta.value = '';
        ta.disabled = false;
        pending = []; paintPending();
        if (toastEl) toastEl.hidden = true;
        ta.focus();
        // A top-level room post opens its thread: go there.
        if (!thread && (far || conv.indexOf('room:') === 0) && r.thread) location.href = location.pathname.replace(/\/$/, '') + '/t/' + encodeURIComponent(r.thread);
        else scrollBottom();
      })
      .catch(function (err) {
        ta.disabled = false;
        // The text is still there; in another node's room the reason stays beside it until the next try.
        if (sayIn('not-sent', err.message)) toastEl.hidden = true; else toast(err.message, 5000);
      });
  }
  // `/verb` suggestions: a list under the textarea while the text is a lone slash-word; click or Tab completes.
  var suggestEl = document.getElementById('suggest');
  function paintSuggest(ta) {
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
  var composer = document.getElementById('composer');
  if (composer) {
    var ta = composer.querySelector('textarea');
    ta.addEventListener('keydown', function (e) {
      if (e.key === 'Tab' && suggestEl && !suggestEl.hidden) { var first = suggestEl.querySelector('button'); if (first) { e.preventDefault(); first.click(); return; } }
      if (e.key === 'Escape' && suggestEl) suggestEl.hidden = true;
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(composer); }
    });
    ta.addEventListener('input', function () { paintSuggest(ta); });
    ta.addEventListener('paste', function (e) { var items = e.clipboardData && e.clipboardData.files; if (items && items.length) { e.preventDefault(); addFiles(items); } });
    var input = document.getElementById('file-input');
    if (input) input.addEventListener('change', function () { addFiles(input.files); input.value = ''; });
    composer.addEventListener('dragover', function (e) { e.preventDefault(); composer.classList.add('drop'); });
    composer.addEventListener('dragleave', function () { composer.classList.remove('drop'); });
    composer.addEventListener('drop', function (e) { e.preventDefault(); composer.classList.remove('drop'); if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files); });
    ta.focus();
  }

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
    var article = btn.closest('article.msg');
    var body = { action: btn.getAttribute('data-action'), value: btn.getAttribute('data-value') || '', sig: btn.getAttribute('data-sig') || '', conv: conv, thread: thread || (article ? article.getAttribute('data-thread') : null), msg: article ? article.getAttribute('data-id') : null };
    // A click inside a dialog (a ticket's buttons) has no message element; the dialog is the context.
    btn.disabled = true;
    post('/action', body)
      .then(function (r) {
        btn.disabled = false;
        // A press on a page with no stream (a proposal on the page Node): what it answered, then the page as it now is.
        if (r && r.reply) toast(r.reply, 6000);
        if (r && r.reload) setTimeout(function () { location.reload(); }, r.reply ? 4000 : 0);
      })
      .catch(function (err) { btn.disabled = false; toast(err.message, 5000); });
  });

  if (thread || (conv && conv.indexOf('pc:') === 0)) scrollBottom();
})();
