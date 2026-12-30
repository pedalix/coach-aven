// The web chat's page *Map* (OpenSpec topology-map), pure: the frame map.js draws the node's map in, and the map itself
// as a JSON data block. A data block (`type="application/json"`) is never run, so the CSP (`script-src 'self'`) has
// nothing to refuse; every `<` is written as its JSON escape, so no name in the map can close the block. The details are drawn by
// map.js as text, never as markup (D7).

import type { TopologyMap } from '../../topologymap.js';
import { mapLayout } from './maplayout.js';
import { Html, h, raw, scriptJson } from './webformat.js';

/** The map as JSON that is safe inside a `<script type="application/json">`: no `<` anywhere, so no `</script>`. */
export const mapJson = (map: TopologyMap & Partial<ReturnType<typeof mapLayout>>): string => scriptJson(map);

export function mapPage(map: TopologyMap, consoleLink = false): Html {
  return h`<div class="map-page">
<svg aria-hidden="true" width="0" height="0" class="map-symbols">
  <symbol id="map-icon-local" viewBox="0 0 24 24"><path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/></symbol>
  <symbol id="map-icon-running" viewBox="0 0 24 24"><path d="M2 12h5l3-9 4 18 3-9h5"/></symbol>
  <symbol id="map-icon-held" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/></symbol>
  <symbol id="map-icon-issues" viewBox="0 0 24 24"><path d="M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3zM12 9v4m0 4h.01"/></symbol>
</svg>
<div class="map-bar">
  <nav class="map-switch" aria-label="Topology views">
    <button id="map-overview">Overview</button><button id="map-network">Network</button><button id="map-inventory">Inventory</button><button id="map-graph">Graph</button>
  </nav>
  <input id="map-query" type="search" aria-label="Search topology" placeholder="Search projects, tools, rules…">
  <span class="live" id="map-live" role="status">Connecting…</span>
  ${consoleLink ? h`<a href="/console" id="map-console">Agent console</a>` : ''}
  <a href="/node">Node tables</a>
</div>
<div id="map-notice" role="status" hidden></div>
<div class="map-wrap">
  <div id="map-home">
    <div id="map-metrics" aria-label="Current activity and issues"></div>
    <div class="map-columns">
      <section id="map-index"><div id="map-filters"></div><div id="map-list"></div></section>
      <aside class="map-signals">
        <section><h2>Needs attention</h2><div id="map-issues"></div></section>
        <section><h2>Activity <small>This tab · latest 8</small></h2><div id="map-events"></div></section>
      </aside>
    </div>
  </div>
  <div id="map-explorer" hidden>
    <nav id="map-trail" aria-label="Exploration path"></nav>
    <div class="map-split">
      <div id="map-stage">
        <div id="map" class="map" role="img" aria-label="Connections on ${map.node}. Use Overview for keyboard navigation."></div>
        <div class="map-controls"><button class="btn" id="map-out" aria-label="Zoom out">−</button><button class="btn" id="map-in" aria-label="Zoom in">+</button><button class="btn" id="map-fit">Fit</button></div>
        <div id="map-pager" hidden></div>
        <span class="map-key">Dashed = optional · Select a card to explore</span>
      </div>
      <aside id="map-details" class="map-details" hidden aria-labelledby="map-title">
        <button type="button" class="btn small close" id="map-close" aria-label="Close details">✕</button>
        <span id="map-kind"></span><h2 id="map-title" tabindex="-1"></h2><div id="map-body"></div>
      </aside>
    </div>
  </div>
</div>
<div class="map-foot"><span>Snapshot <span>${map.at.slice(0, 16).replace('T', ' ')} UTC</span></span><a href="/map">Refresh snapshot</a><span id="map-count" role="status"></span></div>
<script type="application/json" id="map-data">${raw(mapJson({ ...map, ...mapLayout(map) }))}</script>
</div>`;
}
