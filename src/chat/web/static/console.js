// The page carries only a node snapshot. Instruction text is fetched on demand from
// the operator endpoint and rendered as text. No draft or prompt goes in browser storage.
(function () {
  'use strict';
  const get = id => document.getElementById('ac-' + id);
  const data = JSON.parse(get('data').textContent);
  const root = document.getElementById('agent-console');
  const content = get('content'), scroll = get('scroll'), dialog = get('dialog');
  const csrf = document.querySelector('meta[name=csrf]').content;
  const query = new URLSearchParams(location.search);
  const projects = data.projects;
  const labels = new Map(data.tools.map((row, i) => [row, i]));
  const imported = new Map();
  const project = slug => projects.find(p => p.slug === slug);
  const first = projects.find(p => !p.team);
  const canPreview = data.operator && !!first;
  let active = project(query.get('project')) ?? first ?? projects[0];
  let view = query.get('view') === 'tools' || !canPreview || active?.team ? 'tools' : 'start';
  const date = at => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const narrow = matchMedia('(max-width: 860px)');

  // Do not interpret values from MCP, the project registry or a proposal as markup.
  function el(tag, cls, ...children) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    node.append(...children.filter(c => c !== undefined && c !== null && c !== false));
    return node;
  }
  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use');
    svg.setAttribute('class', 'ac-icon');
    svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', '#ac-icon-' + name);
    svg.append(use);
    return svg;
  }
  const div = (cls, ...children) => el('div', cls, ...children);
  const small = text => el('span', 'ac-small', text);
  const label = text => el('div', 'ac-label', text);
  const badge = (text, tone = '') => el('span', 'ac-badge ' + tone, text);
  const hint = text => el('p', 'ac-hint', text);
  const stack = (...items) => div('ac-stack', ...items);
  const line = (...items) => div('ac-line', ...items);
  const empty = (title, text) => div('ac-empty', el('strong', '', title), hint(text));
  function button(text, fn, cls = 'ac-btn') {
    const b = el('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }
  function tab(text, on, fn, glyph, count) {
    const b = button(text, fn, 'ac-tab');
    b.setAttribute('aria-pressed', String(on));
    if (glyph) b.prepend(icon(glyph));
    if (count !== undefined) b.append(badge(count));
    return b;
  }
  function select(title, value, options, fn) {
    const s = el('select', 'ac-input');
    s.setAttribute('aria-label', title);
    for (const [id, name] of options) s.add(new Option(name, id));
    s.value = value;
    s.addEventListener('change', () => fn(s.value));
    return s;
  }
  function url(params) {
    const next = new URLSearchParams();
    for (const [key, val] of Object.entries(params)) if (val) next.set(key, val);
    history.replaceState(null, '', '/console?' + next);
  }
  function status(msg, tone = '') {
    const box = get('status');
    box.className = 'ac-note ' + tone;
    box.textContent = msg;
    box.hidden = !msg;
  }
  async function post(path, body, signal) {
    const response = await fetch('/api/console/' + path, {
      method: 'POST', mode: 'same-origin', cache: 'no-store', signal,
      headers: { 'Content-Type': 'application/json', 'X-CSRF': csrf }, body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => ({}));
    if (response.status === 401 || response.status === 403) {
      drafts.clear();
      if (dialog.open) dialog.close();
      // A revoked session must not leave the previous project visible.
      root.replaceChildren(empty('Access changed', 'Reopen the agent console to check your session and permissions.'));
    }
    if (!response.ok) throw new Error(response.status === 413 ? 'Preview too large. Shorten the draft or example.' :
      result.error || 'Could not load the console. Try again.');
    return result;
  }
  function modal(title, ...children) {
    const heading = el('h2', '', title);
    heading.id = 'ac-dialog-title';
    dialog.replaceChildren(div('ac-between', heading, button('Close', () => dialog.close())), ...children);
    dialog.showModal();
  }
  function header() {
    const nav = get('views');
    nav.replaceChildren();
    if (canPreview) nav.append(tab('Agent start', view === 'start', () => {
      if (view === 'start') return;
      if (active.team) active = first;
      openStart(active);
    }, 'bot'));
    nav.append(tab('Tools', view === 'tools', () => {
      if (view !== 'tools') openTools();
    }, 'boxes', data.tools.length));
    const title = view === 'start' ? 'Agent start' : 'Tool catalogue';
    const desc = [data.node, projects.length + ' projects', date(data.at)].join(' · ');
    const right = line(data.pending && badge('Reload pending', 'warn'), data.operator ? badge('Operator', 'good') : badge('Viewer'),
      button('Refresh', () => location.reload()));
    get('heading').replaceChildren(stack(el('h2', '', title), small(desc)), right);
    status(data.pending ? 'Files on disk changed. This snapshot uses the loaded configuration.' :
      !data.operator ? 'Viewing connections. A node operator can also inspect instructions and agent feedback.' : '', data.pending ? 'warn' : '');
  }

  // One project draft across all entry points. Examples and trigger instructions
  // are scoped to a single route. Refreshing or leaving the page discards all three.
  const drafts = new Map();
  const draftKey = (slug, field, id) => JSON.stringify([slug, field, field === 'projectDraft' ? '' : id]);
  const draft = (slug, field, id) => drafts.get(draftKey(slug, field, id));
  let routeId = query.get('entry') || undefined;
  let otherId = query.get('with') || undefined;
  let mode = ['text', 'compare'].includes(query.get('mode')) ? query.get('mode') : 'layers';
  let request, english = false;
  function preview(slug, id, signal) {
    return post('start', {
      slug, route: id, projectDraft: draft(slug, 'projectDraft'), routeDraft: draft(slug, 'routeDraft', id),
      sample: draft(slug, 'sample', id), english: id === 'youtrack' && english,
    }, signal);
  }
  function openStart(p, id) {
    if (!data.operator || !p || p.team) return;
    if (active !== p || view !== 'start') {
      mode = 'layers';
      otherId = undefined;
    }
    active = p;
    routeId = id;
    view = 'start';
    header();
    renderStart(true);
  }
  const routeOf = v => v.routes.find(r => r.id === v.route);
  const routeState = s => ({ configured: 'Configured', off: 'Inactive', template: 'Example' })[s];
  const stateTag = r => badge(routeState(r.state), r.state === 'configured' ? 'good' : r.state === 'off' ? 'warn' : '');
  const source = v => v.project.source === 'markdown' ? 'projects.d/' + v.slug + '.md' : 'projects.config.json · systemPrompt';
  const edited = v => draft(v.slug, 'projectDraft') !== undefined || draft(v.slug, 'routeDraft', v.route) !== undefined;
  async function renderStart(top = false, rendered) {
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    const slug = active.slug;
    content.setAttribute('aria-busy', 'true');
    if (top) {
      scroll.scrollTop = 0;
      content.replaceChildren(div('ac-card ac-pad', hint('Loading instructions for ' + slug + '…')));
    }
    try {
      const current = rendered ?? await preview(slug, routeId, signal);
      if (signal.aborted) return;
      routeId = current.route;
      const others = current.routes.filter(r => r.id !== routeId);
      if (!others.length) mode = mode === 'compare' ? 'layers' : mode;
      if (!others.some(r => r.id === otherId)) otherId = (others.find(r => r.id === 'youtrack' || r.id === 'asana') ?? others[0])?.id;
      const compare = mode === 'compare' ? await preview(slug, otherId, signal) : undefined;
      if (signal.aborted) return;
      url({ project: slug, entry: routeId, mode: mode !== 'layers' && mode, with: compare && otherId });
      const main = div('ac-card ac-detail', startIntro(current));
      const changeMode = name => { mode = name; renderStart(); };
      main.append(div('ac-tabs',
        tab('Layers', mode === 'layers', () => changeMode('layers')),
        tab('Assembled text', mode === 'text', () => changeMode('text')),
        others.length && tab('Compare', mode === 'compare', () => changeMode('compare')) || null));
      const body = div('ac-body');
      if (current.redacted || compare?.redacted) body.append(div('ac-note warn', 'Sensitive values were masked. Check drafts against the original source before using them.'));
      if (compare) body.append(comparison(current, compare, others));
      else if (mode === 'text') body.append(assembled(current));
      else body.append(layers(current));
      body.append(versions(current.sessions, current.project.version));
      main.append(body);
      content.replaceChildren(div('ac-start', startNav(current), main));
    } catch (e) {
      if (signal.aborted) return;
      content.replaceChildren(div('ac-card ac-pad', empty('Preview unavailable', e.message),
        line(button('Try again', () => renderStart(true)), button('Reset preview', () => {
          for (const key of drafts.keys()) if (JSON.parse(key)[0] === slug) drafts.delete(key);
          routeId = undefined; mode = 'layers'; renderStart(true);
        }))));
    } finally {
      if (!signal.aborted) content.setAttribute('aria-busy', 'false');
    }
  }

  function routeIcon(route) {
    const k = route.kind;
    if (k === 'hook') return ['net', 'purple', 'Instructions + payload'];
    if (k === 'asana') return ['listing', 'rose', 'For developers'];
    if (k === 'youtrack') return ['listing', 'good', 'For support'];
    if (k === 'review') return ['direct', '', 'GitHub pull request'];
    if (k === 'task' || k === 'report') return ['listing', '', 'Scheduled'];
    return ['bot', 'blue', 'User message'];
  }
  const glyph = (name, tone = '') => div('ac-glyph ' + tone, icon(name));
  function startNav(v) {
    const choices = projects.filter(p => !p.team).map(p => [p.slug, p.slug]);
    const pick = select('Project', active.slug, choices, slug => openStart(project(slug)));
    const chooseRoute = id => { routeId = id; renderStart(true); };
    const dropdown = select('Entry point', routeId, v.routes.map(r => {
      // Put the distinguishing name first on a narrow phone, even when two hooks share a prefix.
      const name = r.id.startsWith('hook/') ? r.id.slice(5) + ' · Webhook' : r.title;
      return [r.id, r.state === 'configured' ? name : name + ' · ' + routeState(r.state)];
    }), chooseRoute);
    dropdown.classList.add('ac-only-mobile');
    const list = div('ac-routes');
    for (const r of v.routes) {
      const [symbol, tone, subtitle] = routeIcon(r);
      const b = button(stack(el('strong', '', r.title), small(r.state === 'configured' ? subtitle : routeState(r.state))),
        () => chooseRoute(r.id), 'ac-route');
      b.prepend(glyph(symbol, tone));
      b.setAttribute('aria-pressed', String(v.route === r.id));
      if (r.id === v.route) b.append(icon('arrow'));
      list.append(b);
    }
    const meta = [active.agent, active.driver, active.model, active.effort].filter(Boolean).map(s => badge(s));
    const count = data.tools.filter(t => t.links.some(l => l.project === v.slug)).length;
    return el('aside', 'ac-card ac-sidebar',
      stack(label('Project'), pick, line(...meta)), stack(label('Entry point'), dropdown, list),
      button('Project tools · ' + count + ' →', () => openTools(active.slug), 'ac-btn ac-soft'));
  }
  function startIntro(v) {
    const r = routeOf(v);
    return div('ac-intro',
      div('ac-between', stack(label(data.node + ' · ' + active.slug + ' · New session'), el('h2', '', r.title)),
        line(v.surface && !['web', 'slack', 'teams', 'whatsapp'].includes(r.kind) && badge('Example · ' + v.surface),
          v.files && badge('File delivery'), edited(v) && badge('Draft', 'purple'), stateTag(r))),
      div('ac-pair', stack(label('Starts when'), r.condition), stack(label('Expected response'), r.result)));
  }
  function fold(title, subtitle, kind, body, open = false) {
    const summary = el('summary', '', stack(el('strong', '', title), small(subtitle)), badge(kind, kind === 'Config' ? 'blue' : ''), icon('arrow'));
    const details = el('details', 'ac-fold', summary, div('ac-fold-body', ...body));
    details.open = open;
    return details;
  }
  const section = (title, tag) => div('ac-between ac-section', el('h3', '', title), tag);
  const pre = text => el('pre', 'ac-text', text);
  const sampleNote = 'Synthetic input. Thread links, attachments, prior conversations and past run summaries are omitted. Host home and file roots use placeholders.';
  function layers(v) {
    const r = routeOf(v);
    const projectBody = [
      hint(v.project.source === 'markdown' ? 'Loaded from Markdown. This file takes precedence over systemPrompt in JSON.' :
        v.project.source === 'json' ? 'Loaded from systemPrompt in the project registry.' : 'No project instruction loaded. You can try a Markdown draft.'),
      ...editable(v, 'projectDraft', v.project.value),
    ];
    const repoDocs = active.agent === 'codex' ? 'AGENTS.md · CLAUDE.md · MEMORY.md' : 'CLAUDE.md · MEMORY.md';
    const items = [
      section('When a session opens', badge('Project')),
      fold('Base instructions', 'src/prompt.ts · ' + (active.driver === 'host' ? 'buildHostSystemPrompt' : 'buildSystemPrompt'), 'Code', [pre(v.base)]),
      fold('Project instructions', v.project.source === 'none' ? 'projects.d/' + v.slug + '.md' : source(v), 'Config', projectBody, true),
      fold('Repository rules & memory', repoDocs, 'Context', [
        hint('Repository instructions depend on the working directory. This preview does not open the checkout or read memory.'),
        hint(active.agent === 'codex'
          ? 'When the shared MEMORY.md index is available, CoachAven adds an excerpt before the first message and again when it changes. It is reference data.'
          : 'Claude loads project memory itself when available.'),
        line(...active.repos.map(repo => badge(repo))),
      ]),
    ];
    if (v.mcp.length) items.push(fold('Tool instructions', v.mcp.map(t => t.server).join(' · '), 'MCP', [
      hint(active.agent === 'codex' ? 'Codex receives these as tool namespace descriptions.' : 'Claude receives these in the MCP handshake.'),
      ...v.mcp.flatMap(t => [label(t.server), pre(t.instructions)]), button('See project tools →', () => openTools(v.slug)),
    ]));
    items.push(section('On the first turn', badge(r.title)), hint(sampleNote));
    if (r.field) items.push(fold('Trigger instructions', r.field, 'Config', editable(v, 'routeDraft', v.instruction), true));
    if (v.sample !== undefined) items.push(fold('Example input', r.kind === 'hook' ? 'Webhook body' : 'Message or ticket text', 'Example',
      editable(v, 'sample', v.sample), draft(v.slug, 'sample', v.route) !== undefined));
    items.push(fold('First message', r.source, 'Code', [englishSwitch(v), pre(v.turn)], true));
    return div('ac-layers', ...items);
  }
  function englishSwitch(v) {
    if (v.english === undefined) return;
    const input = el('input');
    input.type = 'checkbox';
    input.checked = english;
    input.onchange = () => { english = input.checked; renderStart(); };
    return el('label', 'ac-check', input, 'Simulate a tagger requesting English');
  }
  function assembled(v) {
    const handoff = active.agent === 'codex' ? 'Codex · developerInstructions' : 'Claude · --append-system-prompt';
    return div('ac-layers', hint(sampleNote), section('System instructions', badge(draft(v.slug, 'projectDraft') ? 'Draft' : 'Loaded')),
      small(handoff),
      pre(v.system), ...v.mcp.map(t => fold('MCP instructions', t.server, 'Separate', [pre(t.instructions)])),
      section('First message', line(badge(routeOf(v).title), draft(v.slug, 'routeDraft', v.route) && badge('Draft', 'purple'))),
      englishSwitch(v), pre(v.turn),
      hint('Repository files, memory and provider-specific instructions can add context at runtime.'));
  }
  function comparison(a, b, others) {
    const pick = select('Compare with', b.route, others.map(r => [r.id, r.title]), id => { otherId = id; renderStart(); });
    const same = a.system === b.system;
    const column = v => {
      const r = routeOf(v);
      return div('ac-compare-col', line(el('h3', '', r.title), stateTag(r), edited(v) && badge('Draft', 'purple')),
        label('Starts when'), div('', r.condition), label('Expected response'), div('', r.result),
        !same && fold('System instructions', 'src/prompt.ts', 'Code', [pre(v.system)]),
        label('First message'), small(r.source), englishSwitch(v), pre(v.turn));
    };
    return div('ac-layers', div('ac-between ac-section', el('h3', '', 'Compare with'), pick),
      same ? fold('Shared system instructions', 'Identical in both examples', 'Same', [pre(a.system)]) :
        div('ac-note', 'System instructions differ. File delivery settings can vary by entry point.'),
      hint(sampleNote), div('ac-compare', column(a), column(b)));
  }
  function versions(s, version) {
    const latest = s.latest.map(entry => div('ac-between', small(date(entry.at)),
      line(badge(entry.current ? 'Current' : 'Earlier', entry.current ? 'good' : 'warn'),
        el('code', '', entry.project), el('code', '', entry.system))));
    return fold('Session versions', s.matching + ' current · ' + s.previous + ' earlier · ' + s.unknown + ' unknown', 'History', [
      hint('Compares the loaded project instruction (' + version + ') with the last open recorded for each saved session. A draft does not change it.'),
      latest.length && label('Recent opens · Project / System') || null, ...latest,
      hint('Older sessions have no fingerprint. The full system version also includes runtime context.'),
    ]);
  }

  function editable(v, field, original) {
    const example = field === 'sample', project = field === 'projectDraft';
    const key = draftKey(v.slug, field, v.route);
    const value = drafts.get(key) ?? original;
    const name = project ? 'Project instructions' : example ? 'Example input' : 'Trigger instructions';
    const actions = line(button(example ? 'Change example' : 'Edit draft', () => {
      const area = el('textarea', 'ac-input');
      area.value = value;
      area.maxLength = 48000;
      area.spellcheck = false;
      area.setAttribute('aria-label', name);
      const note = hint(''), diff = div('ac-diff');
      const use = button(example ? 'Preview example' : 'Preview draft', async () => {
        use.disabled = area.readOnly = true;
        const id = v.route;
        const edits = { slug: v.slug, route: id, projectDraft: draft(v.slug, 'projectDraft'),
          routeDraft: draft(v.slug, 'routeDraft', id), sample: draft(v.slug, 'sample', id), english: id === 'youtrack' && english, [field]: area.value };
        // Validate and render successfully before replacing a working draft. Failure
        // (including the HTTP byte limit) leaves both the previous state and editor intact.
        try {
          const check = await post('start', edits);
          if (!dialog.open || !area.isConnected) return;
          if (!example && area.value === original) drafts.delete(key);
          else drafts.set(key, area.value);
          dialog.close();
          await renderStart(false, check);
        } catch (e) {
          note.textContent = e.message;
          use.disabled = area.readOnly = false;
        }
      }, 'ac-btn ac-primary');
      const update = () => {
        use.disabled = !area.value.trim() || area.value === value;
        note.textContent = area.value.length.toLocaleString() + ' / 48,000';
        if (example || area.value === original) return diff.replaceChildren();
        // Keep a changed region legible even for a long project Markdown file.
        const before = original.split('\n'), after = area.value.split('\n');
        let i = 0, end = 0;
        while (i < before.length && before[i] === after[i]) i++;
        while (end < Math.min(before.length, after.length) - i && before.at(-1 - end) === after.at(-1 - end)) end++;
        diff.replaceChildren(label('Changed lines · ' + (i + 1)), ...[before, after].map((lines, index) =>
          el('pre', index ? 'good' : 'rose', lines.slice(i, lines.length - end).map(s => (index ? '+ ' : '− ') + s).join('\n'))));
      };
      area.oninput = update;
      update();
      modal(name + ' · ' + v.slug, hint(example ? 'Use fictional data only.' : 'The draft stays in this tab. The node only renders a preview.'),
        area, div('ac-between', note, use), diff);
      area.focus();
    }, 'ac-btn ac-soft'));
    if (drafts.has(key)) {
      if (!example) {
        const save = el('a', 'ac-btn', 'Download draft');
        save.download = v.slug + (project ? '.draft.md' : '-' + v.route.replace(/[^A-Za-z0-9._-]/g, '-') + '.draft.txt');
        save.onclick = () => {
          const href = URL.createObjectURL(new Blob([value], { type: 'text/plain;charset=utf-8' }));
          save.href = href;
          setTimeout(() => URL.revokeObjectURL(href), 30000);
        };
        save.href = '#';
        actions.append(save);
      }
      actions.append(button('Reset', () => { drafts.delete(key); renderStart(); }));
    }
    return [value && pre(value), actions, !example && drafts.has(key) &&
      hint('Draft only. Download before leaving the page. No session or configuration has changed.')];
  }

  // Names are deliberately not keys. A direct MCP entry, a shared tool and two
  // organisations' views of another node can all have exactly the same label.
  const kinds = {
    shared: ['Shared', 'server', 'good'], remote: ['Remote', 'net', 'purple'],
    direct: ['Direct MCP', 'direct', ''], builtin: ['Built in', 'bot', 'blue'],
    memory: ['Memory', 'listing', 'good'], unknown: ['Unresolved', 'alert', 'warn'],
  };
  const inbox = [
    ...data.proposals.map((p, index) => ({ ...p, index })),
    ...data.needs.map(n => ({ ...n, label: n.entry + ' · ' + n.method, idea: true })),
  ];
  const byCell = new Map(), byRow = new Map();
  for (const item of inbox) {
    const key = item.row + '/' + item.project;
    if (!byCell.has(key)) byCell.set(key, []);
    byCell.get(key).push(item);
    if (!byRow.has(item.row)) byRow.set(item.row, []);
    byRow.get(item.row).push(item);
  }
  const linkFor = (row, p) => row.links.find(l => l.project === p?.slug);
  const related = (row, p) => !!linkFor(row, p) || !!row.eligible?.includes(p?.slug);
  const links = (row, p) => byCell.get(labels.get(row) + '/' + p?.slug) ?? [];
  const problems = data.tools.filter(row => row.problem);
  const indexedTools = () => data.tools.map((row, i) => {
    const items = byRow.get(i) ?? [];
    const search = [row.name, row.entry, row.holder, row.org, row.scope, ...(row.methods ?? []),
      ...row.links.flatMap(l => [l.project, ...(l.methods ?? []), ...(l.sources ?? [])]),
      ...items.flatMap(t => [t.project, t.label, t.goal])].join(' ').toLowerCase();
    return { row, items, search, priority: items.length ? 0 : row.problem ? 1 : 2 };
  }).sort((a, b) => a.priority - b.priority);
  let tools = indexedTools();
  let group = ['requests', 'issues'].includes(query.get('list')) ? query.get('list') : 'catalogue';
  let filter = view === 'tools' && project(query.get('project')) ? query.get('project') : '';
  let scope = ['connected', 'available'].includes(query.get('scope')) ? query.get('scope') : '';
  let focused = query.get('tool');
  let term = data.tools.find(t => t.mapId === focused)?.name ?? query.get('q') ?? '', kind = '', chosen, selected;
  let mobileDetail = narrow.matches && !!focused && data.tools.filter(t => t.mapId === focused).length === 1;
  let previousFocus;
  const sourceLine = row => [row.scope || row.holder, row.org, kinds[row.kind][0]].filter(Boolean).join(' · ');
  function toolName(row) {
    const [, name, tone] = kinds[row.kind];
    return div('ac-tool-name', glyph(name, tone), stack(el('code', '', row.name), small(sourceLine(row))));
  }
  function openTools(slug = '') {
    request?.abort();
    view = 'tools';
    filter = slug;
    scope = filter ? 'connected' : '';
    group = 'catalogue';
    focused = null;
    term = kind = '';
    chosen = selected = undefined;
    mobileDetail = false;
    scroll.scrollTop = 0;
    header();
    renderTools();
  }
  function tabs() {
    const choose = name => {
      group = name; chosen = selected = undefined;
      focused = null; term = kind = filter = scope = ''; mobileDetail = false;
      renderTools();
    };
    return div('ac-tabs',
      tab('Catalogue', group === 'catalogue', () => choose('catalogue'), 'boxes', tools.length),
      tab('Requests', group === 'requests', () => choose('requests'), 'bot', inbox.length),
      tab('Check', group === 'issues', () => choose('issues'), 'alert', problems.length));
  }
  function renderTools() {
    content.setAttribute('aria-busy', 'false');
    const list = div('ac-card ac-catalogue', tabs());
    const grid = div('ac-tools', list, el('aside', 'ac-card ac-inspector'));
    content.replaceChildren(grid);
    if (group === 'requests') {
      list.append(div('ac-request-list'));
      paintRequests();
    } else {
      const search = el('input', 'ac-input');
      search.type = 'search';
      search.placeholder = 'Tool, method or project';
      search.setAttribute('aria-label', search.placeholder);
      search.value = term;
      search.oninput = () => { focused = null; term = search.value; chosen = selected = undefined; paintMatrix(); };
      const from = select('Source', kind, [['', 'All sources'], ...Object.entries(kinds).map(([id, [title]]) => [id, title])],
        k => { kind = k; chosen = selected = undefined; paintMatrix(); });
      const pick = select('Filter by project', filter, [['', 'All projects'], ...projects.map(p => [p.slug, p.slug])],
        slug => {
          filter = slug; scope = '';
          active = project(slug) ?? active; chosen = selected = undefined; paintMatrix();
        });
      list.append(div('ac-filters', el('label', 'ac-search', icon('search'), search), from, pick), div('ac-scope'), div('ac-matrix'));
      paintMatrix();
    }
  }
  function cell(row, p) {
    const link = linkFor(row, p);
    const requests = links(row, p);
    if (requests.some(r => !r.idea)) return ['Request', 'blue'];
    if (requests.length) return ['Idea', 'purple'];
    if (!link) return related(row, p) ? ['Off', ''] : null;
    if (row.problem) return ['Check', 'warn'];
    if (row.kind === 'direct') return ['Direct', ''];
    if (row.risky) return ['Approval', 'warn'];
    if (link.calls === 'restricted') return ['Limited', 'warn'];
    return ['On', 'good'];
  }
  function choose(row, p, request, b) {
    chosen = row;
    selected = request;
    active = p ?? active;
    previousFocus = b;
    mobileDetail = narrow.matches;
    paintDetail();
    const grid = content.querySelector('.ac-tools');
    for (const tr of grid.querySelectorAll('tr[data-row]')) {
      const current = data.tools[Number(tr.dataset.row)] === row;
      tr.classList.toggle('ac-selected', current);
      for (const btn of tr.querySelectorAll('button[data-project]'))
        btn.setAttribute('aria-pressed', String(current && btn.dataset.project === active?.slug));
    }
    for (const btn of grid.querySelectorAll('.ac-request-list button')) btn.setAttribute('aria-pressed', String(btn === b));
    if (mobileDetail) {
      scroll.scrollTop = 0;
      grid.querySelector('.ac-back').focus({ preventScroll: true });
    }
  }
  function paintMatrix() {
    const word = term.trim().toLowerCase();
    const scoped = project(filter);
    const pool = tools.filter(({ row, search, items }) => (!kind || row.kind === kind) &&
      (!focused || row.mapId === focused) && (group !== 'issues' || row.problem) &&
      (search.includes(word) || imported.get(row)?.names.some(n => n.toLowerCase().includes(word))) &&
      (!scoped || linkFor(row, scoped) || items.some(i => i.project === filter) || related(row, scoped)));
    const options = content.querySelector('.ac-scope');
    options.replaceChildren();
    let rows = pool;
    if (scoped) {
      const connected = pool.filter(({ row }) => linkFor(row, scoped));
      const available = pool.filter(({ row }) => row.eligible?.includes(filter) && !row.problem);
      if (scope === 'connected') rows = connected;
      if (scope === 'available') rows = available;
      const option = (text, name, count) => {
        const b = button(text + ' · ' + count, () => {
          scope = name; chosen = selected = undefined; paintMatrix();
          options.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
        }, 'ac-chip');
        b.setAttribute('aria-pressed', String(scope === name));
        return b;
      };
      options.append(option('All', '', pool.length), option('Connected', 'connected', connected.length),
        option('Available', 'available', available.length));
    }
    const columns = scoped ? [scoped] : projects;
    if (!rows.some(r => r.row === chosen)) {
      chosen = rows[0]?.row;
      if (chosen) active = scoped ?? defaultProject(chosen) ?? active;
    }
    // Keep typed search text local. A drill-down from the map can supply a tool name.
    url({ view, project: filter, scope: scoped && scope, tool: focused, list: group !== 'catalogue' && group });
    const panel = content.querySelector('.ac-matrix');
    panel.replaceChildren();
    if (!rows.length) panel.append(group === 'issues' && !problems.length
      ? empty('No known configuration issues', 'This checks missing settings and saved replies. No MCP health probe runs here.')
      : empty('No matching tools', 'Try another project, source or search term.'));
    else {
      const table = el('table');
      table.setAttribute('aria-label', 'Tool connections by project');
      const head = el('tr', '', el('th', '', 'Tool / source'));
      for (const p of columns) {
        const th = el('th', '', p.slug); th.scope = 'col'; head.append(th);
      }
      const body = el('tbody');
      for (const { row, items } of rows) {
        const tr = el('tr', row === chosen ? 'ac-selected' : '');
        tr.dataset.row = labels.get(row);
        const title = button(toolName(row), e => choose(row, scoped ?? defaultProject(row), undefined, e.currentTarget), 'ac-row-button');
        const summary = scoped && cell(row, scoped);
        title.append(summary ? badge(...summary) : items.length ? badge(items[0].idea ? 'Idea' : 'Request', items[0].idea ? 'purple' : 'blue') :
          row.problem ? badge('Check', 'warn') : badge(row.links.length + ' linked'));
        const th = el('th', '', title); th.scope = 'row'; tr.append(th);
        for (const p of columns) {
          const value = cell(row, p);
          if (!value) {
            tr.append(el('td', '', '—'));
            continue;
          }
          const b = button(badge(...value), e => choose(row, p, undefined, e.currentTarget), 'ac-cell');
          b.setAttribute('aria-label', [row.name, sourceLine(row), p.slug, value[0]].join(' · '));
          b.dataset.project = p.slug;
          b.setAttribute('aria-pressed', String(row === chosen && active === p));
          tr.append(el('td', '', b));
        }
        body.append(tr);
      }
      table.append(el('thead', '', head), body);
      panel.append(table);
    }
    paintDetail();
  }
  function defaultProject(row) {
    const item = byRow.get(labels.get(row))?.[0];
    return project(item?.project) ?? project(row.links[0]?.project) ?? projects.find(p => related(row, p));
  }
  function paintRequests() {
    url({ view, list: group });
    const list = content.querySelector('.ac-request-list');
    if (!inbox.includes(selected)) selected = inbox[0];
    chosen = data.tools[selected?.row];
    active = project(selected?.project) ?? active;
    if (!inbox.length) list.append(empty('Nothing waiting for you', 'Agent proposals appear here when you can decide them. Operators can also review missing methods.'));
    for (const item of inbox) {
      const card = button(stack(el('strong', '', item.label), small([item.node || data.node, item.project, item.goal].filter(Boolean).join(' · '))),
        e => choose(data.tools[item.row], project(item.project), item, e.currentTarget), 'ac-request');
      card.setAttribute('aria-pressed', String(item === selected));
      card.prepend(glyph(item.idea ? 'idea' : 'bot', item.idea ? 'purple' : 'blue'));
      card.append(badge(item.idea ? item.planned ? 'Planned' : 'Idea ×' + item.count : 'Decision', item.idea ? 'purple' : 'blue'));
      list.append(card);
    }
    paintDetail();
  }

  function backToList() {
    mobileDetail = false;
    paintDetail();
    previousFocus?.focus();
  }
  function paintDetail() {
    const grid = content.querySelector('.ac-tools');
    grid.classList.toggle('ac-show-detail', mobileDetail);
    const panel = grid.querySelector('.ac-inspector');
    panel.scrollTop = 0;
    panel.replaceChildren(button('← Back to list', backToList, 'ac-btn ac-back'));
    if (!chosen && !selected) {
      panel.append(empty('Inspect a connection', 'Choose a tool or a project cell to see access, functions and requests.'));
      return;
    }
    const row = chosen;
    const pending = selected ? [selected] : links(row, active);
    if (row) {
      const connected = row.links.map(l => button(l.project, () => {
        if (group === 'requests' || filter && filter !== l.project) {
          filter = ''; group = 'catalogue'; selected = undefined;
          active = project(l.project); renderTools();
        } else choose(row, project(l.project));
      }, 'ac-chip' + (l.project === active?.slug ? ' current' : '')));
      panel.append(toolName(row));
      if (row.transport) panel.append(line(badge(row.transport === 'remote' ? 'HTTP MCP' : row.transport === 'command' ? 'Local command' : 'Gateway MCP')));
      if (row.problem) panel.append(div('ac-note warn', row.problem));
      panel.append(connected.length ? line(small('Connected'), ...connected) : hint('No local project connected.'));
    }
    for (const r of pending) panel.append(requestPanel(r));
    if (!row) return;
    const ll = linkFor(row, active);
    const eligible = projects.filter(p => related(row, p));
    if (eligible.length) {
      const pick = select('Inspect project', active?.slug, eligible.map(p => [p.slug, p.slug]), slug => {
        active = project(slug);
        if (group === 'requests' || filter && filter !== slug) {
          filter = ''; group = 'catalogue'; selected = undefined;
          renderTools();
        } else choose(row, active);
      });
      if (group === 'requests') pick.disabled = true;
      const access = stack(div('ac-between', label('Project'), pick));
      if (ll) {
        const why = {
          direct: 'Direct MCP connection. Its own credentials govern calls.',
          project: 'A project rule allows calls. Session rules may still apply.',
          restricted: 'Connected. No project-wide call grant. Check the rules for the individual session.',
          holder: 'Connected. The holder checks access again on each call.',
        };
        access.append(div('', why[ll.calls] || 'Supplied by CoachAven when the session opens.'));
      } else access.append(div('', 'Not connected to this project.'));
      if (row.risky) access.append(badge('Every call requires approval', 'warn'));
      if (active && !active.team && data.operator) access.append(button('Inspect agent start →', () => openStart(active), 'ac-link'));
      if (!pending.some(item => !item.idea)) access.append(connection(row, active, ll));
      panel.append(access);
    } else panel.append(hint('No local project can use this entry in its current organisation.'));
    panel.append(functions(row, ll), extend(row, active, ll));
  }
  function requestPanel(item) {
    const card = div('ac-case', line(icon(item.idea ? 'idea' : 'bot'), el('strong', '', item.project + ' · propose_change')));
    if (item.goal) card.append(div('', item.goal));
    if (!item.idea) {
      card.append(get('card-' + item.index).content.cloneNode(true));
    } else {
      card.append(el('h3', '', item.label), small('Requested ' + item.count + ' × · ' + date(item.last)),
        hint('A suggestion only. Planning it grants no access and installs no code.'));
      const row = data.tools[item.row];
      if (!row) card.append(hint('This connection has changed since the request.'));
      else if ((linkFor(row, project(item.project))?.methods ?? row.methods)?.includes(item.method))
        card.append(div('ac-note warn', 'Already listed. Check access and whether the agent started before the method was available.'));
      const act = async action => {
        const buttons = card.querySelectorAll('button');
        buttons.forEach(b => b.disabled = true);
        try {
          await post('need', { id: item.id, action });
          if (action === 'plan') item.planned = true;
          else {
            for (const list of [inbox, byCell.get(item.row + '/' + item.project), byRow.get(item.row)]) list.splice(list.indexOf(item), 1);
            tools = indexedTools();
            selected = undefined;
            mobileDetail = false;
          }
          renderTools();
        } catch (e) {
          card.append(div('ac-note warn', e.message));
          buttons.forEach(b => b.disabled = false);
        }
      };
      card.append(line(item.planned ? badge('Planned', 'purple') : button('Plan', () => act('plan'), 'ac-btn ac-primary'),
        button('Dismiss', () => act('dismiss'))));
    }
    return card;
  }
  function connection(row, p, link) {
    if (!['shared', 'memory', 'remote'].includes(row.kind) || p.team || !data.operator) return hint('This entry is managed at its source.');
    if (!data.revision || data.pending) return hint('Changes unavailable. Check CONFIG_WRITES and the loaded configuration.');
    if (!link && row.problem) return hint('Resolve the issue above before connecting.');
    if (!link && data.tools.some(t => t.kind === 'direct' && t.name === row.name && t.scope === p.slug))
      return hint('A direct MCP entry already uses this name.');
    const title = link ? 'Disconnect' : 'Connect';
    return button(title + ' ' + row.entry, () => {
      const before = p.tools;
      const after = link ? before.filter(t => t !== row.entry) : [...before, row.entry];
      const result = div('');
      const apply = button(title, async () => {
        apply.disabled = true;
        try {
          const outcome = await post('tools', { slug: p.slug, entry: row.entry, action: link ? 'unplug' : 'plug', revision: data.revision });
          result.replaceChildren(div('ac-note good', outcome.text), button('Refresh console', () => location.reload(), 'ac-btn ac-primary'));
          apply.remove();
          status('The configuration changed. Refresh the console to see the loaded connections.', 'warn');
          data.revision = undefined;
          paintDetail();
        } catch (e) {
          result.replaceChildren(div('ac-note warn', e.message));
          apply.disabled = false;
        }
      }, 'ac-btn ac-primary');
      modal(title + ' ' + row.entry + ' · ' + p.slug,
        hint('This changes the project’s shared tools on ' + data.node + '. New sessions use the new list. Call permissions stay in force.'),
        label('Before'), pre(before.join(', ') || '—'), label('After'), pre(after.join(', ') || '—'), result, apply);
    }, 'ac-btn ac-soft');
  }
  function functions(row, link) {
    const uploaded = imported.get(row);
    const names = uploaded?.names ?? link?.methods ?? row.methods;
    const block = stack(line(label('Functions'), names && badge(names.length)));
    if (names?.length) block.append(line(...names.map(name => el('code', 'ac-method', name))));
    else block.append(hint(names ? 'No functions advertised.' : !data.operator ?
      'Only operators can inspect saved MCP function names.' : 'No listing on file. Opening the console does not start a process or call the tool.'));
    if (row.at) block.append(small((row.kind === 'remote' ? 'Holder reply · ' : 'Last tool listing · ') + date(row.at)));
    if (uploaded) {
      block.append(line(badge(uploaded.partial ? 'Partial list from file' : 'List from file', 'purple'),
        button('Forget file', () => { imported.delete(row); paintDetail(); })),
        hint('Local to this tab. The node has not verified these names.'));
    } else if (data.operator && !names && ['direct', 'shared', 'remote'].includes(row.kind)) {
      const file = el('input');
      file.type = 'file';
      file.accept = 'application/json,.json';
      file.hidden = true;
      const note = hint('View a saved tools/list JSON response locally, up to 2 MB. No file is sent to the node.');
      const pick = button('Open local tools/list', () => file.click());
      file.onchange = async () => {
        const input = file.files?.[0];
        if (!input) return;
        pick.disabled = true;
        try {
          if (input.size > 2 * 1024 * 1024) throw new Error('Choose a file up to 2 MB.');
          const { readToolList } = await import(get('client').dataset.toolList);
          const methods = readToolList(JSON.parse(await input.text()));
          if (file.isConnected) { imported.set(row, methods); paintDetail(); }
        } catch (e) {
          note.textContent = e instanceof SyntaxError ? 'The file is not valid JSON.' : e.message;
          file.value = '';
          pick.disabled = false;
        }
      };
      block.append(note, file, pick);
    }
    if (link?.sources?.length) block.append(line(label('Sources'), ...link.sources.map(s => badge(s))));
    return block;
  }
  function extend(row, p, link) {
    const ways = {
      direct: 'Edit the project’s mcp entry, or add the method to that MCP server.',
      shared: 'The node operator manages the definition. Add new methods on the upstream MCP server.',
      remote: 'Ask the operator on ' + row.holder + ' to extend the server or its sharing rules in ' + row.org + '.',
      builtin: 'Built into CoachAven. Available functions depend on the project settings.',
      memory: 'Project memory is provided by CoachAven. Its methods are defined in the application.',
      unknown: 'Restore the missing tool definition or correct the project’s tools field.',
    };
    const block = stack(label('How to extend'), div('', ways[row.kind]));
    if (p?.proposes && row.kind !== 'unknown' && related(row, p) && (link || !row.problem)) {
      const example = link ? { need: { tool: row.entry, method: 'new_method' }, goal: 'Describe the missing capability' } :
        { plug: row.entry, goal: 'Describe why this project needs it' };
      block.append(fold('Agent request', 'host · propose_change', 'Example', [
        hint(link ? 'An idea for operators. Include no ticket content or secrets.' : 'Creates a proposal for a person to review.'), pre(JSON.stringify(example, null, 2)),
      ]));
    }
    return block;
  }

  narrow.addEventListener('change', () => {
    if (view === 'tools') { mobileDetail = false; paintDetail(); }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && mobileDetail && !document.querySelector('dialog[open]')) backToList();
  });
  // An operator may have unexported drafts. Never put them into a form, a URL,
  // localStorage or the back-forward cache for a subsequent viewer of this page.
  window.addEventListener('beforeunload', e => {
    if (drafts.size) { e.preventDefault(); e.returnValue = true; }
  });
  window.addEventListener('pagehide', () => {
    request?.abort();
    imported.clear();
    drafts.clear();
    root.replaceChildren();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  header();
  if (view === 'start') renderStart(true);
  else renderTools();
})();
