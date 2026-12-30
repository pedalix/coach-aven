// Keep the signed, per-user change cards as real HTML. console.js can move one into
// a detail panel, but never constructs an Apply action from untrusted tool metadata.
import type { ConsoleData } from './console.js';
import { h, type Html, raw, scriptJson } from './webformat.js';

export function consolePage(data: ConsoleData, decisions: readonly Html[], map: boolean): Html {
  return h`<div id="agent-console" class="ac">
<svg aria-hidden="true" width="0" height="0" class="ac-icons">
  <symbol id="ac-icon-net" viewBox="0 0 24 24"><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M12 8v4H5v4m7-4h7v4"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="16" y="16" width="6" height="6" rx="1"/></symbol>
  <symbol id="ac-icon-server" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h2M7 17.5h2"/></symbol>
  <symbol id="ac-icon-boxes" viewBox="0 0 24 24"><path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5"/></symbol>
  <symbol id="ac-icon-direct" viewBox="0 0 24 24"><path d="M8 6 2 12l6 6m8-12 6 6-6 6m-2-15-4 18"/></symbol>
  <symbol id="ac-icon-bot" viewBox="0 0 24 24"><rect x="4" y="7" width="16" height="13" rx="3"/><path d="M12 7V3H9m-8 9v4m22-4v4m-14-4v2m6-2v2"/></symbol>
  <symbol id="ac-icon-check" viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></symbol>
  <symbol id="ac-icon-alert" viewBox="0 0 24 24"><path d="M10 4 2 18q-1 3 2 3h16q3 0 2-3L14 4q-2-3-4 0zM12 9v5m0 3v.2"/></symbol>
  <symbol id="ac-icon-search" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/></symbol>
  <symbol id="ac-icon-listing" viewBox="0 0 24 24"><path d="M4 5h.2M4 12h.2M4 19h.2M9 5h12M9 12h12M9 19h12"/></symbol>
  <symbol id="ac-icon-idea" viewBox="0 0 24 24"><path d="M9 17c0-3-4-4-4-8a7 7 0 1 1 14 0c0 4-4 5-4 8zm0 4h6"/></symbol>
  <symbol id="ac-icon-arrow" viewBox="0 0 24 24"><path d="M3 12h17m-7-7 7 7-7 7"/></symbol>
</svg>
<header class="ac-bar">
  <nav id="ac-views" aria-label="Agent console"></nav>
  <div class="ac-links">${map ? h`<a href="/map">Map</a>` : ''}<a href="/node">Node</a></div>
</header>
<div id="ac-scroll">
  <div class="ac-frame">
    <div class="ac-heading" id="ac-heading"></div>
    <div id="ac-status" role="status" hidden></div>
    <div id="ac-content" aria-busy="true"><p>Loading agent console…</p></div>
  </div>
</div>
<dialog id="ac-dialog" aria-labelledby="ac-dialog-title"></dialog>
${decisions.map((card, i) => h`<template id="ac-card-${i}"><div class="node-waiting">${card}</div></template>`)}
<script type="application/json" id="ac-data">${raw(scriptJson(data))}</script>
</div>`;
}
