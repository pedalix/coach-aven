// The web chat's page *Map* (OpenSpec topology-map), pure: the frame map.js draws the node's map in, and the map itself
// as a JSON data block. A data block (`type="application/json"`) is never run, so the CSP (`script-src 'self'`) has
// nothing to refuse; every `<` is written as its JSON escape, so no name in the map can close the block. The details are drawn by
// map.js as text, never as markup (D7).

import type { TopologyMap } from '../../topologymap.js';
import { Html, h, raw } from './webformat.js';

/** The map as JSON that is safe inside a `<script type="application/json">`: no `<` anywhere, so no `</script>`. */
export const mapJson = (map: TopologyMap): string => JSON.stringify(map).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);

export function mapPage(map: TopologyMap): Html {
  return h`<div class="map-page">
<div class="map-bar"><span class="live" id="map-live">connecting…</span><span>Click an element for its details. A project with a turn running is outlined; an edge runs when work goes over it; ✋ a message held for a person's Send; red: refused or failed.</span><a href="/node">The same as tables: Node</a></div>
<div class="map-wrap"><div id="map" class="map" role="img" aria-label="The map of ${map.node}: its doors, projects, tools, rules and links"></div><aside id="map-details" class="map-details" hidden><button type="button" class="btn small close" id="map-close">Close</button><h2 id="map-title"></h2><div id="map-body"></div></aside></div>
<script type="application/json" id="map-data">${raw(mapJson(map))}</script>
</div>`;
}
