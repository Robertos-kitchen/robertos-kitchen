// ──────────────────────────────────────────────────────────────────────────
// DEV-site write protection — THE ONLY COPY. Load this FIRST, everywhere.
//
// The SAME files serve DEV (robertos-kitchen.github.io) and LIVE
// (guarracinofamily.github.io) against ONE production database, so testing on
// the dev site was silently writing to the real roster. On the dev host every
// database write AND every real email is blocked in the browser (403 before it
// leaves the device) unless deliberately unlocked via the DEV badge (schedule
// PIN). localhost (the local preview) stays writable.
//
// WHY THIS IS ITS OWN FILE (7 Aug 2026): this code used to be pasted into the
// top of app.js AND into recipe-create.html. app.js got the Edge-Function
// blocklist; recipe-create.html never did, so the Recipes screen still let a
// real Stock Take email out from the dev site. Two copies of a safety guard
// means one of them is always the old one. There is now one copy — add a new
// Edge Function to MUTATING_FUNCTIONS below and every screen is covered.
//
// MUST run BEFORE supabase.createClient() — supabase-js captures window.fetch
// when the client is created, so a later override never reaches it.
//
// Everything here is set on `window` by ASSIGNMENT, never `const`/`var`. A
// top-level `const IS_DEV_HOST` in another script file would collide with a
// declaration here and throw "Identifier has already been declared", killing
// the whole page. Assignment cannot collide.
// ──────────────────────────────────────────────────────────────────────────
(function () {
  window.IS_DEV_HOST = location.hostname === 'robertos-kitchen.github.io';
  window.DEV_READ_ONLY = window.IS_DEV_HOST && localStorage.getItem('kitchen-dev-writes') !== '1';

  var DEV_UNLOCK_PIN = '2468';   // same as SCHED_PIN — kept here so this file stands alone

  // Edge Functions that write to the database or send a REAL email when called.
  // The /rest/v1/ block below never sees them: they are a different URL path,
  // and several are plain fetch() calls that never touch the supabase client.
  // Anything NOT listed here is treated as a harmless read.
  var MUTATING_FUNCTIONS = [
    'cosec-sync',            // upserts attendance + cosec_sync_state
    'kitchen-guard',         // inserts team_survey, updates clock-outs
    'send-roster',           // emails the roster to the team
    'send-stock-take',       // emails the stock take to the cost controller + team
    'send-market-order',     // emails the market order to the chefs
    'send-closing-report',   // emails the closing report
    'interview-email',       // emails a candidate (reject / shortlist) or HR with the CV
    'survey-assistant'       // paid AI proxy — not a write, but a real cost per call
  ];

  // sevenrooms-sync is BOTH: ?upcoming= / ?floorplan= / ?coverflow= / ?daysheet= are
  // read-only reads the live dashboard needs on dev; any other shape upserts
  // covers and must be blocked.
  var SR_READ_ONLY_PARAMS = ['?upcoming=', '?floorplan=', '?coverflow=', '?covers_actual=', '?daysheet='];

  function isMutatingFunctionCall(urlStr) {
    if (urlStr.indexOf('/functions/v1/') === -1) return false;
    // audit-api (Bartolini audit, 14 Oct 2026): ?read= is the page loading; every other call
    // saves, translates (a real AI cost) or emails Amin.
    if (urlStr.indexOf('/functions/v1/audit-api') !== -1) return urlStr.indexOf('/functions/v1/audit-api?read=') === -1;
    for (var i = 0; i < MUTATING_FUNCTIONS.length; i++) {
      if (urlStr.indexOf('/functions/v1/' + MUTATING_FUNCTIONS[i]) !== -1) return true;
    }
    if (urlStr.indexOf('/functions/v1/sevenrooms-sync') !== -1) {
      for (var j = 0; j < SR_READ_ONLY_PARAMS.length; j++) {
        if (urlStr.indexOf(SR_READ_ONLY_PARAMS[j]) !== -1) return false;
      }
      return true;
    }
    return false;
  }
  window.isMutatingFunctionCall = isMutatingFunctionCall;

  // Master codes (1212 and Andrea Sacchi's) open every screen (Francesco, 9 Oct 2026). The database checks
  // them (kitchen_master_check, a read); nothing is stored here. Resolves to the holder's name or ''.
  window.kitchenMasterName = function (code) {
    code = String(code == null ? '' : code).trim(); if (!code) return Promise.resolve('');
    var u = 'https://zrpglswalgjbtghudmhu.supabase.co', k = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpycGdsc3dhbGdqYnRnaHVkbWh1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA5MTIyMjQsImV4cCI6MjA5NjQ4ODIyNH0.pfABN-so4xINK7nHxXUlVeTO4g0h0l6ILHVwpoKrbds';   // the public anon key
    return fetch(u + '/rest/v1/rpc/kitchen_master_check', { method: 'POST', headers: { apikey: k, Authorization: 'Bearer ' + k, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_code: code }) })
      .then(function (r) { return r.ok ? r.json() : ''; }).then(function (n) { return n || ''; }, function () { return ''; });
  };

  if (window.DEV_READ_ONLY) {
    var _realFetch = window.fetch.bind(window);
    window.fetch = function (url, opts) {
      var method = ((opts && opts.method) || 'GET').toUpperCase();
      var urlStr = String(url);
      var blocked = (method !== 'GET' && method !== 'HEAD' && urlStr.indexOf('/rest/v1/') !== -1 &&
                     urlStr.indexOf('/rest/v1/rpc/kitchen_master_check') === -1 &&   // a read: master codes must work on DEV too
                     !/\/rest\/v1\/rpc\/svc_(list|get|marks_get)(\?|$)/.test(urlStr) &&   // Service Sheet READS (its writes stay blocked)
                     !/\/rest\/v1\/rpc\/kd_(check|projects_list|doc_get|doc_list)(\?|$)/.test(urlStr)) ||   // Kitchen Design READS (the writes stay blocked)
                    isMutatingFunctionCall(urlStr);
      if (blocked) {
        console.warn('[DEV read-only] blocked ' + method + ' ' + urlStr);
        return Promise.resolve(new Response(
          JSON.stringify({
            ok: false,
            error: 'DEV site is read-only',
            message: 'The DEV site is read-only — nothing was saved and no email was sent. ' +
                     'Tap the DEV badge (bottom-left) and enter the schedule PIN to allow test writes.'
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }));
      }
      return _realFetch(url, opts);
    };
  }

  // DEV badge: shows on the dev site only. Tap it to unlock test writes
  // (schedule PIN) or to lock them again; the choice sticks per browser.
  if (window.IS_DEV_HOST) {
    var mount = function () {
      if (document.getElementById('devbadge')) return;
      var b = document.createElement('div');
      b.id = 'devbadge';
      b.textContent = window.DEV_READ_ONLY ? 'DEV · read-only' : 'DEV · WRITES ON';
      b.style.cssText = 'position:fixed;bottom:8px;left:8px;z-index:99999;padding:5px 12px;border-radius:14px;' +
        'font:700 11px/1.3 Inter,system-ui,sans-serif;letter-spacing:.4px;cursor:pointer;color:#fff;' +
        'box-shadow:0 2px 8px rgba(0,0,0,.25);background:' + (window.DEV_READ_ONLY ? '#6B1F2A' : '#B00020');
      b.onclick = async function () {
        if (window.DEV_READ_ONLY) {
          // the app's own panel (k-dialog.js) — never the browser's grey pop-up
          var p = await window.kAskText({ title: 'DEV site is read-only',
            body: 'Enter the schedule PIN to enable TEST WRITES (and real emails) against the production database.',
            secret: true, numeric: true, ok: 'Enable writes',
            check: function (v) { return String(v).trim() ? '' : 'Enter the PIN.'; } });
          if (p === null) return;
          // the schedule PIN, or a master code (1212, Andrea Sacchi's) — Francesco, 9 Oct 2026
          if (String(p).trim() !== DEV_UNLOCK_PIN && !(await window.kitchenMasterName(p))) { b.textContent = 'Wrong PIN — tap to try again'; return; }
          localStorage.setItem('kitchen-dev-writes', '1');
        } else {
          localStorage.removeItem('kitchen-dev-writes');
        }
        location.reload();
      };
      document.body.appendChild(b);
    };
    if (document.body) mount();
    else window.addEventListener('DOMContentLoaded', mount);
  }
})();
