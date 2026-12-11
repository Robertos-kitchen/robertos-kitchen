// Service Management (11 Dec 2026) — one home tile that opens a small screen with two
// buttons: Service Count and Fish of the Day. Each opens its own page, unchanged, and a
// switch bar above either page jumps to the other or back to this screen.
//
// NAVIGATION ONLY. The two pages stay completely independent: Service Count reads and
// writes service_count_*, Fish of the Day reads and writes fish_display_*, and this file
// touches neither table. The kitchen may count 10 portions and tell the floor 8 — nothing
// here copies a number from one page to the other, ever.
//
// Loads AFTER app.js, fish-display.js and service-count.js and hangs itself on their
// functions (the same way service-count.js does), so app.js is not edited.
(function(){
  var ICON_COUNT = '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="10" y="8" width="28" height="34" rx="3"/><path d="M18 8v-2h12v2"/><path d="M16 19h4M16 27h4M16 35h4"/><path d="M24 19h8M24 27h8M24 35h8"/></svg>';
  var ICON_FISH = '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M6 24c6-9 16-12 25-8l5-5v26l-5-5c-9 4-19 1-25-8z"/><circle cx="14" cy="22" r="1.6" class="smg-dot"/><path d="M22 18c2 4 2 8 0 12"/></svg>';

  var PAGES = {
    count: { name: 'Service Count', meta: 'Kitchen stock — mid-service and end of night', icon: ICON_COUNT, open: function(){ return window.openServiceCount(); } },
    fish:  { name: 'Fish of the Day', meta: 'What the floor can sell — fish, caviar, 85 / 86, push', icon: ICON_FISH, open: function(){ return window.openFishDisplay(); } }
  };

  var STYLE = '<style id="smg-style">' +
    '.smg-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;max-width:820px;margin-top:18px}' +
    '@media(max-width:560px){.smg-grid{grid-template-columns:1fr;gap:12px}}' +
    '.smg-card{display:flex;align-items:center;gap:16px;text-align:left;min-height:120px;padding:20px 22px;border-radius:12px;border:1.5px solid var(--vino);background:var(--cream);color:var(--vino);cursor:pointer;font-family:var(--font-sans);-webkit-tap-highlight-color:transparent}' +
    '.smg-card:hover,.smg-card:focus-visible{background:var(--vino);color:#fbf3e9;outline:none}' +
    '.smg-card svg{flex:0 0 56px;width:56px;height:56px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}' +
    '.smg-card svg .smg-dot{fill:currentColor;stroke:none}' +
    '.smg-name{display:block;font-family:var(--font-serif);font-size:24px;line-height:1.1}' +
    '.smg-meta{display:block;margin-top:6px;font-size:13.5px;line-height:1.35;opacity:.85}' +
    '#svc-switch{display:none;padding:14px 18px 0;background:var(--sabbia)}' +
    '#svc-switch .smg-bar{display:flex;align-items:center;gap:12px;flex-wrap:wrap}' +
    '.smg-back{min-height:42px;padding:8px 4px;border:0;background:transparent;color:var(--vino);font-family:var(--font-sans);font-size:13px;font-weight:600;letter-spacing:.3px;cursor:pointer}' +
    '.smg-tabs{display:inline-flex;border:1.5px solid var(--vino);border-radius:8px;overflow:hidden}' +
    '.smg-tab{display:inline-flex;align-items:center;gap:8px;padding:8px 16px;min-height:42px;font-size:13px;font-weight:600;letter-spacing:.4px;background:transparent;color:var(--vino);border:0;cursor:pointer;font-family:var(--font-sans)}' +
    '.smg-tab+.smg-tab{border-left:1.5px solid var(--vino)}' +
    '.smg-tab svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}' +
    '.smg-tab svg .smg-dot{fill:currentColor;stroke:none}' +
    '.smg-tab.on{background:var(--vino);color:#fbf3e9;cursor:default}' +
    '@media(max-width:420px){.smg-tab{padding:8px 11px}.smg-tab svg{display:none}}' +
    '</style>';

  function el(id){ return document.getElementById(id); }
  function addStyle(){ if (!el('smg-style')) document.head.insertAdjacentHTML('beforeend', STYLE); }

  function hideOwn(){
    var v = el('svcmgmt-view'); if (v) v.style.display = 'none';
    var s = el('svc-switch'); if (s) s.style.display = 'none';
  }

  // Any other screen opening must close this one — same pattern as service-count.js.
  ['hideAllPages', 'switchStation'].forEach(function(fn){
    var orig = window[fn];
    if (typeof orig !== 'function') return;
    window[fn] = function(){ hideOwn(); return orig.apply(this, arguments); };
  });

  function showSwitch(which){
    addStyle();
    var s = el('svc-switch'); if (!s) return;
    s.innerHTML = '<div class="smg-bar">' +
      '<button type="button" class="smg-back" onclick="openServiceManagement()">&#8249; Service Management</button>' +
      '<div class="smg-tabs" role="tablist">' +
      ['count', 'fish'].map(function(k){
        var p = PAGES[k], on = k === which;
        return '<button type="button" role="tab" aria-selected="' + on + '" class="smg-tab' + (on ? ' on' : '') + '"' +
          (on ? '' : ' onclick="openServicePage(\'' + k + '\')"') + '>' + p.icon + '<span>' + p.name + '</span></button>';
      }).join('') +
      '</div></div>';
    s.style.display = 'block';
  }

  // Wrap each page's own opener so the switch bar comes up with it, whichever way the
  // page was opened (this screen, the switch bar, or Find on the home screen).
  [['openServiceCount', 'count'], ['openFishDisplay', 'fish']].forEach(function(pair){
    var orig = window[pair[0]];
    if (typeof orig !== 'function') return;
    window[pair[0]] = function(){
      var r = orig.apply(this, arguments);   // its hideAllPages() runs first and clears us
      showSwitch(pair[1]);
      return r;
    };
  });

  window.openServicePage = function(k){ if (PAGES[k]) PAGES[k].open(); };

  window.openServiceManagement = function(){
    if (typeof activeStation !== 'undefined') { try { activeStation = 'service_management'; } catch (e){} }
    hideAllPages();
    addStyle();
    var v = el('svcmgmt-view'); if (!v) return;
    var fb = document.querySelector('.footer-bar'); if (fb) fb.style.display = 'flex';
    var fl = el('foot-label'); if (fl) fl.textContent = 'Service Management';
    v.innerHTML = '<div class="ops-title">Service Management</div>' +
      '<div class="ops-subtitle">Two separate pages — a change on one never changes the other.</div>' +
      '<div class="smg-grid">' +
      ['count', 'fish'].map(function(k){
        var p = PAGES[k];
        return '<button type="button" class="smg-card" onclick="openServicePage(\'' + k + '\')">' + p.icon +
          '<span><span class="smg-name">' + p.name + '</span><span class="smg-meta">' + p.meta + '</span></span></button>';
      }).join('') +
      '</div>';
    v.style.display = 'block';
    window.scrollTo(0, 0);
  };
})();
