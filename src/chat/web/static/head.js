// Before the first paint (web-chat-driver "The thread panel's width is the viewer's"): the thread panel's share and
// whether it takes the whole width, as this browser keeps them, so a thread's page does not draw at the default and
// then jump. Loaded without `defer` from <head>, a few lines, nothing else: app.js does the rest.
(function () {
  try {
    var r = document.documentElement;
    var w = Number(localStorage.getItem('aven.panel.w'));
    if (w > 0 && w < 1) r.style.setProperty('--panel-w', (Math.min(0.8, Math.max(0.25, w)) * 100).toFixed(1) + '%');
    if (localStorage.getItem('aven.panel.full') === '1') r.classList.add('panel-full');
  } catch (e) {}
})();
