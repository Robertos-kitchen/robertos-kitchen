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
// ══════════════════════════════════════════════════════════════════════════
(function(){
  var SIGN_START = '2026-12-14';   // no sign-off existed before this day, so earlier days are not "missing" one
  // the headings live in service_count_sections since 14 Dec 2026, so the kitchen can change them
  // (Antonio, Send feedback 12 Dec: "modificare le main sections della lista"). A removed section is
  // only hidden: its lines and numbers stay, and "Put back" brings it all back.
  var sections = [], secFailed = false, editSecs = false, secBusy = false, editCode = '', editIdle = null;
  var SLOTS = { mid: 'Mid-service', night: 'End of night' };
  var items = [], docs = { mid: {}, night: {} }, slot = 'mid', bizDate = null;
  var loadFailed = false, pending = 0, pollTimer = null, askDel = null, timers = {};
  var viewDate = null, pastDays = [], extraItems = [];   // viewDate null = today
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
    bizDate = (typeof TODAY !== 'undefined' && TODAY) ? TODAY : new Date().toISOString().slice(0, 10);
    var res = await Promise.all([
      sb.from('service_count_items').select('*').eq('active', true).order('sort_order').order('created_at'),
      sb.from('service_count_sheet').select('slot,doc').eq('biz_date', shownDate()),
      sb.from('service_count_sheet').select('biz_date,slot').lt('biz_date', bizDate).order('biz_date', { ascending: false }).limit(400),
      sb.from('service_count_sections').select('*').order('sort_order').order('created_at'),
      sb.from('service_count_ack').select('*').eq('biz_date', shownDate()).order('signed_at'),
      sb.from('staff').select('id,name,designation,station_key,sort_order,active'),
      sb.from('roster').select('staff_id,status').eq('work_date', shownDate())
    ]);
    signErr = !!(res[4].error || res[5].error || res[6].error);
    if (!signErr) setCrew(res[4].data || [], res[5].data || [], res[6].data || []);
    loadFailed = !!(res[0].error || res[1].error);
    if (!res[2].error){
      var seen = {};
      pastDays = [];
      (res[2].data || []).forEach(function(r){ if (!seen[r.biz_date]){ seen[r.biz_date] = []; pastDays.push(r.biz_date); } seen[r.biz_date].push(r.slot); });
      pastDays = pastDays.map(function(d){ return { date: d, slots: seen[d] }; });
    }
    secFailed = !!res[3].error;
    if (!secFailed) sections = res[3].data || [];
    if (res[0].error) warn('The count list could not be loaded — reopen Service Count.');
    else items = res[0].data || [];
    if (res[1].error) warn('Today’s count could not be loaded — reopen before typing, so nothing is lost.');
    else {
      var next = { mid: {}, night: {} };
      (res[1].data || []).forEach(function(r){ if (next[r.slot]) next[r.slot] = r.doc || {}; });
      docs = next;
    }
    // an earlier day may hold lines that have since been taken off the list: show them too
    extraItems = [];
    if (past() && !res[0].error){
      var known = {}; items.forEach(function(i){ known[i.id] = 1; });
      var missing = Object.keys(docs.mid).concat(Object.keys(docs.night)).filter(function(id){ if (known[id]) return false; known[id] = 1; return true; });
      if (missing.length){
        var x = await sb.from('service_count_items').select('*').in('id', missing);
        if (!x.error) extraItems = x.data || [];
      }
    }
  }
  function liveSecs(){ return sections.filter(function(x){ return x.active; }); }
  function hiddenSec(name){ return sections.some(function(x){ return !x.active && x.name === name; }); }
  // today: the lines of the sections in use. An earlier day also keeps a removed section's lines, if they were counted
  function lines(){
    var kept = items.filter(function(i){ return !hiddenSec(i.section) || (past() && (docs.mid[i.id] || docs.night[i.id])); });
    return past() ? kept.concat(extraItems) : kept;
  }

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
  function changedSince(a){
    var was = a.doc || {}, now = docs[a.slot] || {}, seen = {}, out = [];
    Object.keys(was).concat(Object.keys(now)).forEach(function(id){
      if (seen[id]) return; seen[id] = 1;
      var x = was[id] || {}, y = now[id] || {};
      if (['kg', 'portions', 'order', 'dont'].some(function(f){ return String(x[f] || '').trim() !== String(y[f] || '').trim(); })){
        var i = lines().filter(function(l){ return l.id === id; })[0]; out.push(i ? i.name : 'a line since taken off the list'); }
    });
    return out;
  }
  function signState(s){
    var ok = [], again = [], miss = [];
    crew.forEach(function(p){ var a = ackOf(s, p.id); if (!a) miss.push(p); else if (changedSince(a).length) again.push(p); else ok.push(p); });
    return { ok: ok, again: again, miss: miss, extra: acks.filter(function(a){ return a.slot === s && !crew.some(function(p){ return p.id === a.staff_id; }); }) };
  }
  function signAsked(){ return shownDate() >= SIGN_START; }
  function at(t){ return new Date(t).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit' }); }
  function names(list){ return list.map(function(p){ return esc(p.name); }).join(' · '); }
  function tabBadge(s){ return (signErr || !signAsked() || !crew.length) ? '' : ' <small>' + signState(s).ok.length + '/' + crew.length + ' signed</small>'; }
  function signLineHtml(){
    if (!signAsked()) return '';
    var st = signState(slot), done = !signErr && crew.length && !st.miss.length && !st.again.length, t;
    if (signErr) t = 'could not be loaded — reopen Service Count';
    else if (!crew.length) t = 'no chef de partie on the rota this day';
    else if (done) t = 'all ' + crew.length + ' chefs de partie have checked this count';
    else t = st.ok.length + ' of ' + crew.length + (st.miss.length ? ' — ' + (past() ? 'did not sign: ' : 'waiting for ') + names(st.miss) : '') + (st.again.length ? ' — changed after signing: ' + names(st.again) : '');
    return '<button type="button" class="sc-sum sc-sumsign' + (done ? ' sc-done' : '') + '" data-act="gosign"><b>Signed</b><span>' + t + '</span></button>';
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
    var b = document.getElementById('sc-sign'), x = signPanelHtml(); if (b && b._x !== x){ b._x = x; b.innerHTML = x; }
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
      for (var n = 0; n < 40 && (pending || Object.keys(timers).length); n++) await new Promise(function(r){ setTimeout(r, 150); });
      if (pending || Object.keys(timers).length) why = 'net';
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
  function secNames(all){
    var out = liveSecs().map(function(x){ return x.name; });
    sections.forEach(function(x){ if (!x.active && all.some(function(i){ return i.section === x.name; })) out.push(x.name); });
    all.forEach(function(i){ if (out.indexOf(i.section) < 0) out.push(i.section); });
    return out;
  }

  // ── one cell, saved on its own ─────────────────────────────────────────────
  async function save(id, field, value){
    if (past()){ warn('An earlier day is kept as it was — go back to Today to count.'); return; }
    if (loadFailed){ warn('Not saved — today’s count did not load. Reopen Service Count first.'); return; }
    var s = slot;
    if (!docs[s][id]) docs[s][id] = {};
    docs[s][id][field] = value;
    if (readOnly()){ warn('DEV site is read-only — nothing is saved here. Tap the DEV badge (bottom-left) to test saving.'); return; }
    pending++;
    try {
      var r = await sb.rpc('service_count_set', { p_date: bizDate, p_slot: s, p_item: id, p_field: field, p_value: String(value == null ? '' : value), p_by: who() });
      if (r.error){ console.warn('service_count_set failed', r.error); warn('That line was NOT saved — check the connection and type it again.'); }
      else if (r.data && !typing() && pending === 1){ docs[s] = r.data; }
    } catch (e){ console.warn(e); warn('That line was NOT saved — check the connection and type it again.'); }
    pending--;
  }
  function saveSoon(id, field, value){
    var k = slot + '|' + id + '|' + field;
    if (timers[k]) clearTimeout(timers[k]);
    timers[k] = setTimeout(function(){ delete timers[k]; save(id, field, value); summary(); }, 450);
  }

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
    editCode = v; editSecs = true; askDel = null; closeSign(); keepOpen();
    await loadList(); if (!shown() || !editSecs) return;
    render();
    var at = sec && Array.prototype.filter.call(document.querySelectorAll('#count-view .sc-ehead'), function(x){ return x.dataset.sec === sec; })[0];
    if (at) at.scrollIntoView({ block: 'center' });
  }
  // every change is written, then read back: what is on screen is what the database holds
  async function edit(op, args, fail){
    if (secBusy || !editSecs) return false;
    if (readOnly()){ warn('DEV site is read-only — the list was not changed.'); return false; }
    secBusy = true; keepOpen();
    var ok = false, wrong = false;
    try { var res = await sb.rpc('service_count_edit', { p_code: editCode, p_op: op, p_a: args }); ok = !res.error; wrong = !ok && res.error.code === '28000'; if (!ok) console.warn('list change:', op, res.error); } catch (e){ console.warn(e); }
    if (wrong){ lockEdit(); warn('The kitchen code has changed — open Edit list again.'); }
    else if (!ok) warn(fail + ' — check the connection and try again.');
    var half = {}; Array.prototype.forEach.call(document.querySelectorAll('#count-view .sc-add'), function(x){ if (x.value) half[x.dataset.sec || ''] = x.value; });
    if (editSecs) await loadList(); else await load();
    secBusy = false;
    if (shown()){ render();   // a name half typed in another box survives the redraw
      Array.prototype.forEach.call(document.querySelectorAll('#count-view .sc-add'), function(x){ var t = half[x.dataset.sec || '']; if (t) x.value = t; }); }
    return ok;
  }
  // only the list is read back while editing (the counts are read again on Done), so the next drag can start at once
  async function loadList(){
    var r = await Promise.all([
      sb.from('service_count_items').select('*').eq('active', true).order('sort_order').order('created_at'),
      sb.from('service_count_sections').select('*').order('sort_order').order('created_at')]);
    if (r[0].error || r[1].error){ warn('The list could not be read back — reopen Service Count.'); return; }
    items = r[0].data || []; sections = r[1].data || [];
  }
  async function addItem(section, name, box){
    name = cleanName(name, 60); if (!name || secBusy) return;
    if (items.some(function(i){ return i.section === section && i.name.toLowerCase() === name.toLowerCase(); })){ warn('"' + name + '" is already on the ' + section + ' list.'); return; }
    if (box) box.value = '';
    var ok = await edit('item_add', { section: section, name: name }, 'The line was not added');
    var f = Array.prototype.filter.call(document.querySelectorAll('.sc-add'), function(x){ return x.dataset.sec === section; })[0]; if (f){ if (!ok) f.value = name; f.focus(); }
  }
  function removeItem(id){ askDel = null; return edit('item_off', { id: id }, 'The line was not removed'); }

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
    var n = items.filter(function(i){ return i.section === x.name; }).length;
    var yes = await kAsk({ title: 'Remove ' + x.name + '?', body: (n ? (n === 1 ? 'Its 1 line leaves' : 'Its ' + n + ' lines leave') + ' the count too. ' : '') + 'Earlier days stay as they were, and you can put it back from Edit list.', ok: 'Remove', danger: true });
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
  // every line under its section, names only: grip to drag, × to take off, a box to add
  function linesPanel(){
    return '<div class="sc-edit"><div class="sc-edithead">Lines</div><div class="sc-elist">' + liveSecs().map(function(x){
      return '<div class="sc-ehead" data-sec="' + esc(x.name) + '">' + esc(x.name) + '</div>' +
        items.filter(function(i){ return i.section === x.name; }).map(function(i){
          return '<div class="sc-erow" data-item="' + i.id + '" title="Drag to move"><span class="sc-grip" aria-hidden="true">⠿</span><span class="sc-secname">' + esc(i.name) + '</span>' +
            (askDel === i.id
              ? '<span class="sc-delask">Take off the list? <button type="button" data-delyes="' + i.id + '">Yes</button><button type="button" data-delno="1">No</button></span>'
              : '<button type="button" class="sc-del" data-del="' + i.id + '" title="Take this line off the list" aria-label="Take ' + esc(i.name) + ' off the list">&times;</button>') + '</div>'; }).join('') +
        '<div class="sc-addrow"><input class="sc-add" data-sec="' + esc(x.name) + '" maxlength="60" placeholder="Add a line to ' + esc(x.name) + '…" aria-label="Add a line to ' + esc(x.name) + '" autocomplete="off">' +
        '<button type="button" class="sc-btn sc-addbtn" data-addsec="' + esc(x.name) + '">Add</button></div>'; }).join('') + '</div></div>';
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
    var d = dragStop();
    if (e.type === 'pointercancel' || d.to === d.from){ d.rows.forEach(function(x){ x.style.transform = ''; }); return; }
    var a = d.box[d.from], b = d.box[d.to];
    d.row.style.transform = 'translateY(' + (d.to > d.from ? b.top + b.h - a.h - a.top : b.top - a.top) + 'px)';   // rests in its new place while it is saved
    var moved = d.rows.slice(); moved.splice(d.to, 0, moved.splice(d.from, 1)[0]);
    if (!d.line){ edit('sec_order', { ids: moved.map(function(x){ return x.dataset.secid; }) }, 'The section was not moved'); return; }
    var out = [], mine = null;
    moved.forEach(function(x){
      if (x.dataset.sec && x.classList.contains('sc-ehead')) out.push({ name: x.dataset.sec, ids: [] });
      else if (x.dataset.item){ out[out.length - 1].ids.push(x.dataset.item); if (x === d.row) mine = out[out.length - 1].name; } });
    var left = items.filter(function(i){ return i.id === d.row.dataset.item; })[0];
    edit('item_order', { sections: out.filter(function(s){ return s.name === mine || (left && s.name === left.section); }) }, 'The line was not moved');
  }

  // ── what the count says ────────────────────────────────────────────────────
  function isZero(v){ v = String(v == null ? '' : v).trim().replace(',', '.'); return v !== '' && !isNaN(parseFloat(v)) && parseFloat(v) === 0; }
  function summaryHtml(){
    var d = docs[slot] || {}, out = [], ord = [];
    lines().forEach(function(i){ var c = d[i.id] || {}; if (isZero(c.portions)) out.push(i.name); if (c.order === '1') ord.push(i.name); });
    // all lines are always there: a line that appeared only once something was 86 pushed the
    // whole list down under the finger of whoever was still counting (seen while testing)
    return '<div class="sc-sum sc-sum86' + (out.length ? '' : ' sc-quiet') + '"><b>86 — none left</b><span>' + (out.length ? out.map(esc).join(' · ') : 'nothing') + '</span></div>' +
           '<div class="sc-sum sc-sumord' + (ord.length ? '' : ' sc-quiet') + '"><b>To order</b><span>' + (ord.length ? ord.map(esc).join(' · ') : 'nothing ticked') + '</span></div>' + signLineHtml();
  }
  function summary(){ var el = document.getElementById('sc-summary'); var x = summaryHtml(); if (el && el._x !== x){ el._x = x; el.innerHTML = x; }   // unchanged = left alone, so a tap on it is never lost
    // a number typed now can open the sign-off or mark a signature as changed: show it at once
    Array.prototype.forEach.call(document.querySelectorAll('#count-view .sc-tab'), function(t){ var sm = t.querySelector('small'), b = /<small>(.*)<\/small>/.exec(tabBadge(t.dataset.slot)); if (sm && b && sm.textContent !== b[1]) sm.textContent = b[1]; });
    if (!signFor) drawSign(); }

  function rowHtml(i){
    var c = cell(slot, i.id), m = slot === 'night' ? cell('mid', i.id) : null;
    var hint = function(v, unit){ v = (v == null ? '' : String(v)).trim(); return (m && v !== '') ? '<span class="sc-mid">mid ' + esc(v) + (unit || '') + '</span>' : ''; };
    var ro = past() ? ' readonly tabindex="-1"' : '', dis = past() ? ' disabled' : '';
    return '<div class="sc-row' + (isZero(c.portions) ? ' sc-out' : '') + '" data-id="' + i.id + '">' +
      '<div class="sc-name"><span>' + esc(i.name) + '</span></div>' +
      '<label class="sc-num"><span class="sc-lab">KG</span><input class="sc-in" inputmode="decimal" autocomplete="off" data-id="' + i.id + '" data-f="kg" value="' + esc(c.kg) + '"' + ro + '>' + hint(m && m.kg, ' kg') + '</label>' +
      '<label class="sc-num"><span class="sc-lab">Portions</span><input class="sc-in" inputmode="decimal" autocomplete="off" data-id="' + i.id + '" data-f="portions" value="' + esc(c.portions) + '"' + ro + '>' + hint(m && m.portions) + '</label>' +
      '<button type="button" class="sc-tick' + (c.order === '1' ? ' on' : '') + '" data-id="' + i.id + '" data-t="order" aria-pressed="' + (c.order === '1') + '"' + dis + '>Order</button>' +
      '<button type="button" class="sc-tick sc-dont' + (c.dont === '1' ? ' on' : '') + '" data-id="' + i.id + '" data-t="dont" aria-pressed="' + (c.dont === '1') + '"' + dis + '>Don’t order</button>' +
    '</div>';
  }

  function render(){
    if (drag) dragStop();
    var h = host();
    var dateLabel = dayLabel(shownDate());
    var all = lines(), secs = secNames(all);
    var dayOpts = '<option value="">Today</option>' + pastDays.map(function(p){
      var what = p.slots.length > 1 ? 'mid + night' : (p.slots[0] === 'night' ? 'night' : 'mid');
      return '<option value="' + esc(p.date) + '"' + (p.date === viewDate ? ' selected' : '') + '>' + esc(dayLabel(p.date)) + ' · ' + what + '</option>'; }).join('');
    h.innerHTML = STYLE +
      '<div class="ops-title">Service Count</div>' +
      '<div class="ops-subtitle">' + esc(dateLabel) + '</div>' +
      '<div class="sc-daybar"><label class="sc-daylab" for="sc-day">Day</label><select id="sc-day" class="sc-day">' + dayOpts + '</select>' +
        (past() ? '<button type="button" class="sc-btn" data-act="today">Back to today</button>' : '') + '</div>' +
      (past() ? '<div class="sc-pastnote">Saved count of ' + esc(dayLabel(viewDate, true)) + ' — kept as it was, read only.</div>' : '') +
      '<div class="sc-bar">' +
        '<div class="sc-tabs" role="tablist">' + Object.keys(SLOTS).map(function(k){
          return '<button type="button" role="tab" aria-selected="' + (k === slot) + '" class="sc-tab' + (k === slot ? ' on' : '') + '" data-slot="' + k + '">' + SLOTS[k] + tabBadge(k) + '</button>'; }).join('') + '</div>' +
        '<div class="sc-acts">' +
        '<button type="button" class="sc-btn" data-act="print">Print</button>' +
        (canEdit() ? '<button type="button" class="sc-btn' + (editSecs ? ' on' : '') + '" data-act="secs" aria-expanded="' + editSecs + '">' + (editSecs ? 'Done' : 'Edit list') + '</button>' : '') + '</div>' +
      '</div>' +
      (editSecs ? sectionsPanel() + linesPanel() + '<div class="sc-editend"><button type="button" class="sc-btn on" data-act="secs">Done</button></div>' :
      '<div id="sc-summary">' + summaryHtml() + '</div>' +
      secs.map(function(sec){
        var list = all.filter(function(i){ return i.section === sec; });
        return '<div class="sc-sec' + (past() ? ' sc-past' : '') + '"><div class="sc-sechead"><span>' + esc(sec) + '</span><small>' + list.length + (list.length === 1 ? ' line' : ' lines') + '</small>' +
            (canEdit() ? '<button type="button" class="sc-hedit" data-editsec="' + esc(sec) + '" aria-label="Edit the ' + esc(sec) + ' list">Edit</button>' : '') + '</div>' +
          list.map(rowHtml).join('') + '</div>';
      }).join('') + '<div id="sc-sign">' + signPanelHtml() + '</div>');
    if (!editSecs){ document.getElementById('sc-summary')._x = summaryHtml(); document.getElementById('sc-sign')._x = signPanelHtml(); }
  }

  // ── printing: the same sheet as the paper one ──────────────────────────────
  function print(){
    var d = docs[slot] || {};
    var dateLabel = dayLabel(shownDate(), true), all = lines();
    var secs = secNames(all);
    var body = secs.map(function(sec){
      var list = all.filter(function(i){ return i.section === sec; });
      var rows = list.map(function(i){ var c = d[i.id] || {};
        return '<tr><td>' + esc(i.name) + '</td><td class="n">' + esc(c.kg) + '</td><td class="n">' + esc(c.portions) + '</td><td class="n">' + (c.order === '1' ? '&#10003;' : '') + '</td><td class="n">' + (c.dont === '1' ? '&#10003;' : '') + '</td></tr>'; }).join('');
      for (var b = 0; b < (list.length ? 2 : 5); b++) rows += '<tr><td>&nbsp;</td><td></td><td></td><td></td><td></td></tr>';
      return '<tr class="s"><td colspan="5">' + esc(sec) + '</td></tr>' + rows;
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
      var t = e.target; if (!t.classList || !t.classList.contains('sc-in')) return;
      var row = t.closest('.sc-row'); if (row && t.dataset.f === 'portions') row.classList.toggle('sc-out', isZero(t.value));
      saveSoon(t.dataset.id, t.dataset.f, t.value.trim());
    });
    h.addEventListener('pointerdown', dragDown);
    ['pointerdown', 'input'].forEach(function(ev){ h.addEventListener(ev, keepOpen); });
    h.addEventListener('keydown', function(e){
      var t = e.target; if (e.key !== 'Enter' || !t.classList) return;
      if (t.classList.contains('sc-code')){ e.preventDefault(); sign(); return; }
      if (t.classList.contains('sc-secadd')){ e.preventDefault(); addSection(t); return; }
      if (t.classList.contains('sc-add')){ e.preventDefault(); addItem(t.dataset.sec, t.value, t); return; }
      if (!t.classList.contains('sc-in')) return;
      e.preventDefault();
      var all = Array.prototype.slice.call(h.querySelectorAll('.sc-in[data-f="' + t.dataset.f + '"]'));
      var n = all[all.indexOf(t) + 1]; if (n){ n.focus(); n.select(); } else t.blur();
    });
    h.addEventListener('change', function(e){
      var t = e.target; if (!t.classList || !t.classList.contains('sc-day')) return;
      viewDate = t.value || null; lockEdit(); closeSign(); refresh(true);
    });
    h.addEventListener('focusout', function(){ setTimeout(function(){ if (!typing() && shown() && !pending) { summary(); } }, 60); });
    h.addEventListener('click', function(e){
      var b = e.target.closest ? e.target.closest('button') : null; if (!b) return;
      if (b.dataset.slot){ slot = b.dataset.slot; askDel = null; closeSign(); try { sessionStorage.setItem('sc-slot-' + bizDate, slot); } catch (x){} refresh(true); return; }
      if (b.dataset.act === 'print'){ print(); return; }
      if (b.dataset.act === 'secs'){ if (editSecs){ lockEdit(); render(); window.scrollTo(0, 0); refresh(false); } else unlock(); return; }
      if (b.dataset.editsec){ unlock(b.dataset.editsec); return; }
      if (b.dataset.act === 'secadd'){ addSection(b.parentNode.querySelector('.sc-secadd')); return; }
      if (b.dataset.secren){ renameSection(b.dataset.secren); return; }
      if (b.dataset.secdel){ removeSection(b.dataset.secdel); return; }
      if (b.dataset.secback){ putBack(b.dataset.secback); return; }
      if (b.dataset.act === 'today'){ viewDate = null; askDel = null; closeSign(); refresh(true); return; }
      if (b.dataset.act === 'gosign'){ var sp = document.getElementById('sc-sign'); if (sp) sp.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
      if (b.dataset.act === 'sign'){ sign(); return; }
      if (b.dataset.act === 'signno'){ closeSign(); drawSign(); return; }
      if (b.dataset.sign){ signFor = b.dataset.sign; signMsg = ''; signCode = ''; drawSign(true); return; }
      if (past() && (b.dataset.t || b.dataset.addsec || b.dataset.del || b.dataset.delyes)) return;
      if (b.dataset.act === 'fish'){ if (typeof openFishDisplay === 'function') openFishDisplay(); return; }
      if (b.dataset.t){
        var id = b.dataset.id, f = b.dataset.t, other = f === 'order' ? 'dont' : 'order', c = cell(slot, id);
        var on = c[f] === '1' ? '' : '1';
        save(id, f, on).then(summary);
        if (on === '1' && c[other] === '1') save(id, other, '');     // one or the other, like the two columns on the paper
        var row = b.closest('.sc-row');
        if (row){ row.querySelectorAll('.sc-tick').forEach(function(x){ var isOn = (cell(slot, id)[x.dataset.t] === '1'); x.classList.toggle('on', isOn); x.setAttribute('aria-pressed', String(isOn)); }); }
        summary(); return;
      }
      if (b.dataset.addsec){ var inp = b.parentNode.querySelector('.sc-add'); if (inp) addItem(b.dataset.addsec, inp.value, inp); return; }
      if (b.dataset.del){ askDel = b.dataset.del; render(); return; }
      if (b.dataset.delno){ askDel = null; render(); return; }
      if (b.dataset.delyes){ removeItem(b.dataset.delyes); return; }
    });
  }

  // another tablet's lines arrive here; never while someone is typing or a save is on its way
  async function refresh(force){
    if (!shown()) return;
    if (!force && (past() || typing() || pending || Object.keys(timers).length || askDel || editSecs || signFor)) return;
    await load(); if (shown() && (force || !typing())) render();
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
    viewDate = null; lockEdit(); closeSign();
    await load();
    var saved = null; try { saved = sessionStorage.getItem('sc-slot-' + bizDate); } catch (x){}
    // the first count is at mid-service; from 6 in the evening (Dubai) it opens on the night count
    var hr = new Date(Date.now() + 4 * 3600000).getUTCHours();
    slot = SLOTS[saved] ? saved : ((hr >= 18 || hr < 6) ? 'night' : 'mid');
    render();
    stopPoll(); pollTimer = setInterval(function(){ refresh(false); }, 20000);
  };

  var STYLE = '<style id="sc-style">' +
    '.sc-bar{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin:4px 0 12px}' +
    '.sc-tabs{display:inline-flex;border:1.5px solid var(--vino);border-radius:8px;overflow:hidden}' +
    '.sc-tab{padding:10px 16px;font-size:13px;font-weight:600;letter-spacing:.4px;background:transparent;color:var(--vino);border:0;cursor:pointer;font-family:var(--font-sans);min-height:42px}' +
    '.sc-tab.on{background:var(--vino);color:#fbf3e9}' +
    '.sc-acts{display:flex;gap:8px;flex-wrap:wrap}' +
    '.sc-btn{padding:9px 14px;min-height:40px;border-radius:7px;border:1.5px solid var(--vino);background:transparent;color:var(--vino);font-size:12.5px;font-weight:600;cursor:pointer;font-family:var(--font-sans)}' +
    '.sc-btn:hover{background:var(--vino);color:#fbf3e9}' +
    '.sc-btn.on{background:var(--vino);color:#fbf3e9}' +
    '.sc-edit{background:#f7f1e7;border:1.5px solid var(--vino);border-radius:10px;margin-bottom:14px}' +
    '.sc-edithead{padding:10px 14px 4px;font-family:var(--font-serif);font-size:20px;color:var(--vino)}' +
    '.sc-secrow{display:flex;align-items:center;gap:8px;padding:7px 12px;min-height:56px;box-sizing:border-box;background:#f7f1e7;border-bottom:1px solid var(--sabbia-dark);cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;transition:transform .16s}' +
    '.sc-secrow.sc-held{transition:none;position:relative;z-index:2;cursor:grabbing;background:#fff;box-shadow:0 6px 18px rgba(65,2,7,.28)}' +
    '.sc-grip{color:#5e4636;font-size:20px;line-height:1}' +
    '.sc-edit{overflow:hidden}.sc-ehead{padding:9px 14px;background:var(--vino);color:#fbf3e9;font-family:var(--font-serif);font-size:18px;letter-spacing:.5px}' +
    '.sc-erow{display:flex;align-items:center;gap:4px;min-height:50px;box-sizing:border-box;padding-right:8px;background:#f7f1e7;border-bottom:1px solid var(--sabbia-dark);cursor:grab;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;transition:transform .16s}' +
    '.sc-erow .sc-grip{align-self:stretch;flex:0 0 56px;display:flex;align-items:center;justify-content:center;font-size:24px;touch-action:none}' +
    '.sc-erow.sc-held{transition:none;position:relative;z-index:2;cursor:grabbing;background:#fff;box-shadow:0 6px 18px rgba(65,2,7,.28)}' +
    '.sc-elist .sc-ehead,.sc-elist .sc-addrow{transition:transform .16s}.sc-elist .sc-del{width:44px;height:44px;font-size:22px}' +
    '.sc-editend{display:flex;justify-content:flex-start;margin-bottom:14px}.sc-editend .sc-btn{min-width:120px}' +
    '.sc-hedit{margin-left:14px;min-height:36px;padding:5px 14px;border-radius:7px;border:1.5px solid #e9d6c2;background:transparent;color:#fbf3e9;font:600 12.5px var(--font-sans);cursor:pointer}.sc-hedit:hover{background:#fbf3e9;color:var(--vino)}' +
    '.sc-secname{flex:1;min-width:0;overflow-wrap:anywhere;font-size:16px;font-weight:600;color:#2a1a12}' +
    '.sc-gone{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:2px 12px 12px;color:#2a1a12}.sc-gone b{font-size:11px;letter-spacing:1.6px;text-transform:uppercase}' +
    '.sc-sum{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap;padding:9px 12px;border-radius:8px;margin-bottom:8px;font-size:14px;line-height:1.45;color:#2a1a12}' +
    '.sc-sum b{font-size:11px;letter-spacing:1.6px;text-transform:uppercase;white-space:nowrap}' +
    '.sc-daybar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:2px 0 10px}' +
    '.sc-daylab{font-size:11px;letter-spacing:1.4px;text-transform:uppercase;color:#4a3526;font-weight:700}' +
    '.sc-day{min-height:40px;padding:6px 10px;font-size:14.5px;color:#2a1a12;background:#fff;border:1.5px solid #b9a58e;border-radius:7px;font-family:var(--font-sans);max-width:100%}' +
    '.sc-pastnote{padding:9px 12px;border-radius:8px;margin-bottom:10px;font-size:14px;color:#2a1a12;background:#e8eef5;border:1px solid #8aa0b8}' +
    '.sc-past .sc-in{background:#f3efe8;border-style:dashed}.sc-past .sc-tick{cursor:default}.sc-past .sc-tick:not(.on){opacity:.55}' +
    '.sc-fishnote{font-size:12.5px;color:#4a3526;margin:2px 2px 10px}' +
    '.sc-sum86{background:#f6dcd9;border:1px solid #c98c86}.sc-sum86 b{color:#7a1218}' +
    '.sc-sumord{background:#f3ead0;border:1px solid #c9b274}.sc-sumord b{color:#5c4300}' +
    '.sc-sumsign{width:100%;box-sizing:border-box;text-align:left;cursor:pointer;font-family:var(--font-sans);background:#f3ead0;border:1px solid #c9b274}.sc-sumsign b{color:#5c4300}' +
    '.sc-sumsign.sc-done{background:#dcebdc;border-color:#7fa98a}.sc-sumsign.sc-done b{color:#174a29}' +
    '.sc-tab small{display:block;font-size:11.5px;font-weight:600;letter-spacing:.2px}' +
    '.sc-srow{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;border-bottom:1px solid var(--sabbia-dark);min-height:44px}' +
    '.sc-sname{flex:1 1 170px;font-size:16px;font-weight:500;color:#2a1a12}.sc-sname small{font-size:12px;color:#4a3526;margin-left:4px}' +
    '.sc-sstate{flex:2 1 200px;font-size:14px;font-weight:600;color:#4a3526;overflow-wrap:anywhere}' +
    '.sc-s-ok .sc-sstate{color:#174a29}.sc-s-ok .sc-sstate::before{content:"\\2713  "}.sc-s-again .sc-sstate{color:#7a1218}' +
    '.sc-signnote,.sc-signmore{padding:10px 12px;font-size:14px;color:#2a1a12}' +
    '.sc-codebox{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 12px;background:#fff;border-bottom:1px solid var(--sabbia-dark)}' +
    '.sc-codebox label{font-size:14px;font-weight:600;color:#2a1a12}' +
    '.sc-code{width:130px;min-height:42px;padding:6px 10px;font-size:17px;font-weight:600;text-align:center;color:#2a1a12;background:#fff;border:1.5px solid #b9a58e;border-radius:7px;font-family:var(--font-sans);-webkit-text-security:disc}' +
    '.sc-code:focus{outline:none;border-color:var(--vino);box-shadow:0 0 0 2px rgba(65,2,7,.18)}' +
    '.sc-go{background:var(--vino);color:#fbf3e9}.sc-codemsg{flex-basis:100%;font-size:14px;font-weight:600;color:#7a1218}' +
    '.sc-sum.sc-quiet{background:#f7f1e7;border-color:var(--sabbia-dark)}.sc-sum.sc-quiet b,.sc-sum.sc-quiet span{color:#4a3526}' +
    '.sc-sec{background:#f7f1e7;border:1px solid var(--sabbia-dark);border-radius:10px;margin-bottom:14px;overflow:hidden}' +
    '.sc-sechead{display:flex;justify-content:space-between;align-items:center;padding:8px 14px;background:var(--vino);color:#fbf3e9;font-family:var(--font-serif);font-size:18px;letter-spacing:.5px}' +
    '.sc-sechead>span{flex:1;min-width:0;overflow-wrap:anywhere}.sc-sechead small{font-family:var(--font-sans);font-size:11px;letter-spacing:1px;color:#e9d6c2}' +
    '.sc-row{display:grid;grid-template-columns:minmax(0,1fr) 92px 92px 84px 118px;gap:8px;align-items:center;padding:7px 12px;border-bottom:1px solid var(--sabbia-dark)}' +
    '.sc-row.sc-out{background:#f6dcd9}' +
    '.sc-name{display:flex;align-items:center;gap:8px;min-width:0;font-size:16px;color:#2a1a12;font-weight:500}' +
    '.sc-name>span:first-child{overflow-wrap:anywhere}' +
    '.sc-row.sc-out .sc-name>span:first-child::after{content:"86";margin-left:8px;font-size:11px;font-weight:700;letter-spacing:1px;color:#fff;background:#7a1218;border-radius:4px;padding:2px 6px}' +
    '.sc-del{flex-shrink:0;width:28px;height:28px;border-radius:50%;border:0;background:transparent;color:#7a5c48;font-size:18px;line-height:1;cursor:pointer}' +
    '.sc-del:hover{background:var(--vino);color:#fbf3e9}' +
    '.sc-delask{font-size:12.5px;color:#2a1a12;white-space:nowrap}.sc-delask button{margin-left:6px;padding:5px 10px;border-radius:6px;border:1.5px solid var(--vino);background:transparent;color:var(--vino);font-weight:600;cursor:pointer}' +
    '.sc-num{display:flex;flex-direction:column;gap:2px;min-width:0}' +
    '.sc-lab{display:none;font-size:10px;letter-spacing:1.2px;text-transform:uppercase;color:#5e4636}' +
    '.sc-in{width:100%;box-sizing:border-box;min-height:42px;padding:6px 8px;font-size:17px;font-weight:600;text-align:center;color:#2a1a12;background:#fff;border:1.5px solid #b9a58e;border-radius:7px;font-family:var(--font-sans)}' +
    '.sc-in:focus{outline:none;border-color:var(--vino);box-shadow:0 0 0 2px rgba(65,2,7,.18)}' +
    '.sc-mid{font-size:11px;color:#5e4636;text-align:center}' +
    '.sc-tick{min-height:42px;padding:6px 8px;border-radius:7px;border:1.5px solid #b9a58e;background:#fff;color:#4a3526;font-size:12.5px;font-weight:600;cursor:pointer;font-family:var(--font-sans)}' +
    '.sc-tick.on{background:#1f5c35;border-color:#1f5c35;color:#fff}.sc-tick.sc-dont.on{background:#7a1218;border-color:#7a1218;color:#fff}' +
    '.sc-tick.on::before{content:"\\2713  "}' +
    '.sc-addrow{display:flex;gap:8px;padding:9px 12px}' +
    '.sc-add{flex:1;min-width:0;min-height:40px;padding:6px 10px;font-size:14.5px;color:#2a1a12;background:#fff;border:1.5px dashed #b9a58e;border-radius:7px;font-family:var(--font-sans)}' +
    '.sc-add::placeholder{color:#6b5443}' +
    '.sc-add:focus{outline:none;border-style:solid;border-color:var(--vino)}' +
    '@media(min-width:701px){.sc-sechead + .sc-row .sc-lab{display:block;text-align:center}}' +
    '@media(max-width:700px){' +
      '.sc-row{grid-template-columns:1fr 1fr;row-gap:6px}.sc-name{grid-column:1/-1}.sc-lab{display:block}' +
      '.sc-tabs{width:100%}.sc-tab{flex:1}' +
    '}' +
    '</style>';
})();
