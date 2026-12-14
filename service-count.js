// ══════════════════════════════════════════════════════════════════════════
// SERVICE COUNT — the meat and fish count the kitchen does on paper (25 Nov 2026)
// Asked by Antonio (Send feedback 21 Nov, with a photo of the paper sheet): counted
// at mid-service to know what is 85 / 86 and to fill Fish of the Day for the floor,
// then again at night to know what must be ordered urgently.
//   • service_count_items  = the standing list (Meat / Fish / Business Lunch / Brunch);
//                            grows when someone types a new line (saved for next time)
//   • service_count_sheet  = one row per business date AND count (mid | night)
// Every cell is saved on its own through the database function service_count_set,
// which changes that one cell inside the document. So two people counting at the
// same time can never overwrite each other's lines — the fault Fish of the Day had
// to be repaired for in August cannot happen here by construction.
// Service Count and Fish of the Day are INDEPENDENT (Francesco, 11 Dec 2026): nothing here
// writes to Fish of the Day. The kitchen may count 10 and tell the floor 8. The old automatic
// 86 link (service_count_sync86, called from service_count_set) was switched off that day;
// the two pages now sit side by side under Service Management (service-management.js).
// Reads the tables — never a hardcoded copy of the list.
// Every day's count stays saved (one sheet row per date, nothing ever deletes it). The Day
// picker opens any earlier day READ-ONLY (Antonio, Send feedback 11 Dec: "un track… ogni
// giorno resta salvato") — an old count must never move today's 86 list or order ticks.
// SIGN-OFF (Antonio, Send feedback 12 Dec 2026): every chef de partie on shift checks the count and
// signs it with their own employee number, mid-service and end of night apart.
//   • who must sign = CDP and Demi CDP (DCDP) marked Working on that day's rota. Both, because they
//     cover each other: on some days no CDP is on shift at all. Read from staff + roster, never a list here.
//   • service_count_ack keeps name, time and a copy of the count AS SIGNED, written only by the database
//     function service_count_sign. A line changed after a signature shows by name against that person.
// THE LIST IS CHANGED ONLY WITH THE KITCHEN CODE (Antonio, Send feedback 14 Dec 2026: "solo con il kitchen
// code, quindi non da tutti i ragazzi"). Without it the page is a counting sheet: numbers, ticks, signing
// and printing are open to everybody. "Edit list" asks for the code and then shows the sections and every
// line with a grip to drag it, also into another section. The code is checked by the database on EVERY
// change (service_count_edit → svc_check: kitchen code or a master code), is kept only in memory, and is
// forgotten on Done, on leaving the page and after 10 quiet minutes.
// THE MASTER LIST (Antonio, Send feedback 14 Dec 2026). An item is one row in service_count_items, with its unit
// and its photo; service_count_places says which sections show it. The count is kept per ITEM, so an item shown
// in two sections has one number: change it in one and the other already has it. Sections hold no numbers.
//   • Signing is unchanged: one signature per chef per count. A section only SHOWS it: Signed, Not signed, or
//     Re-check when one of its own lines changed after a signature (Francesco, 14 Dec 2026).
//   • Photos sit in their own table and are fetched only when photo_at moves, so the 20-second refresh stays light.
//   • Phone: the sections first, then one section at a time. From 1024 px: sections on the left, lines on the right.
// ══════════════════════════════════════════════════════════════════════════
(function(){
  var SIGN_START = '2026-12-14';   // no sign-off existed before this day, so earlier days are not "missing" one
  // the headings live in service_count_sections since 14 Dec 2026, so the kitchen can change them
  // (Antonio, Send feedback 12 Dec: "modificare le main sections della lista"). A removed section is
  // only hidden: its lines and numbers stay, and "Put back" brings it all back.
  var sections = [], places = [], secFailed = false, editSecs = false, secBusy = false, editCode = '', editIdle = null;
  var SLOTS = { mid: 'Mid-service', night: 'End of night' };
  var UNITS = { both: 'KG + portions', kg: 'KG', portions: 'Portions', pcs: 'Pieces' };
  var items = [], docs = { mid: {}, night: {} }, slot = 'mid', bizDate = null;
  var loadFailed = false, loadSeq = 0, pollTimer = null, askDel = null;
  var unsaved = {};                                      // cells typed and not yet confirmed by the database
  var viewDate = null, pastDays = [], extraItems = [];   // viewDate null = today
  var view = null, tab = 'count', drawn = '';            // view: null = the sections, 'all', or a section's id
  var editTab = 'items', form = null, q = '', only = '', photoFor = null;
  var photos = {}, photoBusy = false;
  var acks = [], crew = [], crewFromRota = true, signErr = false, signFor = null, signMsg = '', signing = false, signCode = '';

  function esc(s){ return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
  function host(){
    var h = document.getElementById('count-view');
    if (!h){
      h = document.createElement('div'); h.id = 'count-view'; h.className = 'ops-view'; h.style.display = 'none';
      var ref = document.getElementById('fish-view');
      if (ref && ref.parentNode) ref.parentNode.insertBefore(h, ref.nextSibling); else document.body.appendChild(h);
    }
    return h;
  }
  function shown(){ var h = document.getElementById('count-view'); return !!(h && h.style.display !== 'none'); }
  function warn(msg){ if (typeof kToast === 'function') kToast(msg, true); else console.warn(msg); }
  function readOnly(){ return !!window.DEV_READ_ONLY; }
  function who(){ return window.CURRENT_USER || null; }
  function shownDate(){ return viewDate || bizDate; }
  function past(){ return !!viewDate && viewDate !== bizDate; }
  function dayLabel(d, long){ return new Date(d + 'T12:00:00').toLocaleDateString('en-GB', long ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }); }
  function cell(s, id){ return (docs[s] && docs[s][id]) || {}; }
  function typing(){ var a = document.activeElement; return !!(a && a.classList && (a.classList.contains('sc-in') || a.classList.contains('sc-code') || ((a.classList.contains('sc-add') || a.classList.contains('sc-secadd')) && a.value))); }
  function has(v){ return String(v == null ? '' : v).trim() !== ''; }
  function itemById(id){ return items.concat(extraItems).filter(function(i){ return i.id === id; })[0] || null; }
  function put(id, html){ var el = document.getElementById(id); if (el && el._x !== html){ el._x = html; el.innerHTML = html; } }   // unchanged = left alone, so a tap on it is never lost

  // ── icons ──────────────────────────────────────────────────────────────────
  function svg(p){ return '<svg viewBox="0 0 24 24" aria-hidden="true">' + p + '</svg>'; }
  var I = {
    meat: svg('<path d="M4 13c0-5 4-9 9-9 4 0 7 2.500 7 6 0 3-2 4-4 5s-2 5-6 5c-3.500 0-6-3-6-7z"/><circle cx="13.500" cy="9.500" r="2"/>'),
    fish: svg('<path d="M3 12c3-5 8-6 12.500-4L19 5v14l-3.500-3C11 18 6 17 3 12z"/><path d="M7.500 11h.01"/>'),
    lunch: svg('<rect x="3" y="8" width="18" height="11" rx="2"/><path d="M9 8V5h6v3M3 13h18"/>'),
    brunch: svg('<path d="M12 3c4 0 8 3.500 8 8.500S16.500 21 12 21s-8-4-8-9S8 3 12 3z"/><circle cx="12" cy="12" r="3.500"/>'),
    pastry: svg('<path d="M6 11h12l-1.500 9h-9z"/><path d="M6 11a3 3 0 0 1 1-5 5 5 0 0 1 10 0 3 3 0 0 1 1 5"/>'),
    plate: svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/>'),
    all: svg('<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>'),
    link: svg('<path d="M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.600-5.600l-1 1"/><path d="M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.600 5.600l1-1"/>'),
    cart: svg('<path d="M3 4h2.500l2 11h10l2-8H6.500"/><circle cx="9" cy="19" r="1.300"/><circle cx="16" cy="19" r="1.300"/>'),
    no: svg('<circle cx="12" cy="12" r="8.500"/><path d="M6 6l12 12"/>'),
    ok: svg('<circle cx="12" cy="12" r="9"/><path d="M8 12.500l3 3 5-6"/>'),
    wait: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
    again: svg('<path d="M20 11a8 8 0 1 0-2 6"/><path d="M20 5v6h-6"/>'),
    cam: svg('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.500"/>')
  };
  function secIcon(n){ n = String(n || '').toLowerCase();
    return /fish|sea|raw|crudo/.test(n) ? I.fish : /meat|grill|butcher/.test(n) ? I.meat : /brunch|breakfast|egg/.test(n) ? I.brunch : /lunch/.test(n) ? I.lunch : /pastry|dessert|bak/.test(n) ? I.pastry : I.plate; }
  function pic(i, secName){ var p = photos[i.id];
    return '<span class="sc-ph" data-ph="' + i.id + '">' + (i.photo_at && p ? '<img alt="" src="' + p.data + '">' : secIcon(secName)) + '</span>'; }

  // Any other screen opening must close this one. The app keeps its own list of
  // screens in two places; rather than edit both, this screen takes itself down.
  ['hideAllPages', 'switchStation'].forEach(function(fn){
    var orig = window[fn];
    if (typeof orig !== 'function') return;
    window[fn] = function(){
      var h = document.getElementById('count-view'); if (h) h.style.display = 'none';
      lockEdit(); stopPoll();
      return orig.apply(this, arguments);
    };
  });


  async function load(){
    var my = ++loadSeq;
    bizDate = (typeof TODAY !== 'undefined' && TODAY) ? TODAY : new Date(Date.now() + 4 * 3600000).toISOString().slice(0, 10);
    var day = shownDate(), res = await Promise.all([
      sb.from('service_count_items').select('*').eq('active', true).order('sort_order').order('created_at'),
      sb.from('service_count_sheet').select('slot,doc').eq('biz_date', day),
      sb.from('service_count_sheet').select('biz_date,slot').lt('biz_date', bizDate).order('biz_date', { ascending: false }).limit(400),
      sb.from('service_count_sections').select('*').order('sort_order').order('created_at'),
      sb.from('service_count_ack').select('*').eq('biz_date', day).order('signed_at'),
      sb.from('staff').select('id,name,designation,station_key,sort_order,active'),
      sb.from('roster').select('staff_id,status').eq('work_date', day),
      sb.from('service_count_places').select('*').order('sort_order')
    ]);
    if (my !== loadSeq) return false;      // a newer read (another day, perhaps) has started: this one is out of date
    signErr = !!(res[4].error || res[5].error || res[6].error);
    if (!signErr) setCrew(res[4].data || [], res[5].data || [], res[6].data || []);
    loadFailed = !!(res[0].error || res[1].error);
    if (!res[2].error){
      var seen = {};
      pastDays = [];
      (res[2].data || []).forEach(function(r){ if (!seen[r.biz_date]){ seen[r.biz_date] = []; pastDays.push(r.biz_date); } seen[r.biz_date].push(r.slot); });
      pastDays = pastDays.map(function(d){ return { date: d, slots: seen[d] }; });
    }
    secFailed = !!(res[3].error || res[7].error);
    if (!res[3].error) sections = res[3].data || [];
    if (res[0].error) warn('The count list could not be loaded — reopen Service Count.');
    else items = res[0].data || [];
    if (!res[7].error) places = res[7].data || [];
    else if (!places.length) places = items.map(function(i){ var s = secByName(i.section); return s ? { item_id: i.id, section_id: s.id, sort_order: i.sort_order } : null; }).filter(Boolean);   // each line at least under its first section
    if (res[1].error) warn('This count could not be loaded — reopen before typing, so nothing is lost.');
    else {
      var next = { mid: {}, night: {} };
      (res[1].data || []).forEach(function(r){ if (next[r.slot]) next[r.slot] = r.doc || {}; });
      docs = next; overlay();
    }
    // an earlier day may hold lines that have since been taken off the list: show them too
    extraItems = [];
    if (past() && !res[0].error){
      var known = {}; items.forEach(function(i){ known[i.id] = 1; });
      var missing = Object.keys(docs.mid).concat(Object.keys(docs.night)).filter(function(id){ if (known[id]) return false; known[id] = 1; return true; });
      if (missing.length){
        var x = await sb.from('service_count_items').select('*').in('id', missing);
        if (my !== loadSeq) return false;
        if (!x.error) extraItems = x.data || [];
      }
    }
    if (view && view !== 'all' && !groups().some(function(g){ return g.id === view; })) view = null;
    loadPhotos();
    return true;
  }
  // the photos follow the page and never hold it up; only new or changed ones are fetched
  async function loadPhotos(){
    if (photoBusy) return;
    var want = items.concat(extraItems).filter(function(i){ return i.photo_at && (!photos[i.id] || photos[i.id].at !== i.photo_at); });
    if (!want.length) return;
    photoBusy = true;
    try {
      for (var n = 0; n < want.length; n += 25){
        var part = want.slice(n, n + 25), r = await sb.from('service_count_photos').select('item_id,data').in('item_id', part.map(function(i){ return i.id; }));
        if (r.error) break;      // icons stay; the next refresh asks again
        (r.data || []).forEach(function(p){ var i = part.filter(function(x){ return x.id === p.item_id; })[0]; if (i && /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(p.data)) photos[p.item_id] = { at: i.photo_at, data: p.data }; });
      }
    } catch (e){ console.warn(e); }
    photoBusy = false;
    Array.prototype.forEach.call(document.querySelectorAll('#count-view .sc-ph[data-ph]'), function(el){
      var i = itemById(el.dataset.ph), p = photos[el.dataset.ph], im = el.querySelector('img');
      if (i && i.photo_at && p && (!im || im.getAttribute('src') !== p.data)) el.innerHTML = '<img alt="" src="' + p.data + '">'; });
  }
  function liveSecs(){ return sections.filter(function(x){ return x.active; }); }
  function secsOf(id){ return liveSecs().filter(function(s){ return places.some(function(p){ return p.item_id === id && p.section_id === s.id; }); }); }
  function rowsOf(secId, pool){
    return places.filter(function(p){ return p.section_id === secId; }).map(function(p){ return pool.filter(function(i){ return i.id === p.item_id; })[0]; }).filter(Boolean);
  }
  function counted(id){ return docs.mid[id] || docs.night[id]; }
  // what the page shows: the sections in use with their lines. An earlier day also keeps every line counted that
  // day, whatever happened to the line or to its section since
  function groups(){
    var pool = past() ? items.concat(extraItems) : items, got = {};
    var out = liveSecs().map(function(s){ return { id: s.id, name: s.name, rows: rowsOf(s.id, pool) }; });
    if (past()) sections.forEach(function(s){ if (s.active) return; var r = rowsOf(s.id, pool).filter(function(i){ return counted(i.id); }); if (r.length) out.push({ id: s.id, name: s.name, rows: r }); });
    out.forEach(function(g){ g.rows.forEach(function(i){ got[i.id] = 1; }); });
    if (past()){
      var rest = pool.filter(function(i){ return !got[i.id] && counted(i.id); });
      if (rest.length) out.push({ id: 'gone', name: 'No longer in a section', rows: rest });
    }
    return out;
  }
  // every line once, however many sections show it
  function lines(){ var got = {}, out = []; groups().forEach(function(g){ g.rows.forEach(function(i){ if (!got[i.id]){ got[i.id] = 1; out.push(i); } }); }); return out; }

  // ── the chefs' sign-off ────────────────────────────────────────────────────
  function isCdp(d){ return /^(d\.?\s*)?c\.?\s*d\.?\s*p\.?$|chef de partie/i.test(String(d || '').trim()); }
  function setCrew(a, staff, rota){
    acks = a;
    var cdps = staff.filter(function(p){ return isCdp(p.designation); }), st = {};
    rota.forEach(function(r){ st[r.staff_id] = r.status; });
    crewFromRota = rota.length > 0;      // no rota saved for the day: ask every chef de partie, and say so
    crew = cdps.filter(function(p){ return crewFromRota ? st[p.id] === 'working' : p.active; })
      .sort(function(x, y){ return (x.sort_order || 0) - (y.sort_order || 0) || String(x.name).localeCompare(String(y.name)); });
  }
  function hasCount(s){ var d = docs[s] || {}; return Object.keys(d).some(function(id){ var c = d[id] || {}; return String(c.kg || '').trim() !== '' || String(c.portions || '').trim() !== ''; }); }
  function ackOf(s, id){ return acks.filter(function(a){ return a.slot === s && a.staff_id === id; })[0] || null; }
  function changedIds(a){
    var was = a.doc || {}, now = docs[a.slot] || {}, seen = {};
    return Object.keys(was).concat(Object.keys(now)).filter(function(id){
      if (seen[id]) return false; seen[id] = 1;
      var x = was[id] || {}, y = now[id] || {};
      return ['kg', 'portions', 'order', 'dont'].some(function(f){ return String(x[f] || '').trim() !== String(y[f] || '').trim(); });
    });
  }
  function changedSince(a){ return changedIds(a).map(function(id){ var i = itemById(id); return i ? i.name : 'a line since taken off the list'; }); }
  function signState(s){
    var ok = [], again = [], miss = [];
    crew.forEach(function(p){ var a = ackOf(s, p.id); if (!a) miss.push(p); else if (changedSince(a).length) again.push(p); else ok.push(p); });
    return { ok: ok, again: again, miss: miss, extra: acks.filter(function(a){ return a.slot === s && !crew.some(function(p){ return p.id === a.staff_id; }); }) };
  }
  function signAsked(){ return shownDate() >= SIGN_START; }
  function at(t){ return new Date(t).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit' }); }
  function names(list){ return list.map(function(p){ return esc(p.name); }).join(' · '); }
  function tabBadge(s){ return (signErr || !signAsked() || !crew.length) ? '' : ' <small>' + signState(s).ok.length + '/' + crew.length + ' signed</small>'; }
  // what one section shows of the signatures: the chefs sign the whole count, so a section is Signed when they all
  // have, and Re-check when one of ITS lines changed after somebody signed
  function secState(g){
    var ids = {}, n = 0; g.rows.forEach(function(i){ ids[i.id] = 1; var c = cell(slot, i.id); if (has(c.kg) || has(c.portions)) n++; });
    var st = { counted: n, k: '', t: '', i: '' };
    if (!signAsked() || signErr) return st;
    var mine = acks.filter(function(a){ return a.slot === slot; });
    var signedCrew = crew.filter(function(p){ return ackOf(slot, p.id); }).length;
    if (mine.some(function(a){ return changedIds(a).some(function(id){ return ids[id]; }); })){ st.k = 'again'; st.t = 'Re-check'; st.i = I.again; }
    else if (mine.length && signedCrew === crew.length){ st.k = 'ok'; st.t = 'Signed ' + at(mine[mine.length - 1].signed_at); st.i = I.ok; }
    else if (mine.length && crew.length){ st.k = 'wait'; st.t = signedCrew + ' of ' + crew.length + ' signed'; st.i = I.wait; }
    else { st.k = 'wait'; st.t = 'Not signed'; st.i = I.wait; }
    return st;
  }
  function pill(st){ return st.t ? '<span class="sc-pill sc-p-' + st.k + '">' + st.i + '<span>' + st.t + '</span></span>' : ''; }
  function ringHtml(){
    if (!signAsked()) return '';
    var st = signState(slot), m = crew.length, ok = st.ok.length, done = !signErr && m && ok === m, t;
    if (signErr) t = 'Could not be loaded — reopen Service Count';
    else if (!m) t = 'No chef de partie on the rota this day';
    else if (done) t = 'All ' + m + ' chefs de partie have checked this count';
    else t = [st.miss.length ? (past() ? 'Did not sign: ' : 'Waiting for ') + names(st.miss) : '', st.again.length ? 'Changed after signing: ' + names(st.again) : ''].filter(Boolean).join('<br>');
    var r = 25, c = 2 * Math.PI * r;
    return '<button type="button" class="sc-ring' + (done ? ' sc-done' : '') + (tab === 'sign' && view === 'all' ? ' on' : '') + '" data-act="gosign">' +
      '<span class="sc-dial"><svg viewBox="0 0 60 60" aria-hidden="true"><circle cx="30" cy="30" r="' + r + '"/>' + (ok && !signErr ? '<circle class="sc-arc" cx="30" cy="30" r="' + r + '" stroke-dasharray="' + (c * ok / m).toFixed(1) + ' ' + c.toFixed(1) + '" transform="rotate(-90 30 30)"/>' : '') + '</svg><b>' + (signErr || !m ? '–' : ok + '/' + m) + '</b></span>' +
      '<span class="sc-ringt"><b>Chefs signed</b><span>' + t + '</span></span><span class="sc-chev" aria-hidden="true">›</span></button>';
  }
  function cardsHtml(){
    var all = lines(), n = all.filter(function(i){ var c = cell(slot, i.id); return has(c.kg) || has(c.portions); }).length;
    return groups().map(function(g){ var st = secState(g);
      return '<button type="button" class="sc-sect' + (view === g.id ? ' on' : '') + '" data-view="' + g.id + '"><span class="sc-ico">' + secIcon(g.name) + '</span>' +
        '<span class="sc-cardt"><b>' + esc(g.name) + '</b><small>' + g.rows.length + (g.rows.length === 1 ? ' item' : ' items') + ' · ' + st.counted + ' counted</small></span>' + pill(st) + '<span class="sc-chev" aria-hidden="true">›</span></button>'; }).join('') +
      '<button type="button" class="sc-sect sc-cardall' + (view === 'all' && tab === 'count' ? ' on' : '') + (view ? '' : ' sc-dflt') + '" data-view="all"><span class="sc-ico">' + I.all + '</span><span class="sc-cardt"><b>All items</b><small>' + all.length + ' in one list · ' + n + ' counted</small></span><span class="sc-chev" aria-hidden="true">›</span></button>';
  }
  function codeHtml(){
    return '<div class="sc-codebox"><label for="sc-code">Your employee number</label>' +
      '<input id="sc-code" class="sc-code" type="text" inputmode="numeric" maxlength="12" autocomplete="off" value="' + esc(signCode) + '">' +
      '<button type="button" class="sc-btn sc-go" data-act="sign"' + (signing ? ' disabled' : '') + '>' + (signing ? 'Signing…' : 'Sign') + '</button>' +
      '<button type="button" class="sc-btn" data-act="signno">Cancel</button>' +
      (signMsg ? '<div class="sc-codemsg" role="alert">' + esc(signMsg) + '</div>' : '') + '</div>';
  }
  function signPanelHtml(){
    if (!signAsked()) return '<div class="sc-sec sc-signbox"><div class="sc-sechead"><span>Checked and signed</span></div><div class="sc-signnote">The chefs’ sign-off started on ' + esc(dayLabel(SIGN_START)) + ', so there is none for this day.</div></div>';
    var can = !past() && hasCount(slot), body;
    if (signErr) body = '<div class="sc-signnote">The sign-off could not be loaded — reopen Service Count.</div>';
    else {
      body = (!past() && !can ? '<div class="sc-signnote">Nothing is counted yet. The chefs can sign once the ' + esc(SLOTS[slot].toLowerCase()) + ' count has numbers.</div>' : '') +
        (crewFromRota ? '' : '<div class="sc-signnote">There is no rota saved for this day, so every chef de partie is listed.</div>') +
        crew.map(function(p){
          var a = ackOf(slot, p.id), ch = a ? changedSince(a) : [], cls = !a ? 'miss' : (ch.length ? 'again' : 'ok');
          var txt = !a ? (past() ? 'Did not sign' : 'Not signed yet') : 'Signed ' + at(a.signed_at) + (ch.length ? ' — changed since: ' + ch.slice(0, 4).map(esc).join(', ') + (ch.length > 4 ? ' and ' + (ch.length - 4) + ' more' : '') : '');
          return '<div class="sc-srow sc-s-' + cls + '"><div class="sc-sname">' + esc(p.name) + ' <small>' + esc(p.designation) + '</small></div><div class="sc-sstate">' + txt + '</div>' +
            (can && cls !== 'ok' && signFor !== p.id ? '<button type="button" class="sc-btn" data-sign="' + p.id + '">' + (a ? 'Sign again' : 'Sign') + '</button>' : '') + '</div>' +
            (can && signFor === p.id ? codeHtml() : ''); }).join('') +
        signState(slot).extra.map(function(a){ var ch = changedSince(a);
          return '<div class="sc-srow sc-s-' + (ch.length ? 'again' : 'ok') + '"><div class="sc-sname">' + esc(a.name) + ' <small>' + esc(a.designation || '') + '</small></div><div class="sc-sstate">Also signed ' + at(a.signed_at) + (ch.length ? ' — changed since: ' + ch.slice(0, 4).map(esc).join(', ') + (ch.length > 4 ? ' and ' + (ch.length - 4) + ' more' : '') : '') + '</div></div>'; }).join('') +
        (can ? (signFor === 'any' ? codeHtml() : '<div class="sc-signmore"><button type="button" class="sc-btn" data-sign="any">Someone else signs</button></div>') : '');
    }
    return '<div class="sc-sec sc-signbox"><div class="sc-sechead"><span>Checked and signed</span><small>' + esc(SLOTS[slot]) + '</small></div>' + body + '</div>';
  }
  function drawSign(focus){
    put('sc-sign', signPanelHtml());
    if (focus){ var i = document.getElementById('sc-code'); if (i){ i.focus(); i.select(); } }
  }
  function closeSign(){ signFor = null; signMsg = ''; signCode = ''; }
  async function sign(){
    if (signing || !signFor) return;
    var inp = document.getElementById('sc-code'), code = inp ? inp.value.trim() : '';
    signCode = code;
    if (!code){ signMsg = 'Type your employee number first.'; drawSign(true); return; }
    if (readOnly()){ signMsg = 'DEV site is read-only — nothing is saved here. Tap the DEV badge (bottom-left) to test signing.'; drawSign(true); return; }
    var s = slot, f = signFor;
    signing = true; signMsg = ''; drawSign();
    var why = null;
    try {
      // a number typed a moment ago must be inside what is signed: let its save finish first
      for (var n = 0; n < 40 && Object.keys(unsaved).length; n++) await new Promise(function(r){ setTimeout(r, 150); });
      if (Object.keys(unsaved).length) why = 'net';
      else {
        var r = await sb.rpc('service_count_sign', { p_date: bizDate, p_slot: s, p_code: code, p_staff: f === 'any' ? null : f });
        if (r.error || !r.data){ console.warn('service_count_sign failed', r.error); why = 'net'; }
        else if (!r.data.ok) why = r.data.why;
        else if (typeof kToast === 'function') kToast(r.data.name + ' signed the ' + SLOTS[s].toLowerCase() + ' count.');
      }
    } catch (e){ console.warn(e); why = 'net'; }
    signing = false;
    if (why){
      signMsg = { code: 'That employee number is not on the staff list.', other: 'That number belongs to someone else. Use your own name, or “Someone else signs”.', empty: 'Nothing is counted yet, so there is nothing to sign.', day: 'A new day has started. Reopen Service Count and sign again.' }[why] || 'NOT signed — check the connection and try again.';
      drawSign(true); return;
    }
    closeSign(); await refresh(true);
  }

  // ── one cell, saved on its own ─────────────────────────────────────────────
  // A number is on the page at once and stays in "unsaved" until the database has it, so moving between sections,
  // counts and refreshes can never lose it or put it in the wrong count. One write at a time per cell, in order.
  function overlay(){ Object.keys(unsaved).forEach(function(k){ var u = unsaved[k]; if (u.date !== shownDate()) return; if (!docs[u.s][u.id]) docs[u.s][u.id] = {}; docs[u.s][u.id][u.f] = u.v; }); }
  function setCell(id, field, value, wait){
    if (past()){ warn('An earlier day is kept as it was — go back to Today to count.'); return false; }
    if (loadFailed){ warn('Not saved — today’s count did not load. Reopen Service Count first.'); return false; }
    var k = bizDate + '|' + slot + '|' + id + '|' + field;
    if (!docs[slot][id]) docs[slot][id] = {};
    docs[slot][id][field] = value;
    if (readOnly()){ warn('DEV site is read-only — nothing is saved here. Tap the DEV badge (bottom-left) to test saving.'); return true; }
    var u = unsaved[k] || (unsaved[k] = { date: bizDate, s: slot, id: id, f: field });
    u.v = value; u.bad = false;
    if (u.t) clearTimeout(u.t);
    u.t = setTimeout(function(){ u.t = null; send(k); }, wait || 0);
    return true;
  }
  async function send(k){
    var u = unsaved[k]; if (!u || u.busy || u.t) return;
    var v = u.v, r = null; u.busy = true; savedLine();
    try { r = await sb.rpc('service_count_set', { p_date: u.date, p_slot: u.s, p_item: u.id, p_field: u.f, p_value: String(v == null ? '' : v), p_by: who() }); } catch (e){ console.warn(e); }
    u.busy = false;
    if (!r || r.error){
      console.warn('service_count_set failed', r && r.error); u.bad = true;
      var i = itemById(u.id); warn((i ? i.name : 'That line') + ' was NOT saved — check the connection, then tap “Try again”.');
    } else {
      if (u.v !== v){ if (!u.t) send(k); return; }       // changed again while it was on its way
      delete unsaved[k];
      if (r.data && u.date === shownDate() && !typing()){ docs[u.s] = r.data; overlay(); }
    }
    if (shown()) paint();
  }
  function savedLine(){
    var ks = Object.keys(unsaved), bad = ks.filter(function(k){ return unsaved[k].bad; }).length;
    put('sc-saved', past() ? '' : bad ? '<span class="sc-bad">' + bad + ' not saved</span> <button type="button" class="sc-btn" data-act="retry">Try again</button>' : ks.length ? 'Saving…' : lastTyped ? '✓ Saved' : '');
  }
  var lastTyped = false;

  // ── changing the list: only with the kitchen code ──────────────────────────
  function canEdit(){ return !past() && !secFailed && !loadFailed; }
  function lockEdit(){ editSecs = false; editCode = ''; askDel = null; if (editIdle){ clearTimeout(editIdle); editIdle = null; } if (drag) dragStop(); }
  function keepOpen(){
    if (!editSecs) return;
    if (editIdle) clearTimeout(editIdle);
    editIdle = setTimeout(function(){ lockEdit(); if (shown()) render(); refresh(false); }, 600000);
  }
  async function unlock(sec){
    if (readOnly()){ warn('DEV site is read-only — the list cannot be changed here. Tap the DEV badge (bottom-left) to test it.'); return; }
    var v = await kAskText({ title: 'Edit the count list', body: 'Type the kitchen code.', placeholder: 'Kitchen code', secret: true, numeric: true, ok: 'Open', check: async function(t){
      t = String(t || '').trim(); if (!t) return 'Type the kitchen code.';
      var r = await sb.rpc('service_count_edit_check', { p_code: t });
      if (!r.error && r.data) return '';
      return r.error && r.error.code === '28000' ? 'Wrong code.' : 'Could not check the code. Try again.'; } });
    v = String(v || '').trim(); if (!v || !shown() || past()) return;
    editCode = v; editSecs = true; askDel = null; form = null; q = ''; only = ''; editTab = sec ? 'secs' : 'items'; closeSign(); keepOpen();
    await loadList(); if (!shown() || !editSecs) return;
    render(); window.scrollTo(0, 0);
    var head = sec && Array.prototype.filter.call(document.querySelectorAll('#count-view .sc-ehead'), function(x){ return x.dataset.sec === sec; })[0];
    if (head) head.scrollIntoView({ block: 'center' });
  }
  // every change is written, then read back: what is on screen is what the database holds
  async function edit(op, args, fail){
    if (secBusy || !editSecs) return false;
    if (readOnly()){ warn('DEV site is read-only — the list was not changed.'); return false; }
    secBusy = true; keepOpen();
    var ok = false, wrong = false, taken = false;
    try { var res = await sb.rpc('service_count_edit', { p_code: editCode, p_op: op, p_a: args }); ok = !res.error; wrong = !ok && res.error.code === '28000'; taken = !ok && res.error.code === '23505'; if (!ok) console.warn('list change:', op, res.error); } catch (e){ console.warn(e); }
    if (wrong){ lockEdit(); warn('The kitchen code has changed — open Edit list again.'); }
    else if (taken) warn(fail + ' — that name is already used.');
    else if (!ok) warn(fail + ' — check the connection and try again.');
    var half = {}; Array.prototype.forEach.call(document.querySelectorAll('#count-view .sc-add'), function(x){ if (x.value) half[x.dataset.sec || ''] = x.value; });
    if (editSecs) await loadList(); else await load();
    secBusy = false;
    if (ok && op === 'item_save') form = null;
    if (shown()){ render();   // a name half typed in another box survives the redraw
      Array.prototype.forEach.call(document.querySelectorAll('#count-view .sc-add'), function(x){ var t = half[x.dataset.sec || '']; if (t) x.value = t; }); }
    return ok;
  }
  // only the list is read back while editing (the counts are read again on Done), so the next drag can start at once
  async function loadList(){
    var r = await Promise.all([
      sb.from('service_count_items').select('*').eq('active', true).order('sort_order').order('created_at'),
      sb.from('service_count_sections').select('*').order('sort_order').order('created_at'),
      sb.from('service_count_places').select('*').order('sort_order')]);
    if (r[0].error || r[1].error || r[2].error){ warn('The list could not be read back — reopen Service Count.'); return; }
    items = r[0].data || []; sections = r[1].data || []; places = r[2].data || [];
    loadPhotos();
  }
  async function addItem(section, name, box){
    name = cleanName(name, 60); if (!name || secBusy) return;
    var s = secByName(section), had = items.filter(function(i){ return i.name.toLowerCase() === name.toLowerCase(); })[0];
    if (had && s && places.some(function(p){ return p.item_id === had.id && p.section_id === s.id; })){ warn('"' + had.name + '" is already on the ' + section + ' list.'); return; }
    var also = had ? secsOf(had.id).map(function(x){ return x.name; }) : [];
    if (box) box.value = '';
    var ok = await edit('item_add', { section: section, name: name }, 'The line was not added');
    if (ok && also.length && typeof kToast === 'function') kToast(had.name + ' is the same item as in ' + also.join(' and ') + ': one count for all.');
    var f = Array.prototype.filter.call(document.querySelectorAll('.sc-add'), function(x){ return x.dataset.sec === section; })[0]; if (f){ if (!ok) f.value = name; f.focus(); }
  }
  // the master list's form: one item, everything about it
  function openForm(id){
    var i = id ? itemById(id) : null; if (id && !i) return;
    form = { id: id || null, name: i ? i.name : '', unit: i ? i.unit || 'both' : 'both', secs: i ? secsOf(id).map(function(s){ return s.id; }) : [], photo: undefined, msg: '' };
    render(); window.scrollTo(0, 0);
    if (!id){ var n = document.getElementById('sc-fname'); if (n) n.focus(); }
  }
  async function saveForm(){
    if (!form || secBusy) return;
    var n = cleanName(form.name, 60);
    if (!n){ form.msg = 'Write the item’s name.'; render(); return; }
    if (items.some(function(i){ return i.id !== form.id && i.name.toLowerCase() === n.toLowerCase(); })){ form.msg = '"' + n + '" is already on the list. Open that item and tick the other section.'; render(); return; }
    form.msg = '';
    var a = { id: form.id || '', name: n, unit: form.unit, sections: form.secs };
    if (form.photo !== undefined) a.photo = form.photo;
    if (await edit('item_save', a, 'The item was not saved') && typeof kToast === 'function') kToast(n + ' saved.');
  }
  async function deleteItem(){
    var i = form && form.id && itemById(form.id); if (!i) return;
    var s = secsOf(i.id).map(function(x){ return x.name; });
    var yes = await kAsk({ title: 'Delete ' + i.name + '?', body: (s.length ? 'It leaves ' + s.join(' and ') + '. ' : '') + 'Earlier days keep its numbers. Add the same name again to bring it back.', ok: 'Delete', danger: true });
    if (yes && form){ var was = form; form = null; if (!(await edit('item_off', { id: i.id }, 'The item was not deleted')) && editSecs){ form = was; render(); } }
  }
  // a phone photo is several MB: cut to a square and made small here, before it is sent
  function shrink(file){
    return new Promise(function(done, no){
      var u = URL.createObjectURL(file), im = new Image();
      im.onerror = function(){ URL.revokeObjectURL(u); no(new Error('not a picture')); };
      im.onload = function(){
        var w = im.naturalWidth, h = im.naturalHeight, s = Math.min(w, h), c = document.createElement('canvas'); c.width = c.height = 320;
        var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 320, 320); x.drawImage(im, (w - s) / 2, (h - s) / 2, s, s, 0, 0, 320, 320);
        URL.revokeObjectURL(u);
        for (var ql = 0.8, d = ''; ql > 0.25; ql -= 0.12){ d = c.toDataURL('image/jpeg', ql); if (d.length <= 60000) break; }
        done(d);
      };
      im.src = u;
    });
  }
  async function gotPhoto(inp){
    var f = inp.files && inp.files[0], id = photoFor; inp.value = ''; photoFor = null; if (!f) return;
    var d; try { d = await shrink(f); } catch (e){ warn('That file is not a picture this device can open.'); return; }
    if (!editSecs) return;
    if (form){ form.photo = d; render(); }
    else if (id && await edit('item_photo', { id: id, photo: d }, 'The photo was not saved') && typeof kToast === 'function') kToast('Photo saved.');
  }

  // ── the sections themselves ────────────────────────────────────────────────
  function cleanName(v, max){ return String(v || '').trim().replace(/\s+/g, ' ').slice(0, max || 40); }
  function secById(id){ return sections.filter(function(x){ return x.id === id; })[0]; }
  function secByName(n){ return sections.filter(function(x){ return x.name.toLowerCase() === n.toLowerCase(); })[0]; }
  async function addSection(box){
    var name = cleanName(box.value); if (!name || secBusy) return;
    var had = secByName(name);
    if (had && had.active){ warn('"' + had.name + '" is already a section.'); return; }
    box.value = '';
    if (had) await putBack(had.id); else await edit('sec_add', { name: name }, 'The section was not added');
  }
  function putBack(id){ return edit('sec_back', { id: id }, 'The section was not put back'); }
  async function renameSection(id){
    var x = secById(id); if (!x) return;
    var v = await kAskText({ title: 'Rename ' + x.name, body: 'Its lines and today’s numbers stay where they are.', value: x.name, ok: 'Save', check: function(t){
      t = cleanName(t); if (!t) return 'Write a name.';
      var o = secByName(t); if (o && o.id !== id) return '"' + o.name + '" is already a section' + (o.active ? '.' : ' (removed — put it back instead).');
      return ''; } });
    v = cleanName(v); if (!v || v === x.name) return;
    await edit('sec_rename', { id: id, name: v }, 'The section was not renamed');
  }
  async function removeSection(id){
    var x = secById(id); if (!x) return;
    if (liveSecs().length < 2){ warn('The count needs at least one section.'); return; }
    var n = rowsOf(x.id, items).length;
    var yes = await kAsk({ title: 'Remove ' + x.name + '?', body: (n ? (n === 1 ? 'Its 1 item leaves' : 'Its ' + n + ' items leave') + ' the count too, unless another section also shows them. ' : '') + 'Earlier days stay as they were, and you can put it back from Edit list.', ok: 'Remove', danger: true });
    if (yes) await edit('sec_off', { id: id }, 'The section was not removed');
  }
  function sectionsPanel(){
    var gone = sections.filter(function(x){ return !x.active; });
    return '<div class="sc-edit"><div class="sc-edithead">Sections</div><div class="sc-seclist">' +
      liveSecs().map(function(x){
        return '<div class="sc-secrow" data-secid="' + x.id + '" title="Drag to reorder"><span class="sc-grip" aria-hidden="true">⠿</span><span class="sc-secname">' + esc(x.name) + '</span>' +
          '<button type="button" class="sc-btn" data-secren="' + x.id + '" aria-label="Rename ' + esc(x.name) + '">Rename</button>' +
          '<button type="button" class="sc-btn" data-secdel="' + x.id + '" aria-label="Remove ' + esc(x.name) + '">Remove</button></div>'; }).join('') + '</div>' +
      '<div class="sc-addrow"><input class="sc-add sc-secadd" maxlength="40" placeholder="Add a section…" aria-label="Add a section" autocomplete="off"><button type="button" class="sc-btn" data-act="secadd">Add</button></div>' +
      (gone.length ? '<div class="sc-gone"><b>Removed</b>' + gone.map(function(x){ return '<button type="button" class="sc-btn" data-secback="' + x.id + '">' + esc(x.name) + ' · Put back</button>'; }).join('') + '</div>' : '') +
      '</div>';
  }
  // every line under its section, names only: grip to drag, × to take out of that section, a box to add
  function linesPanel(){
    return '<div class="sc-edit"><div class="sc-edithead">Items in each section</div><datalist id="sc-names">' + items.map(function(i){ return '<option value="' + esc(i.name) + '"></option>'; }).join('') + '</datalist><div class="sc-elist">' + liveSecs().map(function(x){
      return '<div class="sc-ehead" data-sec="' + esc(x.name) + '">' + esc(x.name) + '</div>' +
        rowsOf(x.id, items).map(function(i){ var k = i.id + '|' + x.id;
          return '<div class="sc-erow" data-item="' + i.id + '" title="Drag to move"><span class="sc-grip" aria-hidden="true">⠿</span><span class="sc-secname">' + esc(i.name) + sharedHtml(i, x.id) + '</span>' +
            (askDel === k
              ? '<span class="sc-delask">Take out of ' + esc(x.name) + '? <button type="button" data-delyes="' + k + '">Yes</button><button type="button" data-delno="1">No</button></span>'
              : '<button type="button" class="sc-del" data-del="' + k + '" title="Take out of this section" aria-label="Take ' + esc(i.name) + ' out of ' + esc(x.name) + '">&times;</button>') + '</div>'; }).join('') +
        '<div class="sc-addrow"><input class="sc-add" data-sec="' + esc(x.name) + '" maxlength="60" list="sc-names" placeholder="Add an item to ' + esc(x.name) + '…" aria-label="Add an item to ' + esc(x.name) + '" autocomplete="off">' +
        '<button type="button" class="sc-btn sc-addbtn" data-addsec="' + esc(x.name) + '">Add</button></div>'; }).join('') + '</div></div>';
  }
  function sharedHtml(i, secId){
    var o = secsOf(i.id).filter(function(s){ return s.id !== secId; });
    return o.length ? '<small class="sc-also">' + I.link + '<span>Also in ' + o.map(function(s){ return esc(s.name); }).join(', ') + '</span></small>' : '';
  }
  // the master list
  function masterRows(){
    var t = q.trim().toLowerCase(), list = items.slice().sort(function(a, b){ return a.name.localeCompare(b.name); }).filter(function(i){
      return (!t || i.name.toLowerCase().indexOf(t) >= 0) && (only !== 'photo' || !i.photo_at) && (only !== 'none' || !secsOf(i.id).length); });
    if (!list.length) return '<div class="sc-signnote">' + (items.length ? 'No item matches.' : 'The list is empty.') + '</div>';
    return list.map(function(i){ var s = secsOf(i.id);
      return '<div class="sc-mrow"><button type="button" class="sc-phbtn" data-photo="' + i.id + '" aria-label="' + (i.photo_at ? 'Change' : 'Add') + ' the photo of ' + esc(i.name) + '">' + pic(i, s[0] && s[0].name) + '<span class="sc-cam">' + I.cam + '</span></button>' +
        '<button type="button" class="sc-mopen" data-open="' + i.id + '"><span class="sc-mname">' + esc(i.name) + '</span><span class="sc-munit">' + UNITS[i.unit || 'both'] + '</span>' +
        '<span class="sc-chips">' + (s.length ? s.map(function(x){ return '<i>' + esc(x.name) + '</i>'; }).join('') : '<i class="sc-none">In no section</i>') + '</span></button><span class="sc-chev" aria-hidden="true">›</span></div>'; }).join('');
  }
  function masterPanel(){
    var np = items.filter(function(i){ return !i.photo_at; }).length, ns = items.filter(function(i){ return !secsOf(i.id).length; }).length;
    var chip = function(k, t){ return '<button type="button" class="sc-filt' + (only === k ? ' on' : '') + '" data-only="' + k + '" aria-pressed="' + (only === k) + '">' + t + '</button>'; };
    return '<div class="sc-edit"><div class="sc-mtop"><input id="sc-q" class="sc-q" type="text" placeholder="Search items…" aria-label="Search items" autocomplete="off" value="' + esc(q) + '"><button type="button" class="sc-btn sc-go" data-act="newitem">+ New item</button></div>' +
      '<div class="sc-filts">' + chip('', 'All ' + items.length) + chip('photo', 'No photo ' + np) + chip('none', 'In no section ' + ns) + '</div><div id="sc-mlist">' + masterRows() + '</div></div>';
  }
  function formPanel(){
    var i = form.id ? itemById(form.id) : null, live = liveSecs(), first = live.filter(function(s){ return form.secs.indexOf(s.id) >= 0; })[0];
    var src = form.photo !== undefined ? form.photo : (i && i.photo_at && photos[i.id] ? photos[i.id].data : '');
    var tog = function(on, attr, t){ return '<button type="button" class="sc-opt' + (on ? ' on' : '') + '" ' + attr + ' aria-pressed="' + on + '">' + (on ? '✓ ' : '') + t + '</button>'; };
    return '<div class="sc-edit sc-form"><div class="sc-edithead">' + (i ? esc(i.name) : 'New item') + '</div>' +
      '<div class="sc-fphoto"><span class="sc-ph">' + (src ? '<img alt="" src="' + src + '">' : secIcon(first && first.name)) + '</span><div><button type="button" class="sc-btn" data-act="fphoto">' + (src ? 'Change photo' : 'Add a photo') + '</button>' + (src ? '<button type="button" class="sc-btn" data-act="fnophoto">Remove photo</button>' : '') + '</div></div>' +
      '<label class="sc-flab" for="sc-fname">Name</label><input id="sc-fname" class="sc-q" type="text" maxlength="60" autocomplete="off" value="' + esc(form.name) + '">' +
      '<div class="sc-flab">Counted in</div><div class="sc-opts">' + Object.keys(UNITS).map(function(u){ return tog(form.unit === u, 'data-unit="' + u + '"', UNITS[u]); }).join('') + '</div>' +
      '<div class="sc-flab">Sections</div><div class="sc-opts">' + live.map(function(s){ return tog(form.secs.indexOf(s.id) >= 0, 'data-fsec="' + s.id + '"', esc(s.name)); }).join('') + '</div>' +
      (form.secs.length > 1 ? '<div class="sc-fnote">' + I.link + '<span>One count, shown in all ' + form.secs.length + ' sections.</span></div>' : '') +
      (form.msg ? '<div class="sc-codemsg" role="alert">' + esc(form.msg) + '</div>' : '') +
      '<div class="sc-fend"><button type="button" class="sc-btn sc-go" data-act="fsave">Save</button><button type="button" class="sc-btn" data-act="fcancel">Cancel</button>' + (i ? '<button type="button" class="sc-btn sc-danger" data-act="fdel">Delete item</button>' : '') + '</div></div>';
  }
  function editHtml(){
    return '<input id="sc-file" type="file" accept="image/*" hidden>' + (form ? formPanel() :
      '<div class="sc-seg" role="tablist"><button type="button" role="tab" data-etab="items" aria-selected="' + (editTab === 'items') + '" class="' + (editTab === 'items' ? 'on' : '') + '">Master list</button><button type="button" role="tab" data-etab="secs" aria-selected="' + (editTab === 'secs') + '" class="' + (editTab === 'secs' ? 'on' : '') + '">Sections</button></div>' +
      (editTab === 'items' ? masterPanel() : sectionsPanel() + linesPanel()) +
      '<div class="sc-editend"><button type="button" class="sc-btn on" data-act="secs">Done</button></div>');
  }
  // drag, for sections and for lines: measured once on grab, the row is glued to the finger, the list is
  // only touched on the drop. Near the top or bottom edge the page scrolls by itself, so a line can cross
  // the whole list in one go. With a finger a line is held by its grip, so the rest of the row still scrolls.
  var drag = null;
  function scrollerOf(el){
    for (var p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement){
      if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight + 1) return p; }
    return document.scrollingElement || document.documentElement;
  }
  function dragDown(e){
    var row = e.target.closest ? e.target.closest('.sc-secrow,.sc-erow') : null;
    if (!row || drag || secBusy || e.target.closest('button') || (e.button && e.button !== 0)) return;
    var line = row.classList.contains('sc-erow');
    if (line && e.pointerType !== 'mouse' && !e.target.closest('.sc-grip')) return;
    var rows = Array.prototype.slice.call(row.parentNode.children), from = rows.indexOf(row);
    if (rows.length < 2) return;
    e.preventDefault();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();   // no keyboard under a moving row
    var sc = scrollerOf(row), box = rows.map(function(x){ var b = x.getBoundingClientRect(); return { top: b.top + sc.scrollTop, h: b.height }; });
    drag = { row: row, rows: rows, box: box, from: from, to: from, sc: sc, y: e.clientY, y0: e.clientY + sc.scrollTop, pid: e.pointerId, line: line };
    try { row.setPointerCapture(e.pointerId); } catch (x){}
    row.classList.add('sc-held');
    document.addEventListener('pointermove', dragMove, { passive: false });
    document.addEventListener('pointerup', dragUp, true);
    document.addEventListener('pointercancel', dragUp, true);
    drag.raf = requestAnimationFrame(dragScroll);
  }
  function dragMove(e){
    if (!drag || e.pointerId !== drag.pid) return;
    e.preventDefault(); drag.y = e.clientY; dragPlace();
  }
  function dragScroll(){
    if (!drag) return;
    var d = drag, page = d.sc === (document.scrollingElement || document.documentElement), b = page ? { top: 0, bottom: window.innerHeight } : d.sc.getBoundingClientRect();
    var zone = Math.min(110, (b.bottom - b.top) / 5), up = b.top + zone - d.y, down = d.y - (b.bottom - zone), by = up > 0 ? -up : down > 0 ? down : 0;
    if (by && Math.abs(d.y + d.sc.scrollTop - d.y0) > 4){
      var was = d.sc.scrollTop; d.sc.scrollTop = was + Math.max(-16, Math.min(16, by / 5 + (by < 0 ? -1 : 1)));
      if (d.sc.scrollTop !== was) dragPlace();
    }
    d.raf = requestAnimationFrame(dragScroll);
  }
  // a line may stand after a section heading or after another line, never above the first heading or under an "Add" box
  function lineFits(d, to){
    var prev = to > d.from ? d.rows[to] : d.rows[to - 1];
    return !!prev && !prev.classList.contains('sc-addrow');
  }
  function dragPlace(){
    var d = drag, n = d.box.length, me = d.box[d.from];
    var lo = d.line ? d.box[0].top + d.box[0].h : d.box[0].top, hi = d.line ? d.box[n - 1].top : d.box[n - 1].top + d.box[n - 1].h;
    var dy = Math.max(lo - me.top, Math.min(hi - me.h - me.top, d.y + d.sc.scrollTop - d.y0));
    var top = me.top + dy, bottom = top + me.h, to = d.from;
    d.box.forEach(function(b, i){ var mid = b.top + b.h / 2; if (i < d.from && top < mid) to = Math.min(to, i); if (i > d.from && bottom > mid) to = Math.max(to, i); });
    while (d.line && to !== d.from && !lineFits(d, to)) to += to > d.from ? -1 : 1;
    d.to = to;
    d.row.style.transform = 'translateY(' + dy + 'px)';
    d.rows.forEach(function(x, i){ if (i === d.from) return;
      x.style.transform = i < d.from && i >= to ? 'translateY(' + me.h + 'px)' : i > d.from && i <= to ? 'translateY(-' + me.h + 'px)' : ''; });
  }
  function dragStop(){
    var d = drag; drag = null; cancelAnimationFrame(d.raf);
    document.removeEventListener('pointermove', dragMove, { passive: false });
    document.removeEventListener('pointerup', dragUp, true);
    document.removeEventListener('pointercancel', dragUp, true);
    d.row.classList.remove('sc-held');
    return d;
  }
  function dragUp(e){
    if (!drag || e.pointerId !== drag.pid) return;
    var d = dragStop(), back = function(){ d.rows.forEach(function(x){ x.style.transform = ''; }); };
    if (e.type === 'pointercancel' || d.to === d.from){ back(); return; }
    var moved = d.rows.slice(); moved.splice(d.to, 0, moved.splice(d.from, 1)[0]);
    var out = [], mine = null, left = null;
    if (d.line){
      d.rows.slice(0, d.from).forEach(function(x){ if (x.classList.contains('sc-ehead')) left = x.dataset.sec; });
      moved.forEach(function(x){
        if (x.classList.contains('sc-ehead')) out.push({ name: x.dataset.sec, ids: [] });
        else if (x.dataset.item){ out[out.length - 1].ids.push(x.dataset.item); if (x === d.row) mine = out[out.length - 1]; } });
      if (mine.name !== left && mine.ids.filter(function(id){ return id === d.row.dataset.item; }).length > 1){
        back(); var i = itemById(d.row.dataset.item); warn((i ? i.name : 'That item') + ' is already in ' + mine.name + '.'); return; }
    }
    var a = d.box[d.from], b = d.box[d.to];
    d.row.style.transform = 'translateY(' + (d.to > d.from ? b.top + b.h - a.h - a.top : b.top - a.top) + 'px)';   // rests in its new place while it is saved
    if (!d.line){ edit('sec_order', { ids: moved.map(function(x){ return x.dataset.secid; }) }, 'The section was not moved'); return; }
    edit('item_order', { id: d.row.dataset.item, sections: out.filter(function(s){ return s === mine || s.name === left; }) }, 'The line was not moved');
  }

  // ── what the count says ────────────────────────────────────────────────────
  function isZero(v){ v = String(v == null ? '' : v).trim().replace(',', '.'); return v !== '' && !isNaN(parseFloat(v)) && parseFloat(v) === 0; }
  function isOut(i, c){ return isZero(i.unit === 'kg' && !has(c.portions) ? c.kg : c.portions); }
  function summaryHtml(){
    var d = docs[slot] || {}, out = [], ord = [];
    lines().forEach(function(i){ var c = d[i.id] || {}; if (isOut(i, c)) out.push(i.name); if (c.order === '1') ord.push(i.name); });
    // both lines are always there: a line that appeared only once something was 86 pushed the
    // whole list down under the finger of whoever was still counting (seen while testing)
    return '<div class="sc-sum sc-sum86' + (out.length ? '' : ' sc-quiet') + '"><b>86 — none left</b><span>' + (out.length ? out.map(esc).join(' · ') : 'nothing') + '</span></div>' +
           '<div class="sc-sum sc-sumord' + (ord.length ? '' : ' sc-quiet') + '"><b>To order</b><span>' + (ord.length ? ord.map(esc).join(' · ') : 'nothing ticked') + '</span></div>';
  }
  // bring everything on screen up to date without redrawing it: the box being typed in, the scroll and the
  // keyboard stay put, and an item shown in two sections changes in both
  function paint(){
    if (editSecs) return;
    var h = host(), act = document.activeElement;
    Array.prototype.forEach.call(h.querySelectorAll('.sc-row'), function(row){
      var i = itemById(row.dataset.id); if (!i) return;
      var c = cell(slot, i.id);
      row.classList.toggle('sc-out', isOut(i, c));
      Array.prototype.forEach.call(row.querySelectorAll('.sc-in'), function(x){ var v = String(c[x.dataset.f] == null ? '' : c[x.dataset.f]); if (x !== act && x.value !== v) x.value = v; });
      Array.prototype.forEach.call(row.querySelectorAll('[data-step="-1"]'), function(x){ x.disabled = past() || !has(c[x.dataset.f]) || isZero(c[x.dataset.f]); });
      Array.prototype.forEach.call(row.querySelectorAll('.sc-tick'), function(x){ var on = c[x.dataset.t] === '1'; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
    });
    put('sc-summary', summaryHtml()); put('sc-ring', ringHtml()); put('sc-cards', cardsHtml()); savedLine();
    var g = view && view !== 'all' && groups().filter(function(x){ return x.id === view; })[0]; if (g) put('sc-mainpill', pill(secState(g)));
    Array.prototype.forEach.call(h.querySelectorAll('.sc-tab'), function(t){ var sm = t.querySelector('small'), b = /<small>(.*)<\/small>/.exec(tabBadge(t.dataset.slot)); if (sm && b && sm.textContent !== b[1]) sm.textContent = b[1]; });
    if (!signFor) drawSign();
  }
  function step(id, f, dir){
    var raw = String(cell(slot, id)[f] == null ? '' : cell(slot, id)[f]).trim().replace(',', '.');
    if (raw !== '' && !/^\d*\.?\d+$|^\d+\.$/.test(raw)){ warn('“' + raw + '” is not a plain number — type the new one in the box.'); return; }
    var by = f === 'kg' ? 0.5 : 1, n = Math.max(0, Math.round(((raw === '' ? 0 : parseFloat(raw)) + dir * by) * 1000) / 1000);
    lastTyped = true; if (setCell(id, f, String(n), 450)) paint();
  }

  function rowHtml(i, g){
    var c = cell(slot, i.id), m = slot === 'night' ? cell('mid', i.id) : {}, u = i.unit || 'both';
    var ro = past() ? ' readonly tabindex="-1"' : '', dis = past() ? ' disabled' : '';
    var field = function(f, lab){
      return '<div class="sc-nbox"><div class="sc-step"><button type="button" data-step="-1" data-id="' + i.id + '" data-f="' + f + '" aria-label="Less ' + esc(i.name) + '"' + (past() || !has(c[f]) || isZero(c[f]) ? ' disabled' : '') + '>−</button>' +
        '<label><input class="sc-in" inputmode="decimal" autocomplete="off" data-id="' + i.id + '" data-f="' + f + '" aria-label="' + esc(i.name) + ', ' + lab + '" value="' + esc(c[f]) + '"' + ro + '><span class="sc-lab">' + lab + '</span></label>' +
        '<button type="button" data-step="1" data-id="' + i.id + '" data-f="' + f + '" aria-label="More ' + esc(i.name) + '"' + dis + '>+</button></div>' +
        (has(m[f]) ? '<span class="sc-mid">mid ' + esc(m[f]) + (f === 'kg' ? ' kg' : '') + '</span>' : '') + '</div>'; };
    // a number already written in a unit the item no longer uses is still shown, never hidden
    var kg = u === 'both' || u === 'kg' || has(c.kg) || has(m.kg), po = u !== 'kg' || has(c.portions) || has(m.portions);
    return '<div class="sc-row' + (isOut(i, c) ? ' sc-out' : '') + '" data-id="' + i.id + '">' + pic(i, g.name) +
      '<div class="sc-name"><span>' + esc(i.name) + '</span>' + sharedHtml(i, g.id) + '</div>' +
      '<div class="sc-nums">' + (kg ? field('kg', 'KG') : '') + (po ? field('portions', u === 'pcs' ? 'Pieces' : 'Portions') : '') + '</div>' +
      '<div class="sc-ticks"><button type="button" class="sc-tick' + (c.order === '1' ? ' on' : '') + '" data-id="' + i.id + '" data-t="order" aria-pressed="' + (c.order === '1') + '"' + dis + '>' + I.cart + '<span>Order</span></button>' +
      '<button type="button" class="sc-tick sc-dont' + (c.dont === '1' ? ' on' : '') + '" data-id="' + i.id + '" data-t="dont" aria-label="Don’t order" aria-pressed="' + (c.dont === '1') + '"' + dis + '>' + I.no + '<span>Don’t</span></button></div></div>';
  }

  function mainHtml(){
    var gs = groups(), g = gs.filter(function(x){ return x.id === view; })[0] || null, show = g ? [g] : gs;
    var next = g ? gs[gs.indexOf(g) + 1] : null;
    var head = '<div class="sc-mhead"><button type="button" class="sc-back" data-view="">‹ Sections</button><div class="sc-mtitle"><h2>' + (g ? esc(g.name) : 'All items') + '</h2><small>' + SLOTS[slot] + ' · ' + esc(past() ? dayLabel(shownDate()) : 'Today') + '</small></div><span id="sc-mainpill">' + (g ? pill(secState(g)) : '') + '</span></div>' +
      '<div class="sc-segrow"><div class="sc-seg" role="tablist"><button type="button" role="tab" data-tab="count" aria-selected="' + (tab === 'count') + '" class="' + (tab === 'count' ? 'on' : '') + '">Count</button><button type="button" role="tab" data-tab="sign" aria-selected="' + (tab === 'sign') + '" class="' + (tab === 'sign' ? 'on' : '') + '">Signatures</button></div><span id="sc-saved" role="status"></span></div>';
    if (tab === 'sign') return head + '<div id="sc-sign">' + signPanelHtml() + '</div>';
    return head + show.map(function(s){
        return '<div class="sc-sec' + (past() ? ' sc-past' : '') + (g ? ' sc-one' : '') + '"><div class="sc-sechead"><span>' + esc(s.name) + '</span><small>' + s.rows.length + (s.rows.length === 1 ? ' item' : ' items') + '</small>' +
            (canEdit() && s.id !== 'gone' ? '<button type="button" class="sc-hedit" data-editsec="' + esc(s.name) + '" aria-label="Edit the ' + esc(s.name) + ' list">Edit</button>' : '') + '</div>' +
          (s.rows.length ? s.rows.map(function(i){ return rowHtml(i, s); }).join('') : '<div class="sc-signnote">No items in this section yet.</div>') + '</div>'; }).join('') +
      (g && next ? '<button type="button" class="sc-next" data-view="' + next.id + '">Next: ' + esc(next.name) + ' ›</button>' : signAsked() ? '<button type="button" class="sc-next" data-tab="sign">Signatures ›</button>' : '');
  }
  // what decides the shape of the page. Same shape after a refresh = the numbers are painted in, nothing is redrawn
  function shape(){ return JSON.stringify([items, sections, places, extraItems, pastDays, viewDate, bizDate, view, tab, slot, slot === 'night' ? docs.mid : 0, past() ? docs : 0, crewFromRota, secFailed, loadFailed]); }
  function render(){
    if (drag) dragStop();
    var h = host();
    var dayOpts = '<option value="">Today</option>' + pastDays.map(function(p){
      var what = p.slots.length > 1 ? 'mid + night' : (p.slots[0] === 'night' ? 'night' : 'mid');
      return '<option value="' + esc(p.date) + '"' + (p.date === viewDate ? ' selected' : '') + '>' + esc(dayLabel(p.date)) + ' · ' + what + '</option>'; }).join('');
    var pastNote = past() ? '<div class="sc-pastnote">Saved count of ' + esc(dayLabel(viewDate, true)) + ' — kept as it was, read only.</div>' : '';
    h.innerHTML = STYLE +
      '<div class="sc-page' + (editSecs ? ' sc-editing' : view ? ' sc-in1' : '') + '">' +
      '<div class="sc-top"><div class="ops-title">' + (editSecs ? 'Edit the count list' : 'Service Count') + '</div>' +
      (editSecs ? '' : '<div class="ops-subtitle">' + esc(dayLabel(shownDate())) + '</div>') +
      '<div class="sc-bar">' + (editSecs ? '' :
        '<div class="sc-daybar"><label class="sc-daylab" for="sc-day">Day</label><select id="sc-day" class="sc-day">' + dayOpts + '</select>' +
        (past() ? '<button type="button" class="sc-btn" data-act="today">Back to today</button>' : '') + '</div>' +
        '<div class="sc-tabs" role="tablist">' + Object.keys(SLOTS).map(function(k){
          return '<button type="button" role="tab" aria-selected="' + (k === slot) + '" class="sc-tab' + (k === slot ? ' on' : '') + '" data-slot="' + k + '">' + SLOTS[k] + tabBadge(k) + '</button>'; }).join('') + '</div>') +
        '<div class="sc-acts">' + (editSecs ? '' : '<button type="button" class="sc-btn" data-act="print">Print</button>') +
        (canEdit() && !form ? '<button type="button" class="sc-btn' + (editSecs ? ' on' : '') + '" data-act="secs" aria-expanded="' + editSecs + '">' + (editSecs ? 'Done' : 'Edit list') + '</button>' : '') + '</div>' +
      '</div></div>' +
      (editSecs ? editHtml() : pastNote +
        '<div class="sc-cols"><div class="sc-over"><div id="sc-ring">' + ringHtml() + '</div><div id="sc-summary">' + summaryHtml() + '</div><div id="sc-cards">' + cardsHtml() + '</div></div>' +
        '<div class="sc-main">' + mainHtml() + '</div></div>') + '</div>';
    drawn = editSecs ? '' : shape();
    if (!editSecs) savedLine();
  }
  function go(v, t){
    view = v || null; tab = t || 'count'; closeSign(); render();
    var top = document.querySelector('#count-view .sc-page'), y = top ? top.getBoundingClientRect().top : 0;
    if (y < 0) window.scrollTo(0, 0);
  }

  // ── printing: the same sheet as the paper one ──────────────────────────────
  function print(){
    var d = docs[slot] || {};
    var dateLabel = dayLabel(shownDate(), true);
    var body = groups().map(function(g){
      var rows = g.rows.map(function(i){ var c = d[i.id] || {}, o = secsOf(i.id).filter(function(s){ return s.id !== g.id; });
        return '<tr><td>' + esc(i.name) + (o.length ? ' <small>(also ' + o.map(function(s){ return esc(s.name); }).join(', ') + ')</small>' : '') + '</td><td class="n">' + esc(c.kg) + '</td><td class="n">' + esc(c.portions) + (i.unit === 'pcs' && has(c.portions) ? ' pcs' : '') + '</td><td class="n">' + (c.order === '1' ? '&#10003;' : '') + '</td><td class="n">' + (c.dont === '1' ? '&#10003;' : '') + '</td></tr>'; }).join('');
      for (var b = 0; b < (g.rows.length ? 2 : 5); b++) rows += '<tr><td>&nbsp;</td><td></td><td></td><td></td><td></td></tr>';
      return '<tr class="s"><td colspan="5">' + esc(g.name) + '</td></tr>' + rows;
    }).join('');
    var sg = signState(slot), signed = acks.filter(function(a){ return a.slot === slot; });
    var signP = (signErr || !signAsked()) ? '' : '<p class="g"><b>Checked and signed:</b> ' + (signed.length ? signed.map(function(a){ return esc(a.name) + ' ' + at(a.signed_at) + (changedSince(a).length ? ' (changed since)' : ''); }).join(' · ') : 'nobody yet') +
      (sg.miss.length ? '<br><b>Not signed:</b> ' + names(sg.miss) : '') + '</p>';
    var html = '<!doctype html><html><head><meta charset="utf-8"><title>Service count ' + esc(shownDate()) + ' ' + esc(SLOTS[slot]) + '</title><style>' +
      '@page{size:A4;margin:12mm}body{font-family:Arial,Helvetica,sans-serif;color:#000}h1{font-family:Georgia,serif;font-weight:400;letter-spacing:6px;text-align:center;font-size:20pt;margin:0 0 2mm}' +
      'p{text-align:center;margin:0 0 5mm;font-size:10.5pt}table{width:100%;border-collapse:collapse}td,th{border:.6pt solid #000;padding:2.2pt 5pt;font-size:10pt}' +
      'th{font-size:9pt;text-align:center}th:first-child{border-top:none;border-left:none}td.n{text-align:center;width:17%}p.g{text-align:left;margin:4mm 0 0;font-size:10pt}tr.s td{font-weight:700;font-size:11.5pt;padding-top:4pt}' +
      '</style></head><body><h1>ROBERTO’S</h1><p>' + esc(SLOTS[slot]) + ' count · ' + esc(dateLabel) + '</p>' +
      '<table><tr><th></th><th>KG</th><th>Portions</th><th>Order</th><th>Don’t order</th></tr>' + body + '</table>' + signP + '</body></html>';
    var f = document.getElementById('sc-printframe');
    if (!f){ f = document.createElement('iframe'); f.id = 'sc-printframe'; f.setAttribute('aria-hidden', 'true');
      f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'; document.body.appendChild(f); }
    var w = f.contentWindow; w.document.open(); w.document.write(html); w.document.close();
    setTimeout(function(){ try { w.focus(); w.print(); } catch (e){ warn('Could not open the print window.'); } }, 150);
  }
  // ── events (one set, on the host) ──────────────────────────────────────────
  var wired = false;
  function wire(){
    if (wired) return; wired = true;
    var h = host();
    h.addEventListener('input', function(e){
      var t = e.target; if (!t.classList) return;
      if (t.id === 'sc-q'){ q = t.value; var l = document.getElementById('sc-mlist'); if (l) l.innerHTML = masterRows(); return; }
      if (t.id === 'sc-fname'){ if (form) form.name = t.value; return; }
      if (!t.classList.contains('sc-in')) return;
      lastTyped = true; if (setCell(t.dataset.id, t.dataset.f, t.value.trim(), 450)) paint();
    });
    h.addEventListener('pointerdown', dragDown);
    ['pointerdown', 'input'].forEach(function(ev){ h.addEventListener(ev, keepOpen); });
    h.addEventListener('keydown', function(e){
      var t = e.target; if (e.key !== 'Enter' || !t.classList) return;
      if (t.classList.contains('sc-code')){ e.preventDefault(); sign(); return; }
      if (t.id === 'sc-fname'){ e.preventDefault(); saveForm(); return; }
      if (t.classList.contains('sc-secadd')){ e.preventDefault(); addSection(t); return; }
      if (t.classList.contains('sc-add')){ e.preventDefault(); addItem(t.dataset.sec, t.value, t); return; }
      if (!t.classList.contains('sc-in')) return;
      e.preventDefault();
      var all = Array.prototype.slice.call(h.querySelectorAll('.sc-in[data-f="' + t.dataset.f + '"]'));
      var n = all[all.indexOf(t) + 1]; if (n){ n.focus(); n.select(); } else t.blur();
    });
    h.addEventListener('change', function(e){
      var t = e.target; if (!t.classList) return;
      if (t.id === 'sc-file'){ gotPhoto(t); return; }
      if (!t.classList.contains('sc-day')) return;
      viewDate = t.value || null; lockEdit(); closeSign(); lastTyped = false; refresh(true);
    });
    h.addEventListener('focusout', function(){ setTimeout(function(){ if (!typing() && shown()) paint(); }, 60); });
    h.addEventListener('click', function(e){
      var b = e.target.closest ? e.target.closest('button') : null; if (!b) return;
      var a = b.dataset.act;
      if (b.dataset.slot){ slot = b.dataset.slot; askDel = null; closeSign(); try { sessionStorage.setItem('sc-slot-' + bizDate, slot); } catch (x){} render(); refresh(false); return; }
      if (b.dataset.view !== undefined){ go(b.dataset.view); return; }
      if (b.dataset.tab){ go(view || 'all', b.dataset.tab); return; }
      if (b.dataset.step){ step(b.dataset.id, b.dataset.f, +b.dataset.step); return; }
      if (a === 'print'){ print(); return; }
      if (a === 'retry'){ Object.keys(unsaved).forEach(function(k){ unsaved[k].bad = false; send(k); }); return; }
      if (a === 'secs'){ if (editSecs){ lockEdit(); render(); window.scrollTo(0, 0); refresh(false); } else unlock(); return; }
      if (b.dataset.editsec){ unlock(b.dataset.editsec); return; }
      if (b.dataset.etab){ editTab = b.dataset.etab; askDel = null; render(); return; }
      if (b.dataset.only !== undefined){ only = b.dataset.only; render(); return; }
      if (a === 'newitem'){ openForm(null); return; }
      if (b.dataset.open){ openForm(b.dataset.open); return; }
      if (b.dataset.photo || a === 'fphoto'){ photoFor = b.dataset.photo || null; document.getElementById('sc-file').click(); return; }
      if (a === 'fnophoto'){ form.photo = ''; render(); return; }
      if (b.dataset.unit){ form.unit = b.dataset.unit; render(); return; }
      if (b.dataset.fsec){ var fi = form.secs.indexOf(b.dataset.fsec); if (fi < 0) form.secs.push(b.dataset.fsec); else form.secs.splice(fi, 1); render(); return; }
      if (a === 'fsave'){ saveForm(); return; }
      if (a === 'fcancel'){ form = null; render(); return; }
      if (a === 'fdel'){ deleteItem(); return; }
      if (a === 'secadd'){ addSection(b.parentNode.querySelector('.sc-secadd')); return; }
      if (b.dataset.secren){ renameSection(b.dataset.secren); return; }
      if (b.dataset.secdel){ removeSection(b.dataset.secdel); return; }
      if (b.dataset.secback){ putBack(b.dataset.secback); return; }
      if (a === 'today'){ viewDate = null; askDel = null; closeSign(); refresh(true); return; }
      if (a === 'gosign'){ go('all', 'sign'); return; }
      if (a === 'sign'){ sign(); return; }
      if (a === 'signno'){ closeSign(); drawSign(); return; }
      if (b.dataset.sign){ signFor = b.dataset.sign; signMsg = ''; signCode = ''; drawSign(true); return; }
      if (b.dataset.t){
        var id = b.dataset.id, f = b.dataset.t, other = f === 'order' ? 'dont' : 'order', c = cell(slot, id), on = c[f] === '1' ? '' : '1';
        lastTyped = true; if (!setCell(id, f, on)) return;
        if (on === '1' && c[other] === '1') setCell(id, other, '');     // one or the other, like the two columns on the paper
        paint(); return;
      }
      if (b.dataset.addsec){ var inp = b.parentNode.querySelector('.sc-add'); if (inp) addItem(b.dataset.addsec, inp.value, inp); return; }
      if (b.dataset.del){ askDel = b.dataset.del; render(); return; }
      if (b.dataset.delno){ askDel = null; render(); return; }
      if (b.dataset.delyes){ var p = b.dataset.delyes.split('|'); askDel = null; edit('item_out', { id: p[0], section: (secById(p[1]) || {}).name }, 'The line was not taken out'); return; }
    });
  }
  // another tablet's lines arrive here; never while someone is typing or a save is on its way
  async function refresh(force){
    if (!shown()) return;
    if (!force && (past() || typing() || Object.keys(unsaved).length || askDel || editSecs || signFor)) return;
    if (!(await load()) || !shown() || (!force && (typing() || editSecs || signFor))) return;
    if (force || shape() !== drawn) render(); else paint();
  }
  function stopPoll(){ if (pollTimer){ clearInterval(pollTimer); pollTimer = null; } }

  window.openServiceCount = async function(){
    if (typeof activeStation !== 'undefined') { try { activeStation = 'service_count'; } catch (e){} }
    hideAllPages();
    var h = host(); h.style.display = 'block';
    var fb = document.querySelector('.footer-bar'); if (fb) fb.style.display = 'flex';
    var fl = document.getElementById('foot-label'); if (fl) fl.textContent = 'Service Count';
    h.innerHTML = STYLE + '<div class="ops-title">Service Count</div><div class="ops-subtitle">Loading…</div>';
    wire();
    viewDate = null; view = null; tab = 'count'; lastTyped = false; lockEdit(); closeSign();
    await load();
    var saved = null; try { saved = sessionStorage.getItem('sc-slot-' + bizDate); } catch (x){}
    // the first count is at mid-service; from 6 in the evening (Dubai) it opens on the night count
    var hr = new Date(Date.now() + 4 * 3600000).getUTCHours();
    slot = SLOTS[saved] ? saved : ((hr >= 18 || hr < 6) ? 'night' : 'mid');
    render();
    stopPoll(); pollTimer = setInterval(function(){ refresh(false); }, 20000);
  };

  var STYLE = '<style id="sc-style">' +
    '.sc-page{max-width:1240px}.sc-page button{font-family:var(--font-sans);-webkit-tap-highlight-color:transparent;touch-action:manipulation}.sc-page svg{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}' +
    '.sc-page button:focus-visible,.sc-page select:focus-visible{outline:3px solid var(--oro);outline-offset:2px}' +
    '.sc-bar{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin:4px 0 12px}' +
    '.sc-tabs{display:inline-flex;border:1.5px solid var(--vino);border-radius:8px;overflow:hidden}' +
    '.sc-tab{padding:6px 16px;font-size:13.5px;font-weight:600;letter-spacing:.3px;background:transparent;color:var(--vino);border:0;cursor:pointer;min-height:46px}' +
    '.sc-tab.on{background:var(--vino);color:#fbf3e9}.sc-tab small{display:block;font-size:12px;font-weight:600}' +
    '.sc-acts{display:flex;gap:8px;flex-wrap:wrap}' +
    '.sc-btn{padding:9px 14px;min-height:44px;border-radius:8px;border:1.5px solid var(--vino);background:transparent;color:var(--vino);font-size:13.5px;font-weight:600;cursor:pointer}' +
    '.sc-btn.on,.sc-go{background:var(--vino);color:#fbf3e9}@media(hover:hover){.sc-btn:hover{background:var(--vino);color:#fbf3e9}}' +
    '.sc-daybar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}' +
    '.sc-daylab{font-size:11.5px;letter-spacing:1.4px;text-transform:uppercase;color:#4a3526;font-weight:700}' +
    '.sc-day{min-height:44px;padding:6px 10px;font-size:16px;color:#2a1a12;background:#fff;border:1.5px solid #b9a58e;border-radius:8px;font-family:var(--font-sans);max-width:100%}' +
    '.sc-pastnote{padding:9px 12px;border-radius:8px;margin-bottom:10px;font-size:14px;color:#2a1a12;background:#e8eef5;border:1px solid #8aa0b8}' +
    // the sections
    '.sc-ring,.sc-sect{display:flex;align-items:center;gap:12px;width:100%;box-sizing:border-box;text-align:left;cursor:pointer;background:#f7f1e7;border:1.5px solid var(--sabbia-dark);border-radius:12px;color:#2a1a12;padding:10px 12px;margin-bottom:8px}' +
    '.sc-ring b,.sc-sect b{display:block;font-size:16.5px;font-weight:600;color:#2a1a12;overflow-wrap:anywhere}.sc-ringt>span{display:block;font-size:13.5px;line-height:1.4;margin-top:2px;color:#4a3526}' +
    '.sc-dial{position:relative;flex:0 0 60px;width:60px;height:60px}.sc-dial svg{width:60px;height:60px;stroke-width:5}.sc-dial circle{stroke:#d5c5b0}.sc-dial .sc-arc{stroke:#8a6400}.sc-done .sc-arc{stroke:#1f5c35}' +
    '.sc-ring .sc-dial b{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:16px;color:var(--vino)}.sc-ringt,.sc-cardt{flex:1;min-width:0}' +
    '.sc-ring.sc-done{background:#dcebdc;border-color:#7fa98a}' +
    '.sc-sect{min-height:64px}.sc-sect small{font-size:13px;color:#4a3526}.sc-ico{flex:0 0 42px;height:42px;border-radius:10px;background:var(--sabbia-light);color:var(--vino);display:flex;align-items:center;justify-content:center}.sc-ico svg{width:26px;height:26px}' +
    '.sc-chev{flex:0 0 auto;font-size:24px;line-height:1;color:var(--vino)}' +
    '.sc-pill{display:inline-flex;align-items:center;gap:5px;flex:0 0 auto;padding:5px 9px;border-radius:99px;font-size:12.5px;font-weight:600;white-space:nowrap}.sc-pill svg{width:16px;height:16px;stroke-width:2.2}' +
    '.sc-p-ok{background:#dcebdc;color:#174a29}.sc-p-again{background:#ffe0b8;color:#5e2f00}.sc-p-wait{background:var(--sabbia-light);color:#4a3526}' +
    '.sc-sum{display:flex;gap:4px 10px;align-items:baseline;flex-wrap:wrap;padding:8px 12px;border-radius:8px;margin-bottom:8px;font-size:14px;line-height:1.4;color:#2a1a12}' +
    '.sc-sum b{font-size:11.5px;letter-spacing:1.3px;text-transform:uppercase;white-space:nowrap}' +
    '.sc-sum86{background:#f6dcd9;border:1px solid #c98c86}.sc-sum86 b{color:#7a1218}' +
    '.sc-sumord{background:#f3ead0;border:1px solid #c9b274}.sc-sumord b{color:#5c4300}' +
    '.sc-sum.sc-quiet{background:#f7f1e7;border-color:var(--sabbia-dark)}.sc-sum.sc-quiet b,.sc-sum.sc-quiet span{color:#4a3526}' +
    // one section
    '.sc-mhead{display:flex;align-items:center;gap:10px;margin-bottom:10px}.sc-mtitle{flex:1;min-width:0}.sc-mtitle h2{font-family:var(--font-serif);font-size:27px;font-weight:500;line-height:1.05;color:var(--vino);overflow-wrap:anywhere}.sc-mtitle small{font-size:13px;color:#4a3526}' +
    '.sc-back{min-height:44px;padding:8px 12px;border:1.5px solid var(--vino);border-radius:8px;background:transparent;color:var(--vino);font-size:14px;font-weight:600;cursor:pointer;white-space:nowrap}' +
    '.sc-segrow{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;min-height:46px}#sc-saved{font-size:13.5px;font-weight:600;color:#174a29;text-align:right}.sc-bad{color:#7a1218}' +
    '.sc-seg{display:inline-flex;border:1.5px solid var(--vino);border-radius:8px;overflow:hidden}.sc-seg button{min-height:44px;padding:8px 18px;border:0;background:transparent;color:var(--vino);font-size:14px;font-weight:600;cursor:pointer}.sc-seg button.on{background:var(--vino);color:#fbf3e9}.sc-editing>.sc-seg{margin-bottom:12px}' +
    '.sc-sec{background:#f7f1e7;border:1px solid var(--sabbia-dark);border-radius:10px;margin-bottom:14px;overflow:hidden}' +
    '.sc-sechead{display:flex;justify-content:space-between;align-items:center;padding:8px 14px;background:var(--vino);color:#fbf3e9;font-family:var(--font-serif);font-size:18px;letter-spacing:.5px}' +
    '.sc-sechead>span{flex:1;min-width:0;overflow-wrap:anywhere}.sc-sechead small{font-family:var(--font-sans);font-size:12px;color:#e9d6c2}' +
    '.sc-hedit{margin-left:14px;min-height:40px;padding:5px 16px;border-radius:7px;border:1.5px solid #e9d6c2;background:transparent;color:#fbf3e9;font-size:13px;font-weight:600;cursor:pointer}' +
    '.sc-ph{flex:0 0 48px;width:48px;height:48px;border-radius:9px;background:var(--sabbia-light);color:#7a5c48;display:flex;align-items:center;justify-content:center;overflow:hidden}.sc-ph svg{width:26px;height:26px}.sc-ph img{width:100%;height:100%;object-fit:cover;display:block}' +
    '.sc-row{display:grid;grid-template-columns:48px minmax(0,1fr) auto;gap:6px 10px;align-items:center;padding:8px 10px;border-bottom:1px solid var(--sabbia-dark)}.sc-row:last-child{border-bottom:0}' +
    '.sc-row.sc-out{background:#f6dcd9}.sc-nums{grid-column:1/-1;display:flex;gap:8px;align-items:flex-start}' +
    '.sc-name{min-width:0;font-size:16px;line-height:1.2;color:#2a1a12;font-weight:600}.sc-name>span:first-child{overflow-wrap:anywhere}' +
    '.sc-row.sc-out .sc-name>span:first-child::after{content:"86";margin-left:8px;font-size:11.5px;font-weight:700;letter-spacing:1px;color:#fff;background:#7a1218;border-radius:4px;padding:2px 6px}' +
    '.sc-also{display:flex;align-items:center;gap:4px;margin-top:2px;font-size:12.5px;font-weight:500;color:#4a3526}.sc-also svg{flex:0 0 15px;width:15px;height:15px;stroke-width:2.2}' +
    '.sc-nbox{flex:1 1 0;min-width:0;max-width:260px}.sc-step{display:flex;border:1.5px solid #b9a58e;border-radius:9px;background:#fff;overflow:hidden}.sc-step:focus-within{border-color:var(--vino);box-shadow:0 0 0 2px rgba(65,2,7,.18)}' +
    '.sc-step button{flex:0 0 44px;min-height:46px;border:0;background:var(--sabbia-light);color:var(--vino);font-size:24px;font-weight:500;line-height:1;cursor:pointer}.sc-step button:disabled{color:#b3a28f;cursor:default}.sc-step button:not(:disabled):active{background:var(--vino);color:#fbf3e9}' +
    '.sc-step label{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;cursor:text}.sc-in{width:100%;box-sizing:border-box;height:28px;padding:2px 2px 0;font-size:18px;font-weight:600;text-align:center;color:#2a1a12;background:transparent;border:0;border-radius:0;font-family:var(--font-sans);font-variant-numeric:tabular-nums}.sc-in:focus{outline:none}' +
    '.sc-lab{font-size:11px;line-height:14px;text-align:center;color:#4a3526;padding-bottom:2px}.sc-mid{display:block;margin-top:2px;font-size:12.5px;color:#4a3526;text-align:center}' +
    '.sc-ticks{display:flex;gap:6px}.sc-tick{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;width:52px;min-height:48px;padding:3px 2px;border-radius:9px;border:1.5px solid #b9a58e;background:#fff;color:#4a3526;font-size:12px;font-weight:600;cursor:pointer}.sc-tick svg{width:20px;height:20px}' +
    '.sc-tick.on{background:#5c4300;border-color:#5c4300;color:#fff}.sc-tick.sc-dont.on{background:#4a3526;border-color:#4a3526}' +
    '.sc-past .sc-step{border-style:dashed}.sc-past .sc-step button{display:none}.sc-past .sc-tick{cursor:default}.sc-past .sc-tick:not(.on){opacity:.55}' +
    '.sc-next{display:block;width:100%;min-height:50px;margin-bottom:14px;border:0;border-radius:10px;background:var(--vino);color:#fbf3e9;font-size:15.5px;font-weight:600;cursor:pointer;overflow-wrap:anywhere}' +
    // signatures
    '.sc-srow{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;border-bottom:1px solid var(--sabbia-dark);min-height:52px}' +
    '.sc-sname{flex:1 1 170px;font-size:16px;font-weight:600;color:#2a1a12}.sc-sname small{font-size:12.5px;font-weight:500;color:#4a3526;margin-left:4px}' +
    '.sc-sstate{flex:2 1 200px;font-size:14px;font-weight:600;color:#4a3526;overflow-wrap:anywhere}' +
    '.sc-s-ok .sc-sstate{color:#174a29}.sc-s-ok .sc-sstate::before{content:"\\2713  "}.sc-s-again .sc-sstate{color:#5e2f00}.sc-s-again{background:#fff0dc}' +
    '.sc-signnote,.sc-signmore{padding:12px;font-size:14px;color:#2a1a12}' +
    '.sc-codebox{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 12px;background:#fff;border-bottom:1px solid var(--sabbia-dark)}' +
    '.sc-codebox label{font-size:14px;font-weight:600;color:#2a1a12}' +
    '.sc-code{width:130px;min-height:44px;padding:6px 10px;font-size:17px;font-weight:600;text-align:center;color:#2a1a12;background:#fff;border:1.5px solid #b9a58e;border-radius:7px;font-family:var(--font-sans);-webkit-text-security:disc}' +
    '.sc-code:focus,.sc-q:focus{outline:none;border-color:var(--vino);box-shadow:0 0 0 2px rgba(65,2,7,.18)}.sc-codemsg{flex-basis:100%;font-size:14px;font-weight:600;color:#7a1218}' +
    // editing the list
    '.sc-edit{background:#f7f1e7;border:1.5px solid var(--vino);border-radius:10px;margin-bottom:14px;overflow:hidden}' +
    '.sc-edithead{padding:10px 14px 4px;font-family:var(--font-serif);font-size:22px;color:var(--vino)}' +
    '.sc-secrow{display:flex;align-items:center;gap:8px;padding:7px 12px;min-height:56px;box-sizing:border-box;background:#f7f1e7;border-bottom:1px solid var(--sabbia-dark);cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;transition:transform .16s}' +
    '.sc-grip{color:#5e4636;font-size:20px;line-height:1}.sc-ehead{padding:9px 14px;background:var(--vino);color:#fbf3e9;font-family:var(--font-serif);font-size:18px;letter-spacing:.5px}' +
    '.sc-erow{display:flex;align-items:center;gap:4px;min-height:52px;box-sizing:border-box;padding-right:8px;background:#f7f1e7;border-bottom:1px solid var(--sabbia-dark);cursor:grab;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;transition:transform .16s}' +
    '.sc-erow .sc-grip{align-self:stretch;flex:0 0 56px;display:flex;align-items:center;justify-content:center;font-size:24px;touch-action:none}' +
    '.sc-secrow.sc-held,.sc-erow.sc-held{transition:none;position:relative;z-index:2;cursor:grabbing;background:#fff;box-shadow:0 6px 18px rgba(65,2,7,.28)}' +
    '.sc-elist .sc-ehead,.sc-elist .sc-addrow{transition:transform .16s}.sc-del{flex-shrink:0;width:44px;height:44px;border-radius:50%;border:0;background:transparent;color:#5e4636;font-size:22px;line-height:1;cursor:pointer}' +
    '.sc-delask{font-size:13px;color:#2a1a12}.sc-delask button{margin-left:6px;min-height:40px;padding:5px 12px;border-radius:6px;border:1.5px solid var(--vino);background:transparent;color:var(--vino);font-weight:600;cursor:pointer}' +
    '.sc-secname{flex:1;min-width:0;overflow-wrap:anywhere;font-size:16px;font-weight:600;color:#2a1a12}' +
    '.sc-gone{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:2px 12px 12px;color:#2a1a12}.sc-gone b{font-size:11.5px;letter-spacing:1.4px;text-transform:uppercase}' +
    '.sc-addrow{display:flex;gap:8px;padding:9px 12px}.sc-add,.sc-q{flex:1;min-width:0;min-height:44px;padding:6px 10px;font-size:16px;color:#2a1a12;background:#fff;border:1.5px solid #b9a58e;border-radius:8px;font-family:var(--font-sans)}.sc-add{border-style:dashed}' +
    '.sc-add::placeholder,.sc-q::placeholder{color:#5e4636}.sc-add:focus{outline:none;border-style:solid;border-color:var(--vino)}.sc-editend{margin-bottom:14px}.sc-editend .sc-btn{min-width:120px}' +
    '.sc-mtop{display:flex;gap:8px;padding:12px 12px 8px}.sc-filts{display:flex;gap:6px;flex-wrap:wrap;padding:0 12px 10px}.sc-filt{min-height:40px;padding:6px 12px;border-radius:99px;border:1.5px solid #b9a58e;background:#fff;color:#4a3526;font-size:13px;font-weight:600;cursor:pointer}.sc-filt.on{background:var(--vino);border-color:var(--vino);color:#fbf3e9}' +
    '.sc-mrow{display:flex;align-items:center;gap:10px;padding:7px 12px;border-top:1px solid var(--sabbia-dark)}.sc-phbtn{position:relative;padding:0;border:0;background:transparent;cursor:pointer}.sc-cam{position:absolute;right:-5px;bottom:-4px;width:22px;height:22px;border-radius:50%;background:var(--vino);color:#fbf3e9;display:flex;align-items:center;justify-content:center}.sc-cam svg{width:13px;height:13px;stroke-width:2.2}' +
    '.sc-mopen{flex:1;min-width:0;display:flex;align-items:center;flex-wrap:wrap;gap:3px 10px;min-height:48px;padding:2px 0;border:0;background:transparent;text-align:left;color:#2a1a12;cursor:pointer}.sc-mname{flex:1 1 150px;font-size:16px;font-weight:600;overflow-wrap:anywhere}.sc-munit{font-size:13px;color:#4a3526}' +
    '.sc-chips{display:flex;gap:4px;flex-wrap:wrap}.sc-chips i{font-style:normal;font-size:12.5px;font-weight:600;padding:3px 8px;border-radius:99px;background:var(--sabbia-light);color:var(--vino)}.sc-chips .sc-none{background:#ffe0b8;color:#5e2f00}' +
    '.sc-form{padding:4px 14px 14px}.sc-form .sc-edithead{padding:8px 0}.sc-form .sc-q{width:100%;box-sizing:border-box;display:block}.sc-fphoto{display:flex;align-items:center;gap:14px}.sc-fphoto .sc-ph{flex:0 0 104px;width:104px;height:104px}.sc-fphoto .sc-ph svg{width:48px;height:48px}.sc-fphoto>div{display:flex;gap:8px;flex-wrap:wrap}' +
    '.sc-flab{display:block;margin:14px 0 6px;font-size:13.5px;font-weight:600;color:#2a1a12}.sc-opts{display:flex;gap:8px;flex-wrap:wrap}.sc-opt{min-height:44px;padding:8px 14px;border-radius:8px;border:1.5px solid #b9a58e;background:#fff;color:#2a1a12;font-size:14px;font-weight:600;cursor:pointer}.sc-opt.on{background:var(--vino);border-color:var(--vino);color:#fbf3e9}' +
    '.sc-fnote{display:flex;align-items:center;gap:6px;margin-top:10px;font-size:14px;color:#2a1a12}.sc-fnote svg{width:18px;height:18px}.sc-form .sc-codemsg{margin-top:12px}.sc-fend{display:flex;gap:8px;flex-wrap:wrap;margin-top:18px}.sc-danger{margin-left:auto;border-color:#8c1a14;color:#8c1a14}' +
    // phone and tablet upright: the sections, or one of them. Wide: both side by side
    '@media(max-width:1023px){.sc-main{display:none}.sc-in1 .sc-main{display:block}.sc-in1 .sc-top,.sc-in1 .sc-over{display:none}.sc-one .sc-sechead>span{display:none}.sc-one .sc-sechead small{flex:1;font-size:14px}}' +
    '@media(min-width:1024px){.sc-cols{display:grid;grid-template-columns:344px minmax(0,1fr);gap:18px;align-items:start}.sc-back{display:none}.sc-sect.on,.sc-ring.on,.sc-sect.sc-dflt{border-color:var(--vino);background:#fff}.sc-over .sc-chev{display:none}.sc-over .sc-pill{font-size:12px;padding:4px 7px}}' +
    '@media(min-width:700px){.sc-row{grid-template-columns:48px minmax(0,1fr) 316px auto}.sc-nums{grid-column:auto}.sc-ticks{grid-column:auto}}' +
    '@media(max-width:699px){.sc-row .sc-ticks{grid-column:3;grid-row:1}.sc-row .sc-nums{grid-row:2}.sc-tabs{width:100%}.sc-tab{flex:1}.sc-bar{gap:8px}.sc-daybar{flex:1}.sc-day{flex:1;min-width:0}.sc-tabs{order:3}.sc-top .ops-subtitle{margin-bottom:8px}}' +
    '</style>';
})();
