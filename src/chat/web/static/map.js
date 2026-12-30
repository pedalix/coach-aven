// A snapshot of the authorised picture, plus ephemeral marks. All names, rules and details are text.
(function () {
  'use strict';
  const get = id => document.getElementById('map-' + id);
  if (!get('data')) return;
  const map = JSON.parse(get('data').textContent);
  const local = 'node:' + map.node;
  const nodes = new Map(map.nodes.map(n => [n.id, n]));
  const edges = new Map(map.edges.map(e => [e.id, e]));
  const adjacent = new Map(map.nodes.map(n => [n.id, []]));
  for (const e of map.edges) {
    adjacent.get(e.source).push(e);
    adjacent.get(e.target).push(e);
  }
  const names = { installation: 'Installation', project: 'Project', tool: 'Tool', rule: 'Rules', link: 'Link', organisation: 'Organisation', door: 'Door' };
  const views = ['overview', 'network', 'inventory', 'graph'];
  const working = new Set(), held = new Set(), errors = new Set();
  const events = [];
  let layer = Object.keys(map.layers.projects).length ? 'projects' : 'network';
  let view = 'overview', filter = '', trail = [], cy, lastFocus;
  const current = () => trail.at(-1);
  const other = (e, id) => nodes.get(e.source === id ? e.target : e.source);
  const related = n => Object.keys(map.neighbours[n.id]).filter(k => k !== n.id).map(k => nodes.get(k));
  const children = new Map();
  for (const n of map.nodes) if (n.parent) {
    if (!children.has(n.parent)) children.set(n.parent, []);
    children.get(n.parent).push(n);
  }
  const owned = n => children.get(n.id) || [];
  const label = n => n.kind === 'rule' ? n.label + ' rules' : n.label;
  const context = n => n.parent && n.parent !== local ? nodes.get(n.parent).label + ' / ' + label(n) : label(n);
  const problem = n => [n.issue, errors.has(n.id) && 'Failed or refused in this tab'].filter(Boolean).join(' · ');
  const tone = n => errors.has(n.id) ? 'map-failed' : n.issue || held.has(n.id) ? 'map-warning' : 'map-running';
  const status = n => [working.has(n.id) && 'Running', held.has(n.id) && 'Awaiting send', problem(n)].filter(Boolean).join(' · ');
  const search = new Map(map.nodes.map(n => [n.id, [n.id, n.label, n.summary, n.issue, ...map.details[n.id].sections.flatMap(s => s.lines)].join(' ').toLowerCase()]));

  function element(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function icon(key) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS(svg.namespaceURI, 'use');
    use.setAttribute('href', '#map-icon-' + key);
    svg.setAttribute('aria-hidden', 'true');
    svg.append(use);
    return svg;
  }
  function button(cls, text, action) {
    const b = element('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', action);
    return b;
  }
  function entry(n, cls = 'map-entry', description = n.summary) {
    const b = button(cls + ' type-' + n.kind, '', () => open(n.id));
    b.dataset.key = n.id;
    b.append(element('strong', '', context(n)));
    if (description) b.append(element('small', '', description));
    const state = status(n);
    if (state) b.append(element('small', tone(n), state));
    if (problem(n) && n.kind === 'tool') {
      const count = related(n).length;
      b.append(element('small', 'map-impact', count + (count === 1 ? ' connected project' : ' connected projects')));
    }
    return b;
  }
  const empty = text => element('p', 'map-empty', text);
  function group(parent, title, items, render) {
    if (!items.length) return;
    const heading = element('h2', '', title);
    heading.append(element('small', '', items.length));
    const body = element('div', 'map-group');
    body.append(...items.map(render));
    parent.append(heading, body);
  }

  // This matrix keeps the project as the unit of work. Each adjacent object opens its own scope.
  function route(n) {
    const row = element('div', 'map-route');
    const neighbours = related(n);
    const project = entry(n);
    const agentPeers = neighbours.filter(x => x.kind === 'project');
    if (agentPeers.length) project.append(element('small', '', 'Agent links · ' + agentPeers.length));
    row.append(project);
    for (const kinds of [['door'], ['tool', 'rule']]) {
      const cell = element('div', 'map-chips');
      const items = neighbours.filter(x => kinds.includes(x.kind)).sort((a, b) => Number(!!problem(b)) - Number(!!problem(a)));
      for (const x of items.slice(0, 4)) {
        const chip = button('map-chip type-' + x.kind, (problem(x) ? '⚠ ' : '') + (x.kind === 'rule' ? x.summary : context(x)), () => open(x.id));
        if (problem(x)) chip.classList.add('has-issue');
        chip.dataset.key = x.id;
        chip.title = [map.details[x.id].title, problem(x)].filter(Boolean).join(' · ');
        cell.append(chip);
      }
      if (!items.length) cell.append(element('span', '', '—'));
      if (items.length > 4) cell.append(button('map-chip', '+' + (items.length - 4) + ' more', () => open(n.id)));
      if (kinds.includes('door')) row.prepend(cell);
      else row.append(cell);
    }
    return row;
  }

  function dashboard() {
    const focus = document.activeElement;
    const home = get('home');
    const issues = map.nodes.filter(problem);
    const projects = map.nodes.filter(n => n.kind === 'project' && n.parent === local);
    const metrics = [
      ['Projects', projects, 'local'], ['Running', map.nodes.filter(n => working.has(n.id)), 'running'],
      ['Awaiting send', map.nodes.filter(n => held.has(n.id)), 'held'], ['Needs attention', issues, 'issues'],
    ];
    get('metrics').replaceChildren(...metrics.map(([title, items, key]) => {
      const b = button('metric ' + key, '', () => switchView('inventory', key === filter ? '' : key));
      b.dataset.key = key;
      b.setAttribute('aria-pressed', String(filter === key));
      b.append(icon(key), element('span', '', title), element('strong', '', items.length));
      return b;
    }));
    const list = get('list'), filters = get('filters');
    list.replaceChildren();
    filters.replaceChildren();
    if (view === 'overview') {
      const head = element('div', 'map-route map-headings');
      head.append(...['Entry points', 'Project / runtime', 'Tools & access'].map(t => element('span', '', t)));
      filters.append(element('h2', '', 'Project routes'), entry(nodes.get(local), 'map-local'));
      list.append(head, ...projects.map(route));
      if (!projects.length) list.append(empty('This installation has no local projects.'));
      const remote = map.nodes.filter(n => n.kind === 'project' && n.parent !== local);
      group(list, 'Remote projects', remote, n => entry(n));
    } else if (view === 'network') {
      group(list, 'Organisations', map.nodes.filter(n => n.kind === 'organisation'), n => {
        const row = element('div', 'map-members');
        row.append(entry(n));
        const links = related(n);
        for (const link of links) {
          const peer = related(link).find(x => x.kind === 'installation' && x.id !== local);
          if (!peer) continue;
          const path = element('div', 'map-path');
          path.append(entry(nodes.get(local), 'map-entry', 'Local'),
            button('map-bridge', 'Inspect link', () => open(link.id)), entry(peer, 'map-entry', 'Member'));
          row.append(path);
        }
        if (!links.length) row.append(empty('No membership links'));
        return row;
      });
      group(list, 'Installations', map.nodes.filter(n => n.kind === 'installation'), n => {
        const children = owned(n);
        const counts = ['project', 'tool'].map(k => {
          const count = children.filter(x => x.kind === k).length;
          return count + ' ' + k + (count === 1 ? '' : 's');
        });
        const role = n.id === local ? 'Local' : related(n).length ? 'Linked' : 'No membership link';
        const card = element('div', 'map-installation');
        card.append(entry(n, 'map-entry', [role, n.pinned && 'Pinned for tasks', ...counts].filter(Boolean).join(' · ')));
        if (n.id !== local && children.length) {
          const resources = element('div', 'map-chips');
          for (const x of children) resources.append(button('map-chip type-' + x.kind, names[x.kind] + ' · ' + x.label, () => open(x.id)));
          card.append(resources);
        }
        return card;
      });
    } else {
      const q = get('query').value.toLowerCase().trim();
      const metric = metrics.find(m => m[2] === filter);
      const pool = (metric ? metric[1] : map.nodes).filter(n => search.get(n.id).includes(q));
      filters.append(element('h2', '', (metric ? metric[0] : 'Inventory') + ' · ' + pool.length));
      if (q || filter) filters.append(button('btn', 'Clear', () => switchView('inventory')));
      for (const k of Object.keys(names)) group(list, names[k], pool.filter(n => n.kind === k), n => entry(n));
      if (!pool.length) list.append(empty('No matching objects.'));
    }
    get('issues').replaceChildren(...issues.slice(0, 4).map(n => entry(n, 'map-entry', names[n.kind])));
    if (!issues.length) get('issues').append(empty('No warnings or observed failures.'));
    if (issues.length > 4) get('issues').append(button('btn', 'All ' + issues.length + ' issues', () => switchView('inventory', 'issues')));
    renderEvents();
    if (focus?.dataset.key && !focus.isConnected) {
      Array.from(home.querySelectorAll('[data-key]')).find(el => el.dataset.key === focus.dataset.key)?.focus({ preventScroll: true });
    }
  }

  function renderEvents() {
    const feed = get('events');
    feed.replaceChildren(...events.map(({ id, text, time }) => {
      const b = button('map-event', '', () => open(id));
      b.append(element('time', '', time), element('span', '', text));
      return b;
    }));
    if (!events.length) feed.append(empty('New events will appear here.'));
  }

  function inspect(id) {
    const n = nodes.get(id), e = edges.get(id);
    const title = get('title'), body = get('body');
    get('kind').textContent = n ? names[n.kind] : 'Connection';
    title.textContent = n ? map.details[id].title : e.label;
    body.replaceChildren();
    const state = element('div', n ? tone(n) : '');
    state.id = 'map-state';
    if (n) state.textContent = status(n);
    body.append(state);
    if (n?.parent) body.append(entry(nodes.get(n.parent), 'map-parent', 'Containing installation'));
    if (e) {
      for (const [direction, key] of [['From', e.source], ['To', e.target]]) body.append(entry(nodes.get(key), 'map-entry', direction));
      return;
    }
    if (get('console') && ((n.kind === 'project' && n.parent === local) || n.kind === 'tool')) {
      const project = n.kind === 'project';
      const link = element('a', 'map-console-link', project ? 'Agent start & tools →' : 'Find in tool catalogue →');
      link.href = '/console?' + new URLSearchParams(project ? { project: n.label } : { view: 'tools', tool: n.id });
      body.append(link);
    }
    const connections = adjacent.get(id);
    const tabs = element('div', 'map-tabs');
    const info = element('section'), access = element('section'), links = element('section');
    for (const section of map.details[id].sections) {
      if (!section.lines.length) continue;
      const ul = element('ul');
      ul.append(...section.lines.map(l => element('li', '', l)));
      (section.access ? access : info).append(element('h3', '', section.heading), ul);
    }
    group(links, n.kind === 'tool' ? 'Connected projects' : 'Connections', connections, edge => {
      const x = other(edge, id);
      const incoming = edge.target === id;
      const row = element('div', 'map-relation');
      row.append(entry(x, 'map-entry', names[x.kind] + (x.summary ? ' · ' + x.summary : '')),
        button('map-edge', (incoming ? '← ' : '→ ') + edge.label, () => open(edge.id)));
      return row;
    });
    if (n.kind === 'installation') group(links, 'Inside this installation', owned(n), x => entry(x));
    const sections = [['Details', info], ['Connections', links], ['Access', access]].filter(([, el]) => el.childElementCount);
    const activate = index => sections.forEach(([, el], i) => {
      el.hidden = i !== index;
      tabs.children[i].setAttribute('aria-pressed', String(i === index));
    });
    sections.forEach(([name, el], index) => {
      tabs.append(button('', name, () => activate(index)));
      body.append(el);
    });
    if (!sections.length) body.append(empty('No additional details in this snapshot.'));
    else {
      body.insertBefore(tabs, sections[0][1]);
      activate(0);
    }
  }

  // The full graph groups by installation. A drill-down uses only the chosen object's direct
  // connections, with flat cards so that a remote dependency never pulls in its entire installation.
  const box = document.getElementById('map');
  const css = getComputedStyle(get('home'));
  const color = key => css.getPropertyValue('--' + key).trim();
  function fit() {
    if (!cy || !box.clientWidth) return;
    cy.resize();
    cy.fit(undefined, 42);
    if (cy.zoom() > 1.25) { cy.zoom(1.25); cy.center(); }
  }
  new ResizeObserver(fit).observe(box);
  function draw(id, page = 0) {
    if (cy) cy.destroy();
    cy = null;
    if (!window.cytoscape) {
      box.replaceChildren(empty('Graph unavailable. Use Inventory to inspect connections.'));
      return;
    }
    const edge = edges.get(id);
    let positions = edge ? { [edge.source]: { x: -135, y: 0 }, [edge.target]: { x: 135, y: 0 } } : id ? map.neighbours[id] : map.layers[layer];
    const pager = get('pager');
    pager.hidden = true;
    if (id && !edge) {
      const entries = Object.entries(positions);
      const pages = entries.reduce((max, [, p]) => Math.max(max, p.page + 1), 1);
      if (pages > 1) {
        const previous = button('btn', '‹', () => draw(id, page - 1));
        const next = button('btn', '›', () => draw(id, page + 1));
        previous.setAttribute('aria-label', 'Previous neighbours');
        next.setAttribute('aria-label', 'Next neighbours');
        previous.disabled = page === 0;
        next.disabled = page === pages - 1;
        pager.replaceChildren(previous, element('span', '', (entries.length - 1) + ' neighbours · ' + (page + 1) + ' / ' + pages), next);
        pager.hidden = false;
        positions = Object.fromEntries(entries.filter(([key, p]) => key === id || p.page === page));
      }
    }
    const elements = [];
    const full = !id && layer === 'all';
    for (const n of map.nodes) {
      if (!full && !positions[n.id]) continue;
      const data = { id: n.id, label: context(n), kind: n.kind };
      if (full && n.parent) data.parent = n.parent;
      const point = positions[n.id];
      elements.push({ data, position: point && { x: point.x, y: point.y }, classes: n.kind + (n.id === id ? ' chosen' : '') });
    }
    for (const e of map.edges) {
      if (!full && (!positions[e.source] || !positions[e.target])) continue;
      if (id && e.id !== id && e.source !== id && e.target !== id) continue;
      elements.push({ data: { id: e.id, source: e.source, target: e.target }, classes: e.optional ? 'optional' : '' });
    }
    const accent = color('accent'), ink = color('ink'), panel = color('panel'), muted = color('muted');
    cy = window.cytoscape({
      container: box, elements, layout: { name: 'preset', fit: false }, minZoom: 0.015, maxZoom: 3,
      style: [
        { selector: 'node', style: { shape: 'round-rectangle', width: 176, height: 54, 'background-color': panel,
          color: ink, 'border-width': 1.6, 'border-color': muted, 'text-valign': 'center', 'text-wrap': 'wrap',
          'text-max-width': 165, 'font-size': 13, 'font-weight': 'bold', 'line-height': 1.3,
          label: el => {
            const n = nodes.get(el.id());
            const name = el.data('label');
            return (name.length > 21 ? name.slice(0, 20) + '…' : name) + '\n' +
              [names[n.kind], working.has(n.id) && '●', held.has(n.id) && 'Held', problem(n) && '⚠'].filter(Boolean).join(' ');
          } } },
        ...Object.keys(names).map(k => ({ selector: '.' + k, style: { 'border-color': color('map-' + k) } })),
        { selector: ':parent', style: { 'background-color': color('side'), 'background-opacity': 0.82, 'text-valign': 'top', 'text-margin-y': -6, padding: 22 } },
        { selector: '.chosen', style: { 'background-color': color('side-active'), 'border-width': 3 } },
        { selector: 'edge', style: { width: 1.6, 'line-color': muted, 'target-arrow-color': muted, 'target-arrow-shape': 'triangle', 'curve-style': 'bezier', opacity: 0.75 } },
        { selector: 'edge.optional', style: { 'line-style': 'dashed' } },
        { selector: '.working', style: { 'border-color': accent, 'border-width': 4 } },
        { selector: '.warning', style: { 'border-color': color('map-amber'), 'border-width': 3 } },
        { selector: '.error', style: { 'border-color': color('map-red'), 'border-width': 4 } },
        { selector: 'node.flash', style: { 'overlay-color': accent, 'overlay-opacity': 0.22, 'overlay-padding': 6 } },
        { selector: 'edge.flash', style: { width: 4, 'line-color': accent, 'target-arrow-color': accent, 'line-style': 'dashed', 'line-dash-pattern': [6, 6], opacity: 1 } },
      ],
    });
    cy.on('tap', 'node, edge', ev => { if (ev.target.id() !== id) open(ev.target.id()); });
    cy.nodes().forEach(updateNode);
    fit();
  }
  function updateNode(el) {
    const id = el.id();
    el.toggleClass('working', working.has(id));
    el.toggleClass('warning', !!nodes.get(id).warn || held.has(id));
    el.toggleClass('error', errors.has(id));
    el.updateStyle();
  }
  get('fit').onclick = fit;
  for (const [key, scale] of [['in', 1.3], ['out', 1 / 1.3]]) get(key).onclick = () => {
    if (cy) cy.zoom({ level: cy.zoom() * scale, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
  };

  function render() {
    const id = current();
    const graph = !!id || view === 'graph';
    for (const key of views) get(key).setAttribute('aria-pressed', String(view === key));
    get('home').hidden = graph;
    get('explorer').hidden = !graph;
    get('details').hidden = !id;
    const path = get('trail');
    path.replaceChildren(button('map-back', '← ' + get(view).textContent, () => { trail = []; render(); }));
    if (id) {
      trail.forEach((key, i) => {
        const name = nodes.has(key) ? context(nodes.get(key)) : edges.get(key).label;
        path.append(element('span', '', '/'), button('map-crumb', name, () => { trail.length = i + 1; render(); }));
      });
      inspect(id);
      get('details').scrollTop = 0;
      get('title').focus({ preventScroll: true });
      path.scrollLeft = path.scrollWidth;
    } else if (graph) {
      path.replaceChildren();
      for (const [key, name] of [['projects', 'Local projects'], ['network', 'Network'], ['all', 'All objects']]) {
        if (!Object.keys(map.layers[key]).length) continue;
        const b = button('map-layer', name, () => { layer = key; render(); });
        b.setAttribute('aria-pressed', String(layer === key));
        path.append(b);
      }
    }
    if (graph) draw(id);
    else {
      cy?.destroy();
      cy = null;
      dashboard();
      if (lastFocus) {
        Array.from(get('home').querySelectorAll('[data-key]')).find(el => el.dataset.key === lastFocus)?.focus({ preventScroll: true });
        lastFocus = null;
      }
    }
  }
  function open(id) {
    if (!current()) lastFocus = document.activeElement?.dataset.key;
    const i = trail.indexOf(id);
    if (i >= 0) trail.length = i + 1;
    else trail.push(id);
    render();
  }
  function back() {
    if (current()) { trail.pop(); render(); }
    else if (view === 'graph') switchView('overview');
  }
  function switchView(key, mode = '') {
    view = key;
    filter = mode;
    trail = [];
    lastFocus = null;
    get('query').value = '';
    get('home').scrollTop = 0;
    render();
  }
  for (const key of views) get(key).onclick = () => switchView(key);
  get('close').onclick = back;
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && e.target !== get('query') && !document.querySelector('dialog[open]')) back();
  });
  get('query').oninput = () => {
    view = 'inventory';
    filter = '';
    trail = [];
    lastFocus = null;
    get('home').scrollTop = 0;
    render();
  };
  get('count').textContent = map.nodes.length + ' objects · ' + map.edges.length + ' connections';
  render();

  // Only ids and marks are received. Times below are local receipt times, never a replay.
  const verbs = { working: 'Started', idle: 'Idle', held: 'Awaiting send', released: 'Released', error: 'Failed or refused', pulse: 'Activity' };
  function flash(id) {
    const el = cy?.getElementById(id);
    if (el?.length) {
      el.addClass('flash');
      if (el.isEdge() && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        el.stop(true).style('line-dash-offset', 0);
        el.animate({ style: { 'line-dash-offset': -48 } }, { duration: 1500, easing: 'linear' });
      }
      clearTimeout(el.scratch('_flash'));
      el.scratch('_flash', setTimeout(() => {
        if (!el.cy().destroyed()) el.removeClass('flash').removeStyle('line-dash-offset');
      }, 1600));
    }
    const edge = edges.get(id);
    for (const item of get('list').querySelectorAll('[data-key]')) {
      if ([id, edge?.source, edge?.target].includes(item.dataset.key)) {
        item.classList.add('map-pulse');
        setTimeout(() => item.classList.remove('map-pulse'), 1500);
      }
    }
  }
  function notice(text) {
    get('notice').hidden = !text;
    get('notice').textContent = text;
  }
  const refreshNotice = 'Activity references an object outside this snapshot. Refresh to update the map.';
  let outdated = false;
  function apply(marks, snapshot) {
    if (snapshot) { working.clear(); held.clear(); }
    let changed = snapshot;
    for (const { id, mark } of marks) {
      const n = nodes.get(id), e = edges.get(id);
      if (!n && !e) {
        outdated = true;
        notice(refreshNotice);
        continue;
      }
      if (mark === 'working') working.add(id);
      if (mark === 'idle') working.delete(id);
      if (mark === 'held') held.add(id);
      if (mark === 'released') held.delete(id);
      if (mark === 'error') errors.add(id);
      if (mark !== 'pulse') changed = true;
      if (!snapshot) {
        const name = n ? context(n) : context(nodes.get(e.source)) + ' → ' + context(nodes.get(e.target));
        events.unshift({ id, text: verbs[mark] + ' · ' + name, time: new Date().toLocaleTimeString() });
        if (events.length > 8) events.pop();
      }
    }
    if (changed) {
      if (!get('home').hidden) dashboard();
      cy?.nodes().forEach(updateNode);
      if (nodes.has(current())) {
        get('state').textContent = status(nodes.get(current()));
        get('state').className = tone(nodes.get(current()));
      }
      // Keep related projects current without moving the open panel, selected tab or keyboard focus.
      for (const b of get('body').querySelectorAll('button[data-key]')) {
        const n = nodes.get(b.dataset.key);
        if (!n) continue;
        b.querySelector('.map-running, .map-warning, .map-failed')?.remove();
        if (status(n)) b.append(element('small', tone(n), status(n)));
      }
    } else renderEvents();
    for (const m of marks) if (m.mark === 'pulse') flash(m.id);
  }
  const live = get('live');
  const stream = new EventSource('/map/stream');
  stream.addEventListener('snapshot', ev => {
    notice(outdated ? refreshNotice : '');
    apply(JSON.parse(ev.data).marks, true);
    live.textContent = 'Activity live';
    live.classList.add('on');
  });
  stream.addEventListener('marks', ev => apply(JSON.parse(ev.data).marks, false));
  stream.addEventListener('error', () => {
    live.textContent = stream.readyState === EventSource.CLOSED ? 'Activity stopped' : 'Reconnecting…';
    live.classList.remove('on');
    notice('Activity disconnected. Running and waiting states show the last update.');
  });
})();
