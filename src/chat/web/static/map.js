// The page Map (OpenSpec topology-map): draws the node's map with Cytoscape.js from the page's JSON data block, shows an
// element's details on a click, and lights the node's activity as /map/stream sends it. It decides nothing: the server
// built the map and decided who may have it (topologymap.ts, server.ts). Details are drawn with textContent only, never
// as markup from data. No inline style: the CSP (style-src 'self') refuses it; Cytoscape draws on canvas.
(function () {
  'use strict';
  var dataEl = document.getElementById('map-data');
  var box = document.getElementById('map');
  if (!dataEl || !box || typeof window.cytoscape !== 'function') return;
  var map = JSON.parse(dataEl.textContent || '{}');
  var css = getComputedStyle(document.documentElement);
  var v = function (name, fallback) { return (css.getPropertyValue(name) || '').trim() || fallback; };
  var ink = v('--ink', '#1d2330'), muted = v('--muted', '#646b7a'), line = v('--line', '#e3e6eb'), panel = v('--panel', '#fff');
  var accent = v('--accent', '#2f6fed'), danger = v('--danger', '#c0392b'), ok = v('--ok', '#1f8f4e'), hover = v('--hover', '#f5f6f8');
  var warn = '#c98a00';

  var elements = [];
  (map.nodes || []).forEach(function (n) {
    var d = { id: n.id, label: n.label, kind: n.kind };
    if (n.parent) d.parent = n.parent;
    elements.push({ data: d, classes: n.kind + (n.warn ? ' warn' : '') + (n.id === 'node:' + map.node ? ' me' : '') });
  });
  (map.edges || []).forEach(function (e) {
    elements.push({ data: { id: e.id, source: e.source, target: e.target, label: e.label, kind: e.from + '>' + e.to }, classes: e.optional ? 'optional' : '' });
  });

  var cy = window.cytoscape({
    container: box,
    elements: elements,
    style: [
      { selector: 'node', style: { label: 'data(label)', color: ink, 'font-size': 13, 'text-valign': 'bottom', 'text-margin-y': 4, 'background-color': panel, 'border-width': 2, 'border-color': muted, width: 26, height: 26, 'text-wrap': 'ellipsis', 'text-max-width': 120 } },
      { selector: ':parent', style: { 'background-color': hover, 'background-opacity': 0.6, 'border-color': line, 'border-width': 1, shape: 'round-rectangle', 'text-valign': 'top', 'text-halign': 'center', 'font-weight': 'bold', padding: 18 } },
      { selector: '.installation.me', style: { 'border-color': accent, 'border-width': 2 } },
      { selector: '.door', style: { shape: 'diamond', 'border-color': accent } },
      { selector: '.project', style: { shape: 'round-rectangle', width: 34, height: 24, 'border-color': ink } },
      { selector: '.tool', style: { shape: 'hexagon', 'border-color': ok } },
      { selector: '.rule', style: { shape: 'tag', 'border-color': muted, width: 22, height: 18 } },
      { selector: '.link', style: { shape: 'ellipse', width: 12, height: 12, 'background-color': muted, 'border-width': 0 } },
      { selector: '.organisation', style: { shape: 'octagon', 'border-color': accent, 'border-style': 'double', 'border-width': 3 } },
      { selector: '.warn', style: { 'border-color': warn, 'border-style': 'dashed' } },
      { selector: 'edge', style: { width: 1.5, 'line-color': line, 'target-arrow-color': line, 'target-arrow-shape': 'triangle', 'arrow-scale': 0.8, 'curve-style': 'bezier' } },
      { selector: 'edge.optional', style: { 'line-style': 'dashed', 'line-dash-pattern': [5, 4] } },
      { selector: '.working', style: { 'border-color': accent, 'border-width': 4, 'overlay-color': accent, 'overlay-opacity': 0.12, 'overlay-padding': 4 } },
      { selector: 'node.flash', style: { 'overlay-color': accent, 'overlay-opacity': 0.25, 'overlay-padding': 6 } },
      { selector: 'edge.flash', style: { width: 3.5, 'line-color': accent, 'target-arrow-color': accent, 'line-style': 'dashed', 'line-dash-pattern': [6, 6] } },
      { selector: '.held', style: { 'border-color': warn, 'border-width': 4, label: function (n) { return n.data('label') + ' ✋'; } } },
      { selector: '.error', style: { 'border-color': danger, 'border-width': 4, 'line-color': danger, 'target-arrow-color': danger } },
      { selector: ':selected', style: { 'overlay-color': ink, 'overlay-opacity': 0.12, 'overlay-padding': 5 } },
    ],
    layout: { name: 'cose', animate: false, nodeDimensionsIncludeLabels: true, padding: 30, componentSpacing: 60, idealEdgeLength: function () { return 70; }, randomize: false },
  });

  // ── details: text only ──
  var panelEl = document.getElementById('map-details');
  var titleEl = document.getElementById('map-title');
  var bodyEl = document.getElementById('map-body');
  function show(title, sections) {
    titleEl.textContent = title;
    while (bodyEl.firstChild) bodyEl.removeChild(bodyEl.firstChild);
    sections.forEach(function (s) {
      var h = document.createElement('h3');
      h.textContent = s.heading;
      bodyEl.appendChild(h);
      var ul = document.createElement('ul');
      (s.lines.length ? s.lines : ['none']).forEach(function (l) {
        var li = document.createElement('li');
        li.textContent = l;
        ul.appendChild(li);
      });
      bodyEl.appendChild(ul);
    });
    var opening = panelEl.hidden;
    panelEl.hidden = false;
    cy.resize();
    if (opening) cy.animate({ fit: { padding: 30 } }, { duration: 200 });
  }
  cy.on('tap', 'node', function (ev) {
    var d = (map.details || {})[ev.target.id()];
    show(d ? d.title : ev.target.data('label'), d ? d.sections : []);
  });
  cy.on('tap', 'edge', function (ev) {
    var e = ev.target;
    show(e.data('label'), [{ heading: 'From', lines: [e.source().data('label') || e.source().id()] }, { heading: 'To', lines: [e.target().data('label') || e.target().id()] }, { heading: 'In the model', lines: [e.data('kind') + ': ' + e.data('label')] }]);
  });
  document.getElementById('map-close').addEventListener('click', function () {
    panelEl.hidden = true;
    cy.resize();
    cy.animate({ fit: { padding: 30 } }, { duration: 200 });
  });

  // ── activity: marks by element id ──
  function flash(el) {
    el.addClass('flash');
    if (el.isEdge()) {
      el.stop(true);
      el.style('line-dash-offset', 0);
      el.animate({ style: { 'line-dash-offset': -48 } }, { duration: 1800, easing: 'linear' });
    }
    setTimeout(function () {
      el.removeClass('flash');
      if (el.isEdge()) el.removeStyle('line-dash-offset');
    }, 1900);
  }
  function apply(marks) {
    (marks || []).forEach(function (m) {
      var el = cy.getElementById(m.id);
      if (!el || el.empty()) return;
      if (m.mark === 'working') el.addClass('working');
      else if (m.mark === 'idle') el.removeClass('working');
      else if (m.mark === 'held') el.addClass('held');
      else if (m.mark === 'released') el.removeClass('held');
      else if (m.mark === 'error') el.addClass('error');
      else if (m.mark === 'pulse') flash(el);
    });
  }
  var live = document.getElementById('map-live');
  function state(on, text) {
    live.textContent = text;
    live.classList.toggle('on', on);
  }
  var es = new EventSource('/map/stream');
  es.addEventListener('snapshot', function (ev) {
    // A fresh snapshot replaces what a reconnect may have missed: the running and held marks are set again.
    cy.elements().removeClass('working held');
    apply(JSON.parse(ev.data).marks);
    state(true, 'live');
  });
  es.addEventListener('marks', function (ev) { apply(JSON.parse(ev.data).marks); });
  es.addEventListener('error', function () { state(false, 'reconnecting…'); });
})();
