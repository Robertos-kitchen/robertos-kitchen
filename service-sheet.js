// ══════════════════════════════════════════════════════════════════════════
// SERVICE SHEET — plan, track and print one service for a banquet or a large
// booking (11 Dec 2026, from the mock-up Francesco approved the same day).
//
// One sheet = tables (guests, menu, VIP), menus (courses → dishes with a
// portion rule: 1 per N guests or fixed per table, and what one pan holds),
// columns, allergies & notes. Built from the FOH events feed and SevenRooms
// tables, or by hand. The sheet keeps its OWN copy: nothing goes back to the
// events desk. When the events desk changes a booking later, the sheet says so
// and the chef picks what to bring in.
//
// Storage: Kitchen DB, RPC-only (service-sheet-001.sql).
//   svc_sheets.plan  — the plan, saved whole with a version check, so a save
//                      from another device is refused, never overwritten.
//   svc_marks        — one row per tick / typed cell during service, so many
//                      hands can tick at once without racing a whole-doc save.
// Every write checks the kitchen prep code (2468) or a master code in the DB.
//
// Reuses app.js globals: sb, hideAllPages, kToast, kAskText, kAsk, kMasterName,
// FOH_EVENTS_URL, KITCHEN_PROXY_SECRET, SUPABASE_URL, SUPABASE_KEY, activeStation.
// ══════════════════════════════════════════════════════════════════════════

var SVC_KEY = '__servicesheet__';
var SVC_PREP_CODE = '2468';
var svc = { view:'list', list:[], archived:[], showArchived:false, id:null, version:0, name:'', date:'',
  template:false, plan:null, marks:{}, last:null, tab:'service', filt:'All', pv:'A3',
  code:null, who:'', dirty:false, saveTimer:null, saving:false, poll:null, feed:null, feedAt:0,
  changes:null, changesHidden:false, err:'' };

function svcEsc(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
function svcJs(s){ return String(s==null?'':s).replace(/\\/g,'\\\\').replace(/'/g,"\\'").replace(/"/g,'&quot;').replace(/</g,'\\x3c'); }
function svcUid(){ return Math.random().toString(36).slice(2,9); }
function svcToday(){ var d=new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
function svcFmtDate(d){ if(!d) return ''; var x=new Date(String(d).slice(0,10)+'T12:00:00'); return x.toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'}); }
function svcView(){ return document.getElementById('servicesheet-view'); }

// ── the page container + leaving it ─────────────────────────────────────
function svcEnsureView(){
  var v = svcView(); if(v) return v;
  v = document.createElement('div'); v.id='servicesheet-view'; v.className='ops-view'; v.style.display='none';
  var sib = document.getElementById('crockerycount-view');
  if(sib && sib.parentNode) sib.parentNode.insertBefore(v, sib.nextSibling); else document.body.appendChild(v);
  // hideAllPages() keeps its own list of views; wrap it so leaving hides this one too
  if(typeof hideAllPages==='function' && !hideAllPages.__svc){
    var orig = hideAllPages;
    hideAllPages = function(){ var r = orig.apply(this, arguments); var el=svcView(); if(el) el.style.display='none'; svcStopPoll(); return r; };
    hideAllPages.__svc = true; window.hideAllPages = hideAllPages;
  }
  return v;
}

async function openServiceSheet(){
  var v = svcEnsureView();
  hideAllPages();
  activeStation = SVC_KEY;
  v.style.display='block';
  var fb=document.querySelector('.footer-bar'); if(fb) fb.style.display='flex';
  var fl=document.getElementById('foot-label'); if(fl) fl.textContent='Service sheet';
  svcInjectCss();
  svc.view='list'; window.scrollTo(0,0);
  v.innerHTML='<div class="sv-wait">Opening the service sheets…</div>';
  await svcLoadList();
  svcRender();
}

// ── data ────────────────────────────────────────────────────────────────
async function svcRpc(fn, args){
  var r = await sb.rpc(fn, args||{});
  if(r && r.error) throw r.error;
  return r ? r.data : null;
}
async function svcLoadList(){
  svc.err='';
  try{ svc.list = await svcRpc('svc_list',{p_archived:false}) || []; }
  catch(e){ svc.list=[]; svc.err = /svc_list|function|schema cache/i.test(e.message||'') ? 'The service sheet tables are not in the database yet.' : ('Could not load: '+(e.message||e)); }
  if(svc.showArchived){ try{ svc.archived = await svcRpc('svc_list',{p_archived:true}) || []; }catch(e){ svc.archived=[]; } }
}
function svcBlankPlan(){
  return { service:'Dinner', chef:'',
    menus:[{id:'m'+svcUid(), name:'Menu', courses:[{name:'Starters',dishes:[]}]}],
    tables:[{id:'t'+svcUid(), label:'1', pax:4, menu:null, vip:false}],
    columns:svcDefaultCols(), notes:[], ovr:{}, sources:[] };
}
function svcDefaultCols(){ return [
  {id:'qty',label:'Qty',type:'number',core:true,show:true},
  {id:'pans',label:'Pans',type:'number',rule:'pans',show:true},
  {id:'sent',label:'Sent',type:'tick',show:true}]; }
function svcFixPlan(p){
  p = p || svcBlankPlan();
  p.menus = p.menus||[]; p.tables=p.tables||[]; p.columns=p.columns&&p.columns.length?p.columns:svcDefaultCols();
  p.notes=p.notes||[]; p.ovr=p.ovr||{}; p.sources=p.sources||[];
  if(!p.menus.length) p.menus.push({id:'m'+svcUid(),name:'Menu',courses:[]});
  p.tables.forEach(function(t){ if(!p.menus.some(function(m){return m.id===t.menu;})) t.menu=p.menus[0].id; });
  return p;
}
async function svcOpenSheet(id){
  var v=svcView(); v.innerHTML='<div class="sv-wait">Opening…</div>';
  try{
    var d = await svcRpc('svc_get',{p_id:id});
    if(!d || !d.sheet){ kToast('That sheet is not there any more.', true); await svcLoadList(); svc.view='list'; svcRender(); return; }
    svcLoadFrom(d);
    svc.view='sheet'; svc.tab = svc.plan.tables.length && svc.plan.menus.some(function(m){return m.courses.some(function(c){return c.dishes.length;});}) ? 'service' : 'plan';
    svc.filt='All'; svc.last=null; svc.changes=null; svc.changesHidden=false;
    svcRender(); svcStartPoll(); svcCheckChanges();
  }catch(e){ kToast('Could not open: '+(e.message||e), true); svc.view='list'; svcRender(); }
}
function svcLoadFrom(d){
  var s=d.sheet; svc.id=s.id; svc.version=s.version; svc.name=s.name||''; svc.date=s.service_date||'';
  svc.template=!!s.is_template; svc.plan=svcFixPlan(s.plan); svc.marks=d.marks||{}; svc.dirty=false;
}

// ── unlocking: viewing is open, changing anything needs the prep code ──
async function svcUnlock(){
  if(svc.code) return true;
  var c = await kAskText({ title:'Kitchen prep code', body:'Enter the code to change or tick this sheet.', secret:true, numeric:true, ok:'Unlock',
    check: async function(v){ v=String(v).trim(); if(v===SVC_PREP_CODE) return ''; return (await kMasterName(v)) ? '' : 'Wrong code — try again.'; } });
  if(c===null) return false;
  c=String(c).trim(); svc.code=c; svc.who = c===SVC_PREP_CODE ? 'Kitchen' : (await kMasterName(c)) || 'Kitchen';
  return true;
}

// ── saving the plan (debounced, version-checked) ─────────────────────────
function svcChanged(){ svc.dirty=true; svcSavedLabel('Saving…'); clearTimeout(svc.saveTimer); svc.saveTimer=setTimeout(svcSave, 700); }
async function svcSave(){
  if(svc.saving){ svc.saveTimer=setTimeout(svcSave, 400); return; }
  if(!svc.dirty || !svc.code) return;
  svc.saving=true; svc.dirty=false;
  try{
    var r = await svcRpc('svc_save',{p_code:svc.code,p_id:svc.id,p_name:svc.name,p_date:svc.date||null,p_plan:svc.plan,p_version:svc.version,p_template:svc.template});
    svc.id=r.id; svc.version=r.version; svcSavedLabel('Saved '+new Date().toTimeString().slice(0,5));
  }catch(e){
    var m=e.message||String(e);
    if(/another device/i.test(m)){ kToast('Someone changed this sheet on another device — showing theirs. Make your change again.', true); svc.saving=false; await svcOpenSheet(svc.id); return; }
    if(/wrong code/i.test(m)){ svc.code=null; }
    svc.dirty=true; svcSavedLabel('Not saved'); kToast('Not saved: '+m, true);
  }
  svc.saving=false;
}
function svcSavedLabel(t){ var el=document.getElementById('sv-saved'); if(el) el.textContent=t; }
// every plan change goes through here: unlock, change, redraw, save
async function svcSet(fn){ if(!(await svcUnlock())){ svcRender(); return; } fn(); svcChanged(); svcRender(); }
function svcSetSync(fn,val){ if(!svc.code){ svcSet(function(){ fn(val); }); return; } fn(val); svcChanged(); svcRender(); }

// ── service polling: other devices' ticks and plan changes ──────────────
function svcStartPoll(){
  svcStopPoll();
  svc.poll = setInterval(async function(){
    if(document.hidden || svc.view!=='sheet' || !svc.id) return;
    var v=svcView(); if(!v || v.style.display==='none') return;
    try{
      var d = await svcRpc('svc_get',{p_id:svc.id}); if(!d||!d.sheet) return;
      var changed=false;
      if(d.sheet.version!==svc.version && !svc.dirty && !svc.saving){ svcLoadFrom(d); changed=true; }
      else if(JSON.stringify(d.marks||{})!==JSON.stringify(svc.marks)){ svc.marks=d.marks||{}; changed=true; }
      if(changed && !document.querySelector('.kdlg') && !document.querySelector('#servicesheet-view .sv-scrim') && !svcTyping()) svcRender();
    }catch(e){}
  }, 8000);
}
function svcStopPoll(){ if(svc.poll){ clearInterval(svc.poll); svc.poll=null; } }
function svcTyping(){ var a=document.activeElement; return a && svcView() && svcView().contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName); }

// ── helpers on the plan ───────────────────────────────────────────────────
function svcMenuOf(t){ var p=svc.plan; return p.menus.find(function(m){return m.id===t.menu;})||p.menus[0]; }
function svcTblName(t){ return t.label ? 'Table '+t.label : 'Table ?'; }
function svcRuleQty(d,pax){ if(d.fixed!=null) return Number(d.fixed); var q=Math.ceil(Number(pax||0)/(Number(d.per)||1)-1e-9); if(d.min) q=Math.max(q,Number(d.min)); return Math.max(0,q); }
function svcQty(t,d){ var o=svc.plan.ovr[t.id+'|'+d.name+'|qty']; return o!=null&&o!==''?Number(o):svcRuleQty(d,t.pax); }
function svcPans(t,d){ var o=svc.plan.ovr[t.id+'|'+d.name+'|pans']; if(o!=null&&o!=='') return Number(o); if(!d.pan) return null; return Math.ceil(svcQty(t,d)/d.pan); }
function svcCols(){ return svc.plan.columns.filter(function(c){return c.show;}); }
function svcNotesFor(id){ return svc.plan.notes.filter(function(n){return n.scope===id;}); }
function svcAllDishes(t){ var out=[]; svcMenuOf(t).courses.forEach(function(c){ c.dishes.forEach(function(d){ out.push({c:c,d:d}); }); }); return out; }
function svcSentKey(t,d){ var c=svc.plan.columns.find(function(x){return x.type==='tick';}); return t.id+'|'+d.name+'|'+(c?c.id:'sent'); }
function svcIsSent(t,d){ return !!svc.marks[svcSentKey(t,d)]; }

// ══ RENDER ═══════════════════════════════════════════════════════════════
function svcRender(){
  var v=svcView(); if(!v) return;
  v.innerHTML = svc.view==='list' ? svcListHTML() : svcSheetHTML();
  if(svc.view==='sheet' && svc.tab==='print') svcFitPreview();
  if(svc.view==='sheet' && svc.tab==='plan') svcBindDrag();
}

// ── list of sheets ───────────────────────────────────────────────────────
function svcListHTML(){
  var h='<div class="sv-top"><div class="sv-hrow"><div><div class="sv-title">Service sheets</div><div class="sv-sub">Banquets and large bookings — plan, tick, print</div></div></div></div><div class="sv-main">';
  if(svc.err) h+='<div class="sv-err">'+svcEsc(svc.err)+'</div>';
  h+='<div class="sv-card"><div class="sv-ch"><h2>New sheet</h2></div><div class="sv-btns">'+
     '<button class="sv-btn" onclick="svcNewImport()">Import from the app</button>'+
     '<button class="sv-btn ghost" onclick="svcNewBlank()">Start blank</button></div></div>';
  var sheets=svc.list.filter(function(s){return !s.is_template;}), tpl=svc.list.filter(function(s){return s.is_template;});
  h+='<div class="sv-card"><div class="sv-ch"><h2>Services</h2></div>';
  if(!sheets.length) h+='<div class="sv-muted">No service sheets yet.</div>';
  sheets.forEach(function(s){ h+=svcListRow(s,false); });
  h+='</div>';
  if(tpl.length){ h+='<div class="sv-card"><div class="sv-ch"><h2>Templates</h2></div>'; tpl.forEach(function(s){ h+=svcListRow(s,true); }); h+='</div>'; }
  h+='<div class="sv-card"><button class="sv-btn ghost sm" onclick="svcToggleArchived()">'+(svc.showArchived?'Hide put-away sheets':'Show put-away sheets')+'</button>';
  if(svc.showArchived){ if(!svc.archived.length) h+='<div class="sv-muted" style="margin-top:8px">Nothing put away.</div>';
    svc.archived.forEach(function(s){ h+='<div class="sv-lrow"><div class="sv-lmid"><b>'+svcEsc(s.name)+'</b><div class="sv-muted">'+svcEsc(svcFmtDate(s.service_date))+' · '+s.tables+' tables · '+s.pax+' guests</div></div><button class="sv-btn ghost sm" onclick="svcArchive(\''+s.id+'\',false)">Put back</button></div>'; }); }
  h+='</div></div>';
  return h;
}
function svcListRow(s,tpl){
  return '<div class="sv-lrow"><button class="sv-lopen" onclick="svcOpenSheet(\''+s.id+'\')"><b>'+svcEsc(s.name)+'</b><span class="sv-muted">'+
    (tpl?'':svcEsc(svcFmtDate(s.service_date))+' · ')+s.tables+' tables · '+s.pax+' guests'+(s.marks?' · '+s.marks+' ticked':'')+'</span></button>'+
    (tpl?'<button class="sv-btn sm" onclick="svcFromTemplate(\''+s.id+'\')">Use</button>':'')+
    '<button class="sv-x" title="Put away" aria-label="Put away" onclick="svcArchive(\''+s.id+'\',true)">×</button></div>';
}
async function svcToggleArchived(){ svc.showArchived=!svc.showArchived; await svcLoadList(); svcRender(); }
async function svcArchive(id,on){
  if(!(await svcUnlock())) return;
  try{ await svcRpc('svc_archive',{p_code:svc.code,p_id:id,p_on:on}); }catch(e){ kToast('Could not: '+(e.message||e),true); return; }
  await svcLoadList(); svcRender();
  if(on) kToast('Put away — find it under "Show put-away sheets".', false, { label:'Undo', onClick:function(){ svcArchive(id,false); } });
}
async function svcCreate(name,date,plan,template){
  var r = await svcRpc('svc_save',{p_code:svc.code,p_id:null,p_name:name,p_date:date||null,p_plan:plan,p_version:0,p_template:!!template});
  return r.id;
}
async function svcNewBlank(){
  if(!(await svcUnlock())) return;
  try{ var id=await svcCreate('New service', svcToday(), svcBlankPlan(), false); await svcLoadList(); await svcOpenSheet(id); svc.tab='plan'; svcRender(); }
  catch(e){ kToast('Could not create: '+(e.message||e), true); }
}
async function svcNewImport(){
  if(!(await svcUnlock())) return;
  svcOpenImport(true);
}
async function svcFromTemplate(id){
  if(!(await svcUnlock())) return;
  try{ var d=await svcRpc('svc_get',{p_id:id}); var p=svcFixPlan(d.sheet.plan); p.sources=[];
    var nid=await svcCreate(d.sheet.name, svcToday(), p, false); await svcLoadList(); await svcOpenSheet(nid); svc.tab='plan'; svcRender();
  }catch(e){ kToast('Could not: '+(e.message||e), true); }
}

// ── one sheet ────────────────────────────────────────────────────────────
var SVC_TABS=[['plan','Plan'],['service','Service'],['totals','Totals'],['print','Print']];
function svcSheetHTML(){
  var p=svc.plan, tp=p.tables.reduce(function(a,t){return a+Number(t.pax||0);},0);
  var h='<div class="sv-top"><div class="sv-hrow"><div><button class="sv-back" onclick="svcBackToList()">‹ All sheets</button>'+
    '<div class="sv-title">'+svcEsc(svc.name||'Service sheet')+(svc.template?' <span class="sv-tag gold">Template</span>':'')+'</div>'+
    '<div class="sv-sub">'+svcEsc([svcFmtDate(svc.date),p.service,p.tables.length+' tables · '+tp+' guests'].filter(Boolean).join(' · '))+'</div></div>'+
    '<div class="sv-saved" id="sv-saved">'+(svc.code?'Saved':'Read only — tap anything to unlock')+'</div></div>'+
    '<nav class="sv-nav">'+SVC_TABS.map(function(x){return '<button class="'+(svc.tab===x[0]?'on':'')+'" onclick="svcGo(\''+x[0]+'\')">'+x[1]+'</button>';}).join('')+'</nav></div><div class="sv-main">';
  h += svc.tab==='plan'?svcPlanHTML(): svc.tab==='service'?svcServiceHTML(): svc.tab==='totals'?svcTotalsHTML(): svcPrintTabHTML();
  return h+'</div><div id="sv-layer"></div>';
}
function svcGo(t){ svc.tab=t; svcRender(); window.scrollTo(0,0); }
async function svcBackToList(){ if(svc.dirty){ clearTimeout(svc.saveTimer); await svcSave(); } svcStopPoll(); svc.view='list'; await svcLoadList(); svcRender(); window.scrollTo(0,0); }

// ── change on the events desk since import ────────────────────────────────
async function svcFeed(force){
  if(!force && svc.feed && Date.now()-svc.feedAt<60000) return svc.feed;
  var res = await fetch(FOH_EVENTS_URL, { headers:{ 'x-proxy-secret': KITCHEN_PROXY_SECRET } });
  if(!res.ok) throw new Error('HTTP '+res.status);
  var data = await res.json(); if(data && data.error) throw new Error(data.error);
  svc.feed = data.events||[]; svc.feedAt=Date.now(); return svc.feed;
}
function svcSnap(e){
  return { guests:Number(e.guests)||0, dietary:e.dietary||'', date:e.date||'', time_from:e.time_from||'', time_to:e.time_to||'',
    menu:(e.menu||[]).map(function(m){ return m.name+'='+(m.qty==null?'':m.qty); }).join('; ') };
}
async function svcCheckChanges(){
  var src=(svc.plan.sources||[]).filter(function(s){return s.type==='event';}); if(!src.length) return;
  try{ var feed=await svcFeed(); }catch(e){ return; }
  var out=[];
  src.forEach(function(s){
    var e=feed.find(function(x){return String(x.id)===String(s.id);}); if(!e) return;
    var now=svcSnap(e), was=s.snap||{}, name=s.name||e.name;
    if(now.guests!==was.guests) out.push({src:s,field:'guests',label:name+': guests '+was.guests+' → '+now.guests,now:now});
    if(now.dietary!==was.dietary) out.push({src:s,field:'dietary',label:name+': dietary now "'+(now.dietary||'none')+'"',now:now});
    if(now.date!==was.date || now.time_from!==was.time_from || now.time_to!==was.time_to) out.push({src:s,field:'time',label:name+': date/time now '+svcFmtDate(now.date)+' '+[now.time_from,now.time_to].filter(Boolean).join('–'),now:now});
    if(now.menu!==was.menu) out.push({src:s,field:'menu',label:name+': dishes or quantities changed',now:now,ev:e});
  });
  svc.changes = out.length?out:null;
  if(out.length && svc.view==='sheet') svcRender();
}
function svcChangeBanner(){
  if(!svc.changes || svc.changesHidden) return '';
  return '<div class="sv-banner"><b>The events desk changed this booking after you imported it.</b> <span>'+svc.changes.length+' change'+(svc.changes.length>1?'s':'')+'</span><button class="sv-btn sm" onclick="svcOpenChanges()">Review</button></div>';
}
function svcOpenChanges(){
  var h='<h3>Changed on the events desk</h3><div class="sv-muted">Your own changes stay. Pick what to bring in.</div>';
  svc.changes.forEach(function(c,i){
    var what = c.field==='guests'?'Added as a note to place on a table. Table numbers are yours.'
      : c.field==='dietary'?'Added as an allergy not placed on a table yet.'
      : c.field==='menu'?'Added as a note listing what changed. Your menu is not touched.':'Added as a timing note.';
    h+='<label class="sv-opt on"><input type="checkbox" checked data-ci="'+i+'" onchange="svcOptOn(this)"><div><b>'+svcEsc(c.label)+'</b><div class="sv-muted">'+what+'</div></div></label>';
  });
  h+='<div class="sv-row"><button class="sv-btn" onclick="svcApplyChanges()">Bring in ticked</button><button class="sv-btn ghost" onclick="svc.changesHidden=true;svcCloseSheet();svcRender()">Not now</button></div>';
  svcSheet(h);
}
async function svcApplyChanges(){
  if(!(await svcUnlock())) return;
  var picks=[].slice.call(document.querySelectorAll('#sv-layer input[data-ci]')).filter(function(x){return x.checked;}).map(function(x){return svc.changes[Number(x.dataset.ci)];});
  picks.forEach(function(c){
    var s=c.src, was=s.snap||{}, n=c.now, nm=s.name||'Event';
    if(c.field==='guests') svc.plan.notes.push({id:svcUid(),scope:'',kind:'Note',text:nm+': guests '+was.guests+' → '+n.guests+' — place on a table',unplaced:true});
    if(c.field==='dietary') svc.plan.notes.push(n.dietary ? {id:svcUid(),scope:'',kind:'Allergy',text:nm+' (events desk): '+n.dietary,unplaced:true}
      : {id:svcUid(),scope:'service',kind:'Note',text:nm+': the events desk removed its dietary line — check the allergies on this sheet'});
    if(c.field==='time') svc.plan.notes.push({id:svcUid(),scope:'service',kind:'Timing',text:nm+': '+svcFmtDate(n.date)+' '+[n.time_from,n.time_to].filter(Boolean).join('–')});
    if(c.field==='menu'){
      var a={},b={}; String(was.menu||'').split('; ').filter(Boolean).forEach(function(x){var p=x.split('=');a[p[0]]=p[1];});
      String(n.menu||'').split('; ').filter(Boolean).forEach(function(x){var p=x.split('=');b[p[0]]=p[1];});
      var diff=[]; Object.keys(b).forEach(function(k){ if(!(k in a)) diff.push('new: '+k+' ('+b[k]+')'); else if(a[k]!==b[k]) diff.push(k+' '+a[k]+' → '+b[k]); });
      Object.keys(a).forEach(function(k){ if(!(k in b)) diff.push('removed: '+k); });
      svc.plan.notes.push({id:svcUid(),scope:'',kind:'Note',text:nm+' menu: '+(diff.join('; ')||'changed'),unplaced:true});
    }
  });
  // everything reviewed — ticked or not — is now the reference point, so the banner clears
  svc.changes.forEach(function(c){ c.src.snap=c.now; });
  svc.changes=null; svcCloseSheet(); svcChanged(); svcRender();
}

// ── PLAN ─────────────────────────────────────────────────────────────────
function svcFld(l,inner){ return '<div><label class="sv-l">'+l+'</label>'+inner+'</div>'; }
function svcPlanHTML(){
  var p=svc.plan, h=svcChangeBanner();
  h+='<div class="sv-card"><div class="sv-ch"><h2>Service</h2><div class="sv-btns"><button class="sv-btn ghost sm" onclick="svcOpenImport(false)">Import from the app</button><button class="sv-btn ghost sm" onclick="svcDupSheet(false)">Duplicate</button><button class="sv-btn ghost sm" onclick="svcDupSheet(true)">Save as template</button></div></div>'+
   '<div class="sv-grid2">'+
   svcFld('Name','<input class="sv-f" style="width:100%" value="'+svcEsc(svc.name)+'" onchange="svcSetSync(function(v){svc.name=v},event.target.value)">')+
   svcFld('Date','<input class="sv-f" type="date" style="width:100%" value="'+svcEsc(svc.date)+'" onchange="svcSetSync(function(v){svc.date=v},event.target.value)">')+
   svcFld('Service','<select class="sv-f" style="width:100%" onchange="svcSetSync(function(v){svc.plan.service=v},event.target.value)">'+['Lunch','Dinner','Brunch','Event'].map(function(o){return '<option'+(p.service===o?' selected':'')+'>'+o+'</option>';}).join('')+'</select>')+
   svcFld('Chef at pass','<input class="sv-f" style="width:100%" value="'+svcEsc(p.chef)+'" placeholder="Name" onchange="svcSetSync(function(v){svc.plan.chef=v},event.target.value)">')+
   '</div></div>';

  h+='<div class="sv-card"><div class="sv-ch"><h2>Tables</h2><div class="sv-btns" style="align-items:center"><span class="sv-muted">Same menu for all</span><select class="sv-f" onchange="svcAllMenu(event.target.value)"><option value="">—</option>'+p.menus.map(function(m){return '<option value="'+m.id+'">'+svcEsc(m.name)+'</option>';}).join('')+'</select><button class="sv-btn sm" onclick="svcAddTable()">+ Table</button></div></div>';
  h+='<div id="sv-tlist">'+p.tables.map(function(t,i){
    return '<div class="sv-trow" data-i="'+i+'"><span class="sv-grip" aria-hidden="true">⋮⋮</span>'+
      '<span class="sv-muted">No.</span><input class="sv-f" style="width:70px" value="'+svcEsc(t.label)+'" placeholder="?" onchange="svcSetSync(function(v){svc.plan.tables['+i+'].label=v},event.target.value)">'+
      '<span class="sv-step"><button onclick="svcPax('+i+',-1)" aria-label="One guest fewer">−</button><span>'+t.pax+'</span><button onclick="svcPax('+i+',1)" aria-label="One guest more">+</button></span><span class="sv-muted">guests</span>'+
      '<select class="sv-f" onchange="svcSetSync(function(v){svc.plan.tables['+i+'].menu=v},event.target.value)">'+p.menus.map(function(m){return '<option value="'+m.id+'"'+(t.menu===m.id?' selected':'')+'>'+svcEsc(m.name)+'</option>';}).join('')+'</select>'+
      '<button class="sv-pill'+(t.vip?' on':'')+'" onclick="svcSet(function(){svc.plan.tables['+i+'].vip=!svc.plan.tables['+i+'].vip})">VIP</button>'+
      '<button class="sv-x" title="Remove table" aria-label="Remove table" onclick="svcDelTable('+i+')">×</button></div>';
  }).join('')+'</div>'+(p.tables.length>1?'<div class="sv-muted" style="margin-top:6px">Drag a row to reorder.</div>':'')+'</div>';

  h+='<div class="sv-card"><div class="sv-ch"><h2>Menus</h2><button class="sv-btn sm" onclick="svcSet(function(){svc.plan.menus.push({id:\'m\'+svcUid(),name:\'New menu\',courses:[{name:\'Course 1\',dishes:[{name:\'Dish\',per:1}]}]})})">+ Menu</button></div>';
  p.menus.forEach(function(m,mi){
    var used=p.tables.filter(function(t){return t.menu===m.id;}).length, M='svc.plan.menus['+mi+']';
    h+='<div class="sv-menu"><div class="sv-menu-h"><input class="sv-f" style="font-weight:700;flex:1;min-width:160px" value="'+svcEsc(m.name)+'" onchange="svcSetSync(function(v){'+M+'.name=v},event.target.value)"><span class="sv-muted">'+used+' table'+(used===1?'':'s')+'</span><button class="sv-btn ghost sm" onclick="svcDupMenu('+mi+')">Copy</button>'+(used||p.menus.length<2?'':'<button class="sv-x" aria-label="Remove menu" onclick="svcSet(function(){svc.plan.menus.splice('+mi+',1)})">×</button>')+'</div>';
    m.courses.forEach(function(c,ci){
      var C=M+'.courses['+ci+']';
      h+='<div class="sv-course"><div class="sv-course-h"><input value="'+svcEsc(c.name)+'" aria-label="Course name" onchange="svcSetSync(function(v){'+C+'.name=v},event.target.value)"><button class="sv-btn ghost sm" onclick="svcSet(function(){'+C+'.dishes.push({name:\'New dish\',per:1})})">+ Dish</button><button class="sv-x" title="Remove course" aria-label="Remove course" onclick="svcSet(function(){'+M+'.courses.splice('+ci+',1)})">×</button></div>';
      c.dishes.forEach(function(d,di){
        var P=C+'.dishes['+di+']', fixed=d.fixed!=null;
        h+='<div class="sv-drow"><input class="sv-f sv-dname" value="'+svcEsc(d.name)+'" aria-label="Dish" onchange="svcRenameDish('+mi+','+ci+','+di+',event.target.value)">'+
          '<span class="sv-rule">'+(fixed
            ?'<input class="sv-f sv-num" type="number" min="0" value="'+d.fixed+'" onchange="svcSetSync(function(v){'+P+'.fixed=Number(v)},event.target.value)"> per table <button class="sv-lnk" onclick="svcSet(function(){delete '+P+'.fixed;'+P+'.per=1})">use guests</button>'
            :'1 per <input class="sv-f sv-num" type="number" min="0.1" step="0.5" value="'+(d.per||1)+'" onchange="svcSetSync(function(v){'+P+'.per=Number(v)||1},event.target.value)"> guests <button class="sv-lnk" onclick="svcSet(function(){'+P+'.fixed=1})">fixed</button>')+'</span>'+
          '<span class="sv-rule">pan holds <input class="sv-f sv-num" type="number" min="0" value="'+(d.pan||'')+'" placeholder="—" onchange="svcSetSync(function(v){'+P+'.pan=Number(v)||0},event.target.value)"></span>'+
          '<input class="sv-f" value="'+svcEsc(d.tag||'')+'" placeholder="Tag e.g. LARGE" onchange="svcSetSync(function(v){'+P+'.tag=v.toUpperCase()},event.target.value)">'+
          '<button class="sv-x" aria-label="Remove dish" onclick="svcSet(function(){'+C+'.dishes.splice('+di+',1)})">×</button></div>';
      });
      h+='</div>';
    });
    h+='<div style="padding:8px 12px"><button class="sv-btn ghost sm" onclick="svcSet(function(){'+M+'.courses.push({name:\'New course\',dishes:[]})})">+ Course</button></div></div>';
  });
  h+='<details class="sv-more"><summary>How the numbers work</summary><div class="sv-muted">Portions = guests ÷ "1 per N", always rounded up (5 guests at 1 per 2 = 3). "Fixed" = the same number on every table. Pans = portions ÷ what one pan holds, rounded up. Any number can be typed over on the Service screen; the worked-out one stays shown beside it.</div></details></div>';

  h+='<div class="sv-card"><div class="sv-ch"><h2>Columns</h2><button class="sv-btn sm" onclick="svcAddCol()">+ Column</button></div>';
  p.columns.forEach(function(c,i){
    var K='svc.plan.columns['+i+']';
    h+='<div class="sv-trow"><input class="sv-f" style="width:150px" value="'+svcEsc(c.label)+'" onchange="svcSetSync(function(v){'+K+'.label=v},event.target.value)">'+
      '<span class="sv-tag">'+(c.core?'portions':c.rule==='pans'?'worked out from pans':({number:'number',text:'text',tick:'tick box',time:'time'})[c.type]||c.type)+'</span>'+
      '<button class="sv-pill'+(c.show?' on':'')+'" onclick="svcSet(function(){'+K+'.show=!'+K+'.show})">'+(c.show?'Shown':'Hidden')+'</button>'+
      (i>0?'<button class="sv-x" title="Move left" aria-label="Move left" onclick="svcMvCol('+i+',-1)">‹</button>':'')+(i<p.columns.length-1?'<button class="sv-x" title="Move right" aria-label="Move right" onclick="svcMvCol('+i+',1)">›</button>':'')+
      (c.core?'':'<button class="sv-x" aria-label="Remove column" onclick="svcSet(function(){svc.plan.columns.splice('+i+',1)})">×</button>')+'</div>';
  });
  h+='</div>';

  h+='<div class="sv-card"><div class="sv-ch"><h2>Allergies &amp; notes</h2><button class="sv-btn sm" onclick="svcSet(function(){svc.plan.notes.push({id:svcUid(),scope:\'service\',kind:\'Note\',text:\'\'})})">+ Note</button></div>';
  if(!p.notes.length) h+='<div class="sv-muted">None yet.</div>';
  p.notes.forEach(function(n,i){
    var N='svc.plan.notes['+i+']';
    h+='<div class="sv-note'+(n.kind==='Allergy'?' allergy':'')+(n.unplaced?' unplaced':'')+'">'+
      '<select class="sv-f" onchange="svcSetSync(function(v){'+N+'.kind=v},event.target.value)">'+['Allergy','Dietary','Request','Modification','Plating','Timing','Note'].map(function(k){return '<option'+(n.kind===k?' selected':'')+'>'+k+'</option>';}).join('')+'</select>'+
      '<input class="sv-f" style="flex:1;min-width:180px" value="'+svcEsc(n.text)+'" onchange="svcSetSync(function(v){'+N+'.text=v},event.target.value)">'+
      '<select class="sv-f" onchange="svcPlaceNote('+i+',event.target.value)"><option value=""'+(!n.scope?' selected':'')+'>Not placed yet</option><option value="service"'+(n.scope==='service'?' selected':'')+'>Whole service</option>'+p.tables.map(function(t){return '<option value="'+t.id+'"'+(n.scope===t.id?' selected':'')+'>'+svcEsc(svcTblName(t))+' ('+t.pax+')</option>';}).join('')+'</select>'+
      (n.unplaced?'<span class="sv-tag red">place it</span>':'')+
      '<button class="sv-x" aria-label="Remove note" onclick="svcSet(function(){svc.plan.notes.splice('+i+',1)})">×</button></div>';
  });
  h+='</div>';
  return h;
}
function svcPax(i,dv){ svcSet(function(){ var t=svc.plan.tables[i]; t.pax=Math.max(1,Number(t.pax||0)+dv); }); }
function svcAddTable(){ svcSet(function(){ var p=svc.plan, n=p.tables.length+1; p.tables.push({id:'t'+svcUid(),label:String(n),pax:4,menu:p.menus[0].id,vip:false}); }); }
function svcDelTable(i){ svcSet(function(){ var p=svc.plan, t=p.tables[i]; p.tables.splice(i,1); p.notes.forEach(function(n){ if(n.scope===t.id){ n.scope=''; n.unplaced=true; } }); }); }
function svcAllMenu(id){ if(!id) return; svcSet(function(){ svc.plan.tables.forEach(function(t){t.menu=id;}); }); }
function svcDupMenu(i){ svcSet(function(){ var m=JSON.parse(JSON.stringify(svc.plan.menus[i])); m.id='m'+svcUid(); m.name+=' (copy)'; svc.plan.menus.push(m); }); }
function svcMvCol(i,d){ svcSet(function(){ var c=svc.plan.columns.splice(i,1)[0]; svc.plan.columns.splice(i+d,0,c); }); }
function svcPlaceNote(i,v){ svcSetSync(function(){ svc.plan.notes[i].scope=v; svc.plan.notes[i].unplaced=(v===''); }); }
// a dish's typed numbers and ticks are keyed on its name, so a rename carries them across
async function svcRenameDish(mi,ci,di,v){
  if(!(await svcUnlock())) { svcRender(); return; }
  var d=svc.plan.menus[mi].courses[ci].dishes[di], old=d.name; v=String(v).trim()||old; if(v===old) return;
  var ids={}; svc.plan.tables.forEach(function(t){ if(t.menu===svc.plan.menus[mi].id) ids[t.id]=1; });
  d.name=v;
  Object.keys(svc.plan.ovr).forEach(function(k){ var p=k.split('|'); if(ids[p[0]] && p[1]===old){ svc.plan.ovr[p[0]+'|'+v+'|'+p[2]]=svc.plan.ovr[k]; delete svc.plan.ovr[k]; } });
  var moves=[]; Object.keys(svc.marks).forEach(function(k){ var p=k.split('|'); if(ids[p[0]] && p[1]===old) moves.push([k,p[0]+'|'+v+'|'+p[2]]); });
  svcChanged(); svcRender();
  for(var i=0;i<moves.length;i++){ var val=svc.marks[moves[i][0]];
    try{ await svcRpc('svc_mark',{p_code:svc.code,p_id:svc.id,p_key:moves[i][1],p_value:val}); await svcRpc('svc_mark',{p_code:svc.code,p_id:svc.id,p_key:moves[i][0],p_value:null});
      delete svc.marks[moves[i][0]]; svc.marks[moves[i][1]]=val; }catch(e){} }
  if(moves.length) svcRender();
}
async function svcAddCol(){
  if(!(await svcUnlock())) return;
  svcSheet('<h3>New column</h3><label class="sv-l">Name</label><input class="sv-f" id="sv-ncname" style="width:100%" placeholder="e.g. Serving plates">'+
   '<label class="sv-l" style="margin-top:12px">Kind</label>'+[['number','Number'],['text','Text'],['tick','Tick box'],['time','Time']].map(function(o,i){return '<label class="sv-opt'+(i===0?' on':'')+'"><input type="radio" name="sv-nct" value="'+o[0]+'"'+(i===0?' checked':'')+' onchange="svcOptOn(this)"><div>'+o[1]+'</div></label>';}).join('')+
   '<div class="sv-row"><button class="sv-btn" onclick="svcSaveCol()">Add column</button><button class="sv-btn ghost" onclick="svcCloseSheet()">Cancel</button></div>');
}
function svcSaveCol(){ var n=document.getElementById('sv-ncname').value.trim()||'New'; var t=document.querySelector('input[name=sv-nct]:checked').value;
  var cols=svc.plan.columns, at=cols.length; for(var i=cols.length-1;i>=0;i--){ if(cols[i].type==='tick'){ at=i; break; } }
  cols.splice(at,0,{id:'c'+svcUid(),label:n,type:t,show:true}); svcCloseSheet(); svcChanged(); svcRender(); }
async function svcDupSheet(asTemplate){
  if(!(await svcUnlock())) return;
  if(svc.dirty){ clearTimeout(svc.saveTimer); await svcSave(); }
  var p=JSON.parse(JSON.stringify(svc.plan)); if(asTemplate) p.sources=[];
  try{ var id=await svcCreate(svc.name+(asTemplate?'':' (copy)'), asTemplate?null:svc.date, p, asTemplate);
    await svcLoadList(); await svcOpenSheet(id); svc.tab='plan'; svcRender();
    kToast(asTemplate?'Saved as a template — use it from the list of sheets.':'Copied — ticks cleared, everything else kept.');
  }catch(e){ kToast('Could not: '+(e.message||e), true); }
}

// drag to reorder — the whole row is the handle
function svcBindDrag(){
  var list=document.getElementById('sv-tlist'); if(!list) return;
  var drag=null, startY=0, moved=false;
  list.querySelectorAll('.sv-trow').forEach(function(r){
    r.addEventListener('pointerdown',function(e){ if(e.target.closest('input,select,button')) return; drag=r; startY=e.clientY; moved=false; try{ r.setPointerCapture(e.pointerId); }catch(x){} });
    r.addEventListener('pointermove',function(e){ if(drag!==r) return; if(!moved && Math.abs(e.clientY-startY)<6) return; moved=true; r.classList.add('drag');
      var over=null; [].slice.call(list.querySelectorAll('.sv-trow')).forEach(function(o){ var b=o.getBoundingClientRect(); if(e.clientY>b.top&&e.clientY<b.bottom) over=o; });
      if(over&&over!==r){ var b=over.getBoundingClientRect(); if(e.clientY<b.top+b.height/2) list.insertBefore(r,over); else list.insertBefore(r,over.nextSibling); } });
    var end=function(){ if(drag!==r) return; drag=null; r.classList.remove('drag'); if(!moved) return;
      var order=[].slice.call(list.querySelectorAll('.sv-trow')).map(function(o){return svc.plan.tables[Number(o.dataset.i)];});
      svcSet(function(){ svc.plan.tables=order; }); };
    r.addEventListener('pointerup',end); r.addEventListener('pointercancel',end);
  });
}

// ── IMPORT from the events desk + SevenRooms ──────────────────────────────
var svcImp = { events:[], sr:[], srDate:'', srErr:'', evErr:'', isNew:false };
async function svcOpenImport(isNew){
  if(!(await svcUnlock())) return;
  svcImp.isNew=isNew; svcImp.srDate = (!isNew && svc.date) || svcToday();
  svcSheet('<h3>Import from the app</h3><div class="sv-wait">Reading the events desk and SevenRooms…</div>');
  try{ svcImp.events = (await svcFeed(true)).filter(function(e){ return !e.bev_only; }); svcImp.evErr=''; }catch(e){ svcImp.events=[]; svcImp.evErr='The events desk could not be reached.'; }
  await svcLoadSr();
  svcImportRender();
}
async function svcLoadSr(){
  svcImp.sr=[]; svcImp.srErr='';
  try{
    var res = await fetch(SUPABASE_URL + '/functions/v1/sevenrooms-sync?floorplan=' + svcImp.srDate, { method:'POST',
      headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+SUPABASE_KEY, 'x-proxy-secret':KITCHEN_PROXY_SECRET } });
    var data = await res.json();
    if(!res.ok || !data.ok || !Array.isArray(data.reservations)) throw new Error('no floorplan');
    // a large booking is what needs a sheet: 8+ guests or more than one table
    svcImp.sr = data.reservations.filter(function(r){ return (r.tables||[]).length>1 || Number(r.pax)>=8; })
      .sort(function(a,b){ return Number(b.pax)-Number(a.pax); });
  }catch(e){ svcImp.srErr='SevenRooms could not be reached for this date.'; }
}
async function svcImpDate(v){ svcImp.srDate=v||svcToday(); svcImportRender(true); await svcLoadSr(); svcImportRender(); }
function svcImportRender(loading){
  var keep={}; [].slice.call(document.querySelectorAll('#sv-layer input[name=sv-src]:checked')).forEach(function(x){keep[x.value]=1;});
  var h='<h3>Import from the app</h3><div class="sv-muted">Pick one or more. The sheet keeps its own copy: nothing you change here goes back.</div>';
  h+='<label class="sv-l" style="margin-top:12px">Events desk — the next two weeks</label>';
  if(svcImp.evErr) h+='<div class="sv-err">'+svcImp.evErr+'</div>';
  if(!svcImp.events.length && !svcImp.evErr) h+='<div class="sv-muted">No briefed events in the next two weeks.</div>';
  svcImp.events.forEach(function(e){
    var on=keep['e:'+e.id];
    h+='<label class="sv-opt'+(on?' on':'')+'"><input type="checkbox" name="sv-src" value="e:'+svcEsc(e.id)+'"'+(on?' checked':'')+' onchange="svcOptOn(this)"><div><span class="sv-tag">Events desk</span> <b>'+svcEsc(e.name)+'</b><div class="sv-muted">'+svcEsc(svcFmtDate(e.date))+(e.time_from?' · '+svcEsc(e.time_from):'')+' · '+(Number(e.guests)||0)+' guests'+((e.set_menu&&e.set_menu.name)?' · '+svcEsc(e.set_menu.name):(e.kind==='canape'?' · canapés':''))+(e.dietary?' · dietary: '+svcEsc(e.dietary):'')+(e.status&&e.status!=='confirmed'?' · <b>not confirmed yet</b>':'')+'</div></div></label>';
  });
  h+='<div class="sv-row" style="margin-top:14px"><label class="sv-l" style="margin:0">SevenRooms — tables on</label><input class="sv-f" type="date" value="'+svcEsc(svcImp.srDate)+'" onchange="svcImpDate(event.target.value)"></div>';
  if(loading) h+='<div class="sv-wait">Reading SevenRooms…</div>';
  else{
    if(svcImp.srErr) h+='<div class="sv-err">'+svcImp.srErr+'</div>';
    else if(!svcImp.sr.length) h+='<div class="sv-muted">No booking of 8 or more guests that day.</div>';
    svcImp.sr.forEach(function(r,i){
      var on=keep['r:'+i];
      h+='<label class="sv-opt'+(on?' on':'')+'"><input type="checkbox" name="sv-src" value="r:'+i+'"'+(on?' checked':'')+' onchange="svcOptOn(this)"><div><span class="sv-tag gold">SevenRooms</span> <b>'+svcEsc(r.name||'Booking')+'</b><div class="sv-muted">'+svcEsc(r.time||'')+' · '+(Number(r.pax)||0)+' guests · '+((r.tables||[]).length?'tables '+svcEsc(r.tables.join(', ')):'no table yet')+'</div></div></label>';
    });
  }
  var F=svcImp.fields||(svcImp.fields={guests:1,menu:1,dietary:1,timings:1,tables:1});
  h+='<label class="sv-l" style="margin-top:14px">Bring in</label><div class="sv-btns">'+[['guests','Guests'],['menu','Menu & dishes'],['dietary','Dietary & allergies'],['timings','Timings'],['tables','Table numbers']].map(function(x){return '<button class="sv-pill'+(F[x[0]]?' on':'')+'" onclick="svcImp.fields.'+x[0]+'=!svcImp.fields.'+x[0]+';this.classList.toggle(\'on\')">'+x[1]+'</button>';}).join('')+'</div>';
  h+='<div class="sv-row"><button class="sv-btn" onclick="svcDoImport()">'+(svcImp.isNew?'Make the sheet':'Add to this sheet')+'</button><button class="sv-btn ghost" onclick="svcCloseSheet()">Cancel</button></div>';
  svcSheet(h);
}
async function svcDoImport(){
  var picks=[].slice.call(document.querySelectorAll('#sv-layer input[name=sv-src]:checked')).map(function(x){return x.value;});
  if(!picks.length){ kToast('Tick at least one booking.', true); return; }
  var F=svcImp.fields, evs=[], srs=[];
  picks.forEach(function(v){ if(v.indexOf('e:')===0){ var e=svcImp.events.find(function(x){return 'e:'+x.id===v;}); if(e) evs.push(e); } else srs.push(svcImp.sr[Number(v.slice(2))]); });
  evs = evs.map(function(e){ return Object.assign({}, e, { name:String(e.name||'Event').trim() }); });
  var p = svcImp.isNew ? svcBlankPlan() : svc.plan;
  if(svcImp.isNew){ p.menus=[]; p.tables=[]; }
  var newMenus=[];
  evs.forEach(function(e){
    var g=Number(e.guests)||0, mid='m'+svcUid();
    if(F.menu){
      var courses=[], byName={};
      (e.menu||[]).forEach(function(r){
        var cn=r.group||'Dishes'; if(!byName[cn]){ byName[cn]={name:cn,dishes:[]}; courses.push(byName[cn]); }
        var q=Number(r.qty)||0, d={name:r.name, per: (g&&q) ? Math.round(g/q*100)/100 : 1};
        if(r.allergens && r.allergens.length) d.alg=r.allergens.map(function(c){ return (typeof KEV_ALG!=='undefined'&&KEV_ALG[c])||String(c).toLowerCase(); }).join(', ');
        byName[cn].dishes.push(d);
      });
      var nm=(e.set_menu&&e.set_menu.name)||e.name;
      var m={id:mid,name:nm,courses:courses.length?courses:[{name:'Dishes',dishes:[]}]}; p.menus.push(m); newMenus.push({e:e,m:m});
    }
    if(F.dietary && e.dietary) p.notes.push({id:svcUid(),scope:'',kind:'Allergy',text:e.name+' (events desk): '+e.dietary,unplaced:true});
    if(F.timings && (e.time_from||e.time_to)) p.notes.push({id:svcUid(),scope:'service',kind:'Timing',text:e.name+': '+[e.time_from,e.time_to].filter(Boolean).join(' – ')});
    p.sources.push({type:'event',id:e.id,name:e.name,snap:svcSnap(e)});
  });
  if(!p.menus.length) p.menus.push({id:'m'+svcUid(),name:'Menu',courses:[{name:'Starters',dishes:[]}]});
  var menuFor=function(i){ return (newMenus[i]||newMenus[0]||{m:p.menus[0]}).m.id; };
  if(srs.length){
    srs.forEach(function(r,ri){
      var tabs=(F.tables && r.tables && r.tables.length)?r.tables:[''], pax=Number(r.pax)||0, n=tabs.length, base=Math.floor(pax/n), extra=pax-base*n;
      // SevenRooms gives the tables, not who sits where: split the party evenly, the chef adjusts
      tabs.forEach(function(lab,i){ p.tables.push({id:'t'+svcUid(),label:String(lab),pax:F.guests?Math.max(1,base+(i<extra?1:0)):4,menu:menuFor(ri),vip:false}); });
      p.sources.push({type:'sevenrooms',name:r.name,date:svcImp.srDate,tables:r.tables,pax:pax});
    });
  } else {
    evs.forEach(function(e,i){ p.tables.push({id:'t'+svcUid(),label:'',pax:F.guests?Math.max(1,Number(e.guests)||1):4,menu:menuFor(i),vip:false}); });
  }
  svcFixPlan(p);
  if(svcImp.isNew){
    var first=evs[0], name=first?first.name:(srs[0]&&srs[0].name)||'Service', date=first?first.date:svcImp.srDate;
    try{ var id=await svcCreate(name,date,p,false); svcCloseSheet(); await svcLoadList(); await svcOpenSheet(id); svc.tab='plan'; svcRender(); }
    catch(e){ kToast('Could not create: '+(e.message||e), true); return; }
  } else {
    if(!svc.date && evs[0]) svc.date=evs[0].date;
    svcCloseSheet(); svcChanged(); svc.tab='plan'; svcRender();
  }
  var tp=svc.plan.tables.reduce(function(a,t){return a+Number(t.pax||0);},0), unp=svc.plan.notes.filter(function(n){return n.unplaced;}).length;
  kToast('Sheet ready — '+svc.plan.tables.length+' tables, '+tp+' guests.'+(unp?' '+unp+' dietary line'+(unp>1?'s':'')+' waiting to be placed on a table.':''));
}

// ── SERVICE ──────────────────────────────────────────────────────────────
function svcServiceHTML(){
  var p=svc.plan, h=svcChangeBanner();
  var courses=[]; p.menus.forEach(function(m){ m.courses.forEach(function(c){ if(courses.indexOf(c.name)<0) courses.push(c.name); }); });
  if(svc.filt!=='All' && courses.indexOf(svc.filt)<0) svc.filt='All';
  var tot=0, sent=0; p.tables.forEach(function(t){ svcAllDishes(t).forEach(function(x){ tot++; if(svcIsSent(t,x.d)) sent++; }); });
  var svN=svcNotesFor('service'), unpl=p.notes.filter(function(n){return n.unplaced;});
  h+='<div class="sv-toolbar"><div class="sv-btns">'+['All'].concat(courses).map(function(c){return '<button class="sv-pill'+(svc.filt===c?' on':'')+'" onclick="svc.filt=\''+svcJs(c)+'\';svcRender()">'+svcEsc(c)+'</button>';}).join('')+'</div>'+
     '<div class="sv-prog"><b>'+sent+'</b> of '+tot+' sent<div class="sv-bar"><i style="width:'+(tot?Math.round(sent/tot*100):0)+'%"></i></div></div></div>';
  unpl.forEach(function(n){ h+='<div class="sv-note allergy unplaced"><span class="sv-tag red">'+svcEsc(n.kind)+' · not on a table</span><span style="flex:1">'+svcEsc(n.text)+'</span><button class="sv-btn sm" onclick="svcGo(\'plan\')">Place it</button></div>'; });
  if(svN.length) h+='<div class="sv-card" style="padding:10px 14px">'+svN.map(function(n){return '<div><span class="sv-tag'+(n.kind==='Allergy'?' red':'')+'">'+svcEsc(n.kind)+'</span> '+svcEsc(n.text)+'</div>';}).join('')+'</div>';
  if(!p.tables.length) h+='<div class="sv-muted">No tables yet — add them on Plan.</div>';
  h+='<div class="sv-sgrid">'+p.tables.map(svcCard).join('')+'</div>';
  if(svc.last) h+='<div class="sv-undo"><span>Last: <b>'+svcEsc(svc.last.label)+'</b></span><button onclick="svcUndo()">Undo</button></div>';
  return h;
}
function svcCard(t){
  var cs=svcCols(), m=svcMenuOf(t), notes=svcNotesFor(t.id), all=svcAllDishes(t);
  var done=all.length && all.every(function(x){return svcIsSent(t,x.d);});
  var h='<div class="sv-tc'+(t.vip?' vip':'')+(done?' done':'')+'"><div class="sv-tc-h"><div class="sv-pax">'+t.pax+'<small>PAX</small></div>'+(t.vip?'<span class="sv-tag gold">VIP</span>':'')+'<span class="sv-tmenu">'+svcEsc(m.name)+'</span><div class="sv-tno">Table<b>'+svcEsc(t.label||'?')+'</b></div></div>';
  notes.forEach(function(n){ h+= n.kind==='Allergy' ? '<div class="sv-alg"><span>ALLERGY</span>'+svcEsc(n.text)+'</div>' : '<div class="sv-req"><b>'+svcEsc(n.kind)+':</b> '+svcEsc(n.text)+'</div>'; });
  h+='<table class="sv-st"><tr><th>Dish</th>'+cs.map(function(c){return '<th>'+svcEsc(c.label)+'</th>';}).join('')+'</tr>';
  m.courses.forEach(function(c){
    if(svc.filt!=='All' && c.name!==svc.filt) return;
    h+='<tr class="cg"><td colspan="'+(cs.length+1)+'">'+svcEsc(c.name)+'</td></tr>';
    c.dishes.forEach(function(d){
      h+='<tr class="'+(svcIsSent(t,d)?'sent':'')+'"><td>'+svcEsc(d.name)+(d.tag?'<span class="sv-dtag">'+svcEsc(d.tag)+'</span>':'')+(d.alg?'<span class="sv-dalg">'+svcEsc(d.alg)+'</span>':'')+'</td>'+cs.map(function(col){return '<td>'+svcCell(t,d,col)+'</td>';}).join('')+'</tr>';
    });
  });
  return h+'</table></div>';
}
function svcCell(t,d,col){
  var k=t.id+'|'+d.name+'|'+col.id, a='\''+svcJs(t.id)+'\',\''+svcJs(d.name)+'\',\''+svcJs(col.id)+'\'';
  if(col.core){ var o=svc.plan.ovr[k], r=svcRuleQty(d,t.pax), ov=o!=null&&o!==''&&Number(o)!==r;
    return '<button class="sv-q'+(ov?' ovr':'')+'" onclick="svcEditNum('+a+')">'+svcQty(t,d)+(ov?'<span class="was">rule '+r+'</span>':'')+'</button>'; }
  if(col.rule==='pans'){ var pn=svcPans(t,d); if(pn==null) return '<span class="sv-muted">–</span>'; return '<button class="sv-q" style="font-size:16px" onclick="svcEditNum('+a+')"><span class="sv-panv">'+pn+'</span></button>'; }
  var v=svc.marks[k];
  if(col.type==='tick') return '<button class="sv-tick'+(v?' on':'')+'" onclick="svcTick('+a+')" aria-label="'+(v?'Sent':'Not sent')+'">'+(v?'✓':'')+'</button>'+(v&&v.at?'<span class="sv-tick-t">'+svcEsc(v.at)+'</span>':'');
  var val=v&&v.v!=null?v.v:'';
  if(col.type==='time') return '<input class="sv-cell" type="time" value="'+svcEsc(val)+'" onchange="svcType('+a+',event.target.value)">';
  return '<input class="sv-cell" '+(col.type==='number'?'inputmode="decimal" style="width:56px"':'')+' value="'+svcEsc(val)+'" onchange="svcType('+a+',event.target.value)">';
}
function svcFind(tid,dn){ var t=svc.plan.tables.find(function(x){return x.id===tid;}); var d=null; if(t) svcAllDishes(t).forEach(function(x){ if(x.d.name===dn) d=x.d; }); return {t:t,d:d}; }
async function svcPutMark(k, val){
  await svcRpc('svc_mark',{p_code:svc.code,p_id:svc.id,p_key:k,p_value:val});
}
async function svcTick(tid,dn,cid){
  if(!(await svcUnlock())) return;
  var k=tid+'|'+dn+'|'+cid, f=svcFind(tid,dn), was=svc.marks[k]||null, now=was?null:{at:new Date().toTimeString().slice(0,5)};
  if(now) svc.marks[k]=now; else delete svc.marks[k];
  svc.last={k:k,was:was,label:svcTblName(f.t)+' · '+dn+(was?' un-ticked':' sent')}; svcRender();
  try{ await svcPutMark(k, now); }
  catch(e){ if(was) svc.marks[k]=was; else delete svc.marks[k]; svc.last=null; svcRender(); kToast('Not saved — tick it again. ('+(e.message||e)+')', true); }
}
async function svcUndo(){
  var l=svc.last; if(!l) return;
  var cur=svc.marks[l.k]||null;
  if(l.was) svc.marks[l.k]=l.was; else delete svc.marks[l.k];
  svc.last=null; svcRender();
  try{ await svcPutMark(l.k, l.was); }catch(e){ if(cur) svc.marks[l.k]=cur; else delete svc.marks[l.k]; svcRender(); kToast('Undo not saved: '+(e.message||e), true); }
}
async function svcType(tid,dn,cid,val){
  if(!(await svcUnlock())){ svcRender(); return; }
  var k=tid+'|'+dn+'|'+cid, was=svc.marks[k]||null, now=String(val).trim()===''?null:{v:String(val).trim()};
  if(now) svc.marks[k]=now; else delete svc.marks[k];
  try{ await svcPutMark(k, now); }catch(e){ if(was) svc.marks[k]=was; else delete svc.marks[k]; svcRender(); kToast('Not saved: '+(e.message||e), true); }
}
async function svcEditNum(tid,dn,cid){
  if(!(await svcUnlock())) return;
  var f=svcFind(tid,dn); if(!f.d) return;
  var k=tid+'|'+dn+'|'+cid, isQ=cid==='qty';
  var rule = isQ ? svcRuleQty(f.d,f.t.pax) : (f.d.pan?Math.ceil(svcQty(f.t,f.d)/f.d.pan):null);
  var cur = isQ?svcQty(f.t,f.d):svcPans(f.t,f.d);
  svcSheet('<h3>'+svcEsc(dn)+' — '+svcEsc(svcTblName(f.t))+'</h3><div class="sv-muted">'+f.t.pax+' guests · '+(isQ?(f.d.fixed!=null?'fixed '+f.d.fixed+' per table':'1 per '+f.d.per+' guests')+' → <b>'+rule+'</b>':'pan holds '+f.d.pan+' → <b>'+rule+' pans</b>')+'</div>'+
   '<div class="sv-row"><span class="sv-step"><button onclick="svcNb(-1)" aria-label="Less">−</button><span id="sv-nbv">'+cur+'</span><button onclick="svcNb(1)" aria-label="More">+</button></span>'+
   '<button class="sv-btn" onclick="svcSaveNum(\''+svcJs(k)+'\','+rule+')">Save</button>'+
   '<button class="sv-btn ghost" onclick="svcSaveNum(\''+svcJs(k)+'\','+rule+',true)">Back to '+rule+'</button></div>');
}
function svcNb(d){ var e=document.getElementById('sv-nbv'); e.textContent=Math.max(0,Number(e.textContent)+d); }
function svcSaveNum(k,rule,reset){ var v=Number(document.getElementById('sv-nbv').textContent);
  if(reset || v===rule) delete svc.plan.ovr[k]; else svc.plan.ovr[k]=v; svcCloseSheet(); svcChanged(); svcRender(); }

// ── TOTALS ───────────────────────────────────────────────────────────────
function svcTotalsData(){
  var rows=[], idx={};
  svc.plan.tables.forEach(function(t){ svcMenuOf(t).courses.forEach(function(c){ c.dishes.forEach(function(d){
    var key=c.name+'|'+d.name+(d.tag?' ('+d.tag+')':'');
    if(!idx[key]){ idx[key]={course:c.name,name:d.name,tag:d.tag,q:0,p:0,hasP:false,sent:0,tables:0,keys:[]}; rows.push(idx[key]); }
    var r=idx[key], q=svcQty(t,d); r.q+=q; r.tables++; r.keys.push(t.id+'|'+d.name); var pn=svcPans(t,d); if(pn!=null){r.p+=pn;r.hasP=true;} if(svcIsSent(t,d)) r.sent+=q; }); }); });
  return rows;
}
function svcTotalsHTML(){
  var rows=svcTotalsData(), extra=svc.plan.columns.filter(function(c){return !c.core&&!c.rule&&c.type==='number'&&c.show;});
  var h='<div class="sv-card"><div class="sv-ch"><h2>Production</h2><span class="sv-muted">All tables · updates as you change guests or numbers</span></div><div class="sv-scroll"><table class="sv-tot"><tr><th>Dish</th><th>Portions</th><th>Pans</th>'+extra.map(function(c){return '<th>'+svcEsc(c.label)+'</th>';}).join('')+'<th>Sent</th><th style="width:140px"></th></tr>';
  var last='';
  if(!rows.length) h+='<tr><td colspan="5" class="sv-muted">No dishes yet.</td></tr>';
  rows.forEach(function(r){
    if(r.course!==last){ h+='<tr class="cg"><td colspan="'+(5+extra.length)+'">'+svcEsc(r.course)+'</td></tr>'; last=r.course; }
    var ex=extra.map(function(c){ var s=0; r.keys.forEach(function(k){ var m=svc.marks[k+'|'+c.id]; var v=m?Number(m.v):0; if(v) s+=v; }); return '<td>'+(s||'–')+'</td>'; }).join('');
    h+='<tr><td>'+svcEsc(r.name)+(r.tag?'<span class="sv-dtag">'+svcEsc(r.tag)+'</span>':'')+' <span class="sv-muted">· '+r.tables+' table'+(r.tables===1?'':'s')+'</span></td><td class="big">'+r.q+'</td><td>'+(r.hasP?'<span class="sv-panv">'+r.p+'</span>':'–')+'</td>'+ex+'<td>'+r.sent+' / '+r.q+'</td><td><div class="sv-bar"><i style="width:'+(r.q?Math.round(r.sent/r.q*100):0)+'%"></i></div></td></tr>';
  });
  var pT=rows.reduce(function(a,r){return a+r.p;},0);
  h+='</table></div>'+(pT?'<div style="margin-top:12px;font-size:14px"><b>Copper pans needed at once:</b> '+pT+' <span class="sv-muted">(if every course went out together — per course: '+svcCourseP(rows)+')</span></div>':'')+'</div>';
  return h;
}
function svcCourseP(rows){ var o={},ord=[]; rows.forEach(function(r){ if(!(r.course in o)){o[r.course]=0;ord.push(r.course);} o[r.course]+=r.p; }); return ord.filter(function(c){return o[c];}).map(function(c){return svcEsc(c)+' '+o[c];}).join(' · '); }

// ── PRINT ────────────────────────────────────────────────────────────────
function svcPrintTabHTML(){
  return '<div class="sv-card"><div class="sv-ch"><h2>Print</h2><div class="sv-btns">'+
    ['A3','A4'].map(function(s){return '<button class="sv-pill'+(svc.pv===s?' on':'')+'" onclick="svc.pv=\''+s+'\';svcRender()">'+s+' landscape</button>';}).join('')+
    '<button class="sv-btn" onclick="svcPrint()">Print / save PDF</button></div></div><div class="sv-muted" style="margin-bottom:10px">Black and white. One page: the layout sizes itself to the number of tables. Allergies print in a black band at the top of the table.</div>'+
    '<div class="sv-pvw" id="sv-pvw"><div class="sv-paper" id="sv-paper">'+svcPrintHTML()+'</div></div></div>';
}
function svcPageMM(){ return svc.pv==='A3'?[420,297]:[297,210]; }
function svcPrintHTML(){
  var p=svc.plan, n=p.tables.length, mm=svcPageMM(), colsN=Math.max(1,Math.min(n,5,Math.max(3,Math.ceil(n/2))));
  var tp=p.tables.reduce(function(a,t){return a+Number(t.pax||0);},0), cs=svcCols();
  var z=svc.pv==='A4'?.72:1;
  var h='<div class="ps" style="width:'+(mm[0]/z)+'mm;min-height:'+(mm[1]/z)+'mm;'+(z!==1?'zoom:'+z:'')+'">'+
    '<div class="ps-h"><div><div class="t">KITCHEN SERVICE SHEET</div><div class="s"><b>'+svcEsc(svc.name)+'</b> · '+svcEsc(svcFmtDate(svc.date))+' · '+n+' TABLES · '+tp+' GUESTS</div></div>'+
    '<div class="ps-f"><div>DATE<span>'+svcEsc(svcFmtDate(svc.date))+'</span></div><div>SERVICE<span>'+svcEsc(p.service)+'</span></div><div>CHEF AT PASS<span>'+svcEsc(p.chef)+'</span></div></div></div>';
  var sv=svcNotesFor('service').concat(p.notes.filter(function(x){return x.unplaced;}));
  if(sv.length) h+='<div class="ps-svc">'+sv.map(function(x){return (x.kind==='Allergy'?'⚠ ALLERGY: ':svcEsc(x.kind).toUpperCase()+': ')+svcEsc(x.text);}).join(' &nbsp;|&nbsp; ')+'</div>';
  h+='<div class="ps-grid" style="grid-template-columns:repeat('+colsN+',1fr)">';
  p.tables.forEach(function(t){
    var m=svcMenuOf(t);
    h+='<div class="pc'+(t.vip?' vip':'')+'"><div class="pc-h"><span class="p">'+t.pax+'</span><span style="font-size:7pt;font-weight:700">PAX</span>'+(t.vip?'<span class="vipb">VIP</span>':'')+'<span class="tn">TABLE Nº <i>'+svcEsc(t.label)+'</i></span></div>';
    svcNotesFor(t.id).forEach(function(x){ h+= x.kind==='Allergy' ? '<div class="pc-a">⚠ ALLERGY: '+svcEsc(x.text)+'</div>' : '<div class="pc-n"><b>'+svcEsc(x.kind)+':</b> '+svcEsc(x.text)+'</div>'; });
    h+='<table><tr><th>DISH</th>'+cs.map(function(c){return '<th>'+svcEsc(c.label).toUpperCase()+'</th>';}).join('')+'</tr>';
    m.courses.forEach(function(c){
      h+='<tr class="g"><td colspan="'+(cs.length+1)+'">'+svcEsc(c.name).toUpperCase()+'</td></tr>';
      c.dishes.forEach(function(d){
        h+='<tr><td>'+svcEsc(d.name)+(d.tag?'<span class="lg">'+svcEsc(d.tag)+'</span>':'')+'</td>'+cs.map(function(col){
          if(col.core) return '<td class="q">'+svcQty(t,d)+'</td>';
          if(col.rule==='pans'){ var pn=svcPans(t,d); return '<td>'+(pn==null?'–':'<span class="pn">'+pn+'</span>')+'</td>'; }
          if(col.type==='tick') return '<td><span class="bx"></span></td>';
          var mk=svc.marks[t.id+'|'+d.name+'|'+col.id]; return '<td>'+svcEsc(mk&&mk.v!=null?mk.v:'')+'</td>';
        }).join('')+'</tr>';
      });
    });
    h+='</table></div>';
  });
  h+='</div><div class="ps-tot"><b>TOTALS</b>'+svcTotalsData().map(function(r){return '<span>'+svcEsc(r.name)+(r.tag?' ('+svcEsc(r.tag)+')':'')+' <b>'+r.q+'</b>'+(r.hasP?' · '+r.p+' pans':'')+'</span>';}).join('')+'</div></div>';
  return h;
}
function svcFitPreview(){
  var w=document.getElementById('sv-pvw'), p=document.getElementById('sv-paper'); if(!w||!p) return;
  var inner=p.firstChild; inner.style.transform=''; var r=inner.getBoundingClientRect(), pw=r.width, ph=r.height, s=Math.min(1,(w.clientWidth-40)/pw);
  inner.style.transformOrigin='top left'; inner.style.transform='scale('+s+')';
  p.style.width=(pw*s)+'px'; p.style.height=(ph*s)+'px';
}
window.addEventListener('resize', function(){ if(svc.view==='sheet' && svc.tab==='print') svcFitPreview(); });
function svcPrint(){
  var html='<!DOCTYPE html><html><head><meta charset="utf-8"><title>Service sheet — '+svcEsc(svc.name)+'</title><style>@page{size:'+svc.pv+' landscape;margin:0}body{margin:0}'+SVC_PRINT_CSS+
    '.pbtn{position:fixed;top:10px;right:10px}@media print{.pbtn{display:none}}</style></head><body>'+
    '<div class="pbtn"><button onclick="window.print()" style="background:#400207;color:#E8D9C7;border:none;border-radius:8px;padding:10px 18px;font-size:14px;cursor:pointer">Print</button></div>'+
    svcPrintHTML()+'</body></html>';
  var w=window.open('','_blank'); if(!w){ kToast('Allow pop-ups to print the sheet.', true); return; }
  w.document.write(html); w.document.close(); setTimeout(function(){ try{ w.print(); }catch(e){} }, 400);
}

// ── panel + small helpers (no browser pop-ups) ───────────────────────────
function svcSheet(html){ var l=document.getElementById('sv-layer'); if(!l) return; l.innerHTML='<div class="sv-scrim" onclick="if(event.target===this)svcCloseSheet()"><div class="sv-panel" role="dialog">'+html+'</div></div>'; }
function svcCloseSheet(){ var l=document.getElementById('sv-layer'); if(l) l.innerHTML=''; }
function svcOptOn(el){ if(el.type==='radio') document.querySelectorAll('input[name="'+el.name+'"]').forEach(function(r){ r.closest('.sv-opt').classList.toggle('on',r.checked); }); else el.closest('.sv-opt').classList.toggle('on',el.checked); }
// the list screen has no #sv-layer of its own: give it one for the import panel
var _svcListHTML = svcListHTML; svcListHTML = function(){ return _svcListHTML()+'<div id="sv-layer"></div>'; };

// ══ CSS ══════════════════════════════════════════════════════════════════
var SVC_PRINT_CSS = [
'.ps{font-family:Arial,Helvetica,sans-serif;color:#000;background:#fff;padding:8mm;box-sizing:border-box}',
'.ps *{box-sizing:border-box}',
'.ps-h{display:flex;align-items:flex-end;gap:16px;border-bottom:2px solid #000;padding-bottom:3mm;margin-bottom:3mm}',
'.ps-h .t{font-size:20pt;font-weight:700;letter-spacing:1px}.ps-h .s{font-size:9pt}',
'.ps-f{margin-left:auto;display:flex;gap:10mm;font-size:8pt;font-weight:700;letter-spacing:1px}',
'.ps-f span{display:inline-block;min-width:32mm;border-bottom:1px solid #000;margin-left:2mm;font-weight:400}',
'.ps-svc{border:2px solid #000;padding:2mm 3mm;margin-bottom:3mm;font-size:9pt;font-weight:700}',
'.ps-grid{display:grid;gap:3mm}',
'.pc{border:1.5px solid #000;break-inside:avoid}.pc.vip{border-width:3px}',
'.pc-h{display:flex;align-items:center;gap:2mm;padding:1.5mm 2mm;border-bottom:1.5px solid #000}',
'.pc-h .p{font-size:17pt;font-weight:700}',
'.pc-h .tn{margin-left:auto;font-size:7pt;font-weight:700;display:flex;align-items:center;gap:1.5mm}',
'.pc-h .tn i{display:inline-block;min-width:14mm;height:7mm;border:1.5px solid #000;font-style:normal;text-align:center;font-size:12pt;line-height:6.5mm}',
'.pc-h .vipb{border:1.5px solid #000;font-weight:700;font-size:8pt;padding:0 1.5mm}',
'.pc-a{border-bottom:1.5px solid #000;padding:1mm 2mm;font-size:8pt;font-weight:700;background:#000;color:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}',
'.pc-n{border-bottom:1px solid #000;padding:.8mm 2mm;font-size:7.5pt}',
'.pc table{width:100%;border-collapse:collapse}',
'.pc th{font-size:6pt;letter-spacing:.5px;text-align:center;border-bottom:1px solid #000;padding:.6mm}',
'.pc th:first-child{text-align:left;padding-left:2mm}',
'.pc td{font-size:8.5pt;border-bottom:.5px solid #999;padding:.4mm 1mm;text-align:center;height:5.4mm}',
'.pc td:first-child{text-align:left;padding-left:2mm}.pc td.q{font-weight:700;font-size:11pt}',
'.pc tr.g td{font-size:6.5pt;font-weight:700;letter-spacing:1px;border-bottom:1px solid #000;height:auto}',
'.pc .bx{display:inline-block;width:4.6mm;height:4.6mm;border:1.5px solid #000;vertical-align:middle}',
'.pc .pn{display:inline-block;min-width:5mm;border:1.2px solid #000;border-radius:2mm;font-weight:700}',
'.pc .lg{font-size:5.5pt;border:1px solid #000;padding:0 .8mm;margin-left:1mm;font-weight:700}',
'.ps-tot{margin-top:3mm;border:1.5px solid #000;padding:1.5mm 2mm;font-size:8pt;display:flex;flex-wrap:wrap;gap:1mm 5mm}.ps-tot b{font-size:9.5pt}'
].join('');

function svcInjectCss(){
  if(document.getElementById('svc-css')) return;
  var V='#servicesheet-view ';
  var css=[
  V+'{--v:#410207;--vl:#7a1218;--sb:#e1d3c2;--sbl:#ede5d8;--sbd:#cfc0ad;--ol:#4b5128;--oro:#ba9b02;--ink:#2a1a10;--cr:#f5ede0;--red:#b00020;background:#ede5d8;color:var(--ink);font-family:"DM Sans",system-ui,sans-serif;font-size:15px;min-height:100vh;padding-bottom:70px}',
  V+'*{box-sizing:border-box}',
  V+'button,'+V+'input,'+V+'select{font-family:inherit;font-size:inherit;color:inherit}',V+'button{cursor:pointer}',
  V+'.sv-wait{padding:40px;text-align:center;opacity:.65}',
  V+'.sv-top{background:var(--v);color:var(--cr);padding:14px 18px 0}',
  V+'.sv-hrow{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;max-width:1500px;margin:0 auto;padding-bottom:12px}',
  V+'.sv-back{background:transparent;border:0;color:var(--cr);opacity:.8;font-size:13px;padding:6px 0;min-height:36px}',
  V+'.sv-title{font-family:"Bodoni Moda",Didot,serif;font-size:26px;line-height:1.1}',
  V+'.sv-sub{font-size:13px;opacity:.85;margin-top:3px}',V+'.sv-saved{font-size:12px;opacity:.8}',
  V+'.sv-nav{display:flex;gap:4px;max-width:1500px;margin:0 auto;overflow-x:auto}',
  V+'.sv-nav button{background:transparent;border:0;color:var(--cr);opacity:.75;padding:12px 18px;min-height:46px;font-size:14px;letter-spacing:1.5px;text-transform:uppercase;border-bottom:3px solid transparent;white-space:nowrap}',
  V+'.sv-nav button.on{opacity:1;border-bottom-color:var(--oro);font-weight:700}',
  V+'.sv-main{max-width:1500px;margin:0 auto;padding:18px}',
  V+'.sv-card{background:var(--cr);border:1px solid var(--sbd);border-radius:12px;padding:16px 18px;margin-bottom:16px}',
  V+'.sv-ch{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;flex-wrap:wrap}',
  V+'.sv-ch h2{font-family:"Cormorant Garamond",Georgia,serif;font-size:24px;color:var(--v);margin:0;font-weight:600}',
  V+'.sv-btns{display:flex;gap:8px;flex-wrap:wrap}',
  V+'.sv-btn{background:var(--v);color:var(--cr);border:0;border-radius:8px;padding:10px 16px;min-height:44px;font-size:14px;font-weight:500}',
  V+'.sv-btn.ghost{background:transparent;color:var(--v);border:1.5px solid var(--v)}',V+'.sv-btn.sm{min-height:38px;padding:6px 12px;font-size:13px}',V+'.sv-btn:active{opacity:.8}',
  V+'.sv-lnk{background:transparent;border:0;color:#8a6a4f;font-size:12px;text-decoration:underline;min-height:36px}',
  V+'.sv-muted{color:#6B5A48;font-size:13px}',
  V+'.sv-err{background:#FBE9E7;border:1px solid #f3c6bf;color:#8A2A1A;border-radius:8px;padding:8px 11px;margin:8px 0;font-size:13.5px}',
  V+'.sv-f{border:1.5px solid #B9A48A;border-radius:8px;background:#fff;padding:8px 10px;min-height:44px;font-size:16px}',
  V+'.sv-num{width:72px;text-align:center}',
  V+'.sv-grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}',
  V+'.sv-l{display:block;font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:var(--vl);margin-bottom:4px;font-weight:700}',
  V+'.sv-lrow{display:flex;align-items:center;gap:8px;border-bottom:1px solid var(--sbd);padding:6px 0}',
  V+'.sv-lopen{flex:1;text-align:left;background:transparent;border:0;padding:8px 0;min-height:48px;display:flex;flex-direction:column;gap:2px;font-size:16px}',
  V+'.sv-lmid{flex:1}',
  V+'.sv-trow{display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--sbd);background:#fffaf2;border-radius:10px;margin-bottom:6px;flex-wrap:wrap;touch-action:pan-y;user-select:none}',
  V+'.sv-trow.drag{opacity:.55;outline:2px dashed var(--v)}',
  V+'.sv-grip{font-size:20px;color:#9a8670;cursor:grab;padding:0 4px}',
  V+'.sv-step{display:inline-flex;align-items:center;border:1.5px solid #B9A48A;border-radius:8px;overflow:hidden;background:#fff}',
  V+'.sv-step button{border:0;background:var(--sbl);width:44px;min-height:44px;font-size:18px}',
  V+'.sv-step span{width:46px;text-align:center;font-weight:700;font-size:17px}',
  V+'.sv-pill{display:inline-flex;align-items:center;gap:6px;border:1.5px solid var(--sbd);border-radius:20px;padding:6px 12px;min-height:42px;background:#fff;font-size:13px}',
  V+'.sv-pill.on{background:var(--v);color:var(--cr);border-color:var(--v)}',
  V+'.sv-x{background:transparent;border:0;color:#8a6a4f;font-size:20px;width:44px;min-height:44px}',
  V+'.sv-menu{border:1px solid var(--sbd);border-radius:10px;background:#fffaf2;margin-bottom:12px}',
  V+'.sv-menu-h{display:flex;gap:10px;align-items:center;padding:10px 12px;border-bottom:1px solid var(--sbd);flex-wrap:wrap}',
  V+'.sv-course{padding:8px 12px;border-bottom:1px dashed var(--sbd)}',
  V+'.sv-course-h{display:flex;gap:8px;align-items:center;margin-bottom:6px}',
  V+'.sv-course-h input{font-size:12px;letter-spacing:1.5px;text-transform:uppercase;font-weight:700;color:var(--vl);border:0;border-bottom:1px dashed #cdbba4;background:transparent;min-height:36px;padding:2px 0;width:200px}',
  V+'.sv-drow{display:grid;grid-template-columns:minmax(140px,1.4fr) auto auto minmax(80px,.6fr) 44px;gap:8px;align-items:center;padding:4px 0}',
  V+'.sv-drow .sv-f{min-height:42px;padding:6px 8px}',
  V+'.sv-rule{font-size:13px;color:#5b4a3a;display:flex;align-items:center;gap:6px;white-space:nowrap}',V+'.sv-rule .sv-num{width:62px}',
  '@media(max-width:700px){'+V+'.sv-drow{grid-template-columns:1fr 1fr}'+V+'.sv-dname{grid-column:1/-1}}',
  V+'.sv-note{display:flex;gap:10px;align-items:center;padding:8px 10px;border-radius:8px;margin-bottom:6px;background:#fff;border:1px solid var(--sbd);flex-wrap:wrap}',
  V+'.sv-note.allergy{border:2px solid var(--red);background:#FFF0F0}',V+'.sv-note.unplaced{border-style:dashed}',
  V+'.sv-tag{font-size:10.5px;letter-spacing:1.2px;text-transform:uppercase;font-weight:700;padding:3px 8px;border-radius:12px;background:var(--sb);color:var(--v)}',
  V+'.sv-tag.red{background:var(--red);color:#fff}',V+'.sv-tag.gold{background:#FFF4D6;color:#5A3A00;border:1px solid #C9A227}',
  V+'.sv-toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:14px}',
  V+'.sv-prog{flex:1;min-width:200px;text-align:right;font-size:13px;color:#5b4a3a}',
  V+'.sv-bar{height:8px;background:var(--sb);border-radius:4px;overflow:hidden;min-width:80px;margin-top:4px}',V+'.sv-bar i{display:block;height:100%;background:var(--ol)}',
  V+'.sv-sgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:14px}',
  V+'.sv-tc{background:#fff;border:1.5px solid var(--sbd);border-radius:12px;overflow:hidden}',V+'.sv-tc.vip{border-color:var(--v)}',V+'.sv-tc.done{opacity:.6}',
  V+'.sv-tc-h{display:flex;align-items:center;gap:10px;padding:10px 12px;background:var(--sbl);border-bottom:2px solid var(--v)}',
  V+'.sv-tc.vip .sv-tc-h{background:var(--v);color:var(--cr)}',
  V+'.sv-tmenu{color:#6B5A48;font-size:13px}',V+'.sv-tc.vip .sv-tmenu{color:var(--cr)}',
  V+'.sv-pax{font-family:"Bodoni Moda",Didot,serif;font-size:30px;line-height:1}',V+'.sv-pax small{font-family:"DM Sans",sans-serif;font-size:11px;letter-spacing:1px;margin-left:3px}',
  V+'.sv-tno{margin-left:auto;font-size:11px;letter-spacing:1.5px;text-transform:uppercase;text-align:right}',
  V+'.sv-tno b{display:block;font-family:"Bodoni Moda",Didot,serif;font-size:22px;letter-spacing:0;text-transform:none}',
  V+'.sv-alg{background:var(--red);color:#fff;font-weight:700;font-size:13.5px;padding:7px 12px;line-height:1.35}',
  V+'.sv-alg span{font-size:10.5px;letter-spacing:1.5px;border:1.5px solid #fff;border-radius:4px;padding:1px 5px;margin-right:6px}',
  V+'.sv-req{background:#FFF4D6;color:#5A3A00;font-size:13px;padding:6px 12px;border-bottom:1px solid #E4C98A}',
  V+'table.sv-st{width:100%;border-collapse:collapse}',
  V+'.sv-st th{font-size:10px;letter-spacing:1.2px;text-transform:uppercase;color:#6B5A48;text-align:center;padding:5px 4px;border-bottom:1px solid var(--sbd);font-weight:700}',
  V+'.sv-st th:first-child{text-align:left;padding-left:12px}',
  V+'.sv-st td{border-bottom:1px solid #eee3d3;padding:2px 4px;text-align:center;font-size:14.5px}',
  V+'.sv-st td:first-child{text-align:left;padding-left:12px}',
  V+'.sv-st tr.cg td{background:#F3E9DA;font-size:10px;letter-spacing:1.5px;text-transform:uppercase;font-weight:700;color:var(--vl);padding:4px 12px;text-align:left}',
  V+'.sv-st tr.sent td:first-child{text-decoration:line-through;color:#8a7a68}',
  V+'.sv-q{border:0;background:transparent;font-family:"Bodoni Moda",Didot,serif;font-size:21px;font-weight:500;min-width:44px;min-height:42px;color:var(--ink)}',
  V+'.sv-q.ovr{color:var(--v);text-decoration:underline dotted}',
  V+'.sv-q .was{display:block;font-family:"DM Sans",sans-serif;font-size:9.5px;color:#8a6a4f;line-height:1}',
  V+'.sv-panv{display:inline-block;min-width:28px;border:1.5px solid var(--v);border-radius:6px;padding:0 6px;font-weight:700;color:var(--v)}',
  V+'.sv-tick{width:44px;height:42px;border:2px solid var(--ink);border-radius:6px;background:#fff;font-size:22px;line-height:1;display:inline-flex;align-items:center;justify-content:center;padding:0}',
  V+'.sv-tick.on{background:var(--ol);border-color:var(--ol);color:#fff}',
  V+'.sv-tick-t{display:block;font-size:9.5px;color:#4b5128}',
  V+'.sv-dtag{font-size:9px;letter-spacing:.8px;font-weight:700;background:var(--v);color:var(--cr);border-radius:3px;padding:1px 4px;margin-left:5px;vertical-align:middle}',
  V+'.sv-dalg{display:block;font-size:10.5px;color:#8a6a4f}',
  V+'.sv-cell{width:100%;border:0;border-bottom:1px dashed #cdbba4;background:transparent;min-height:40px;text-align:center;font-size:16px}',
  V+'.sv-undo{position:sticky;bottom:60px;background:var(--ink);color:var(--cr);padding:10px 16px;border-radius:10px;display:flex;align-items:center;gap:12px;margin-top:14px;font-size:14px;z-index:5}',
  V+'.sv-undo button{margin-left:auto;background:var(--cr);color:var(--ink);border:0;border-radius:8px;min-height:44px;padding:6px 14px;font-weight:700}',
  V+'.sv-scroll{overflow-x:auto}',
  V+'table.sv-tot{width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden}',
  V+'.sv-tot th,'+V+'.sv-tot td{padding:10px 12px;border-bottom:1px solid var(--sbd);text-align:right}',
  V+'.sv-tot th{font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:var(--vl);background:var(--sbl)}',
  V+'.sv-tot th:first-child,'+V+'.sv-tot td:first-child{text-align:left}',
  V+'.sv-tot tr.cg td{background:#F3E9DA;font-size:11px;letter-spacing:1.5px;text-transform:uppercase;font-weight:700;color:var(--vl)}',
  V+'.sv-tot td.big{font-family:"Bodoni Moda",Didot,serif;font-size:22px}',
  V+'.sv-scrim{position:fixed;inset:0;background:rgba(42,26,16,.45);display:flex;align-items:flex-end;justify-content:center;z-index:9000}',
  V+'.sv-panel{background:var(--cr);width:100%;max-width:560px;border-radius:16px 16px 0 0;padding:18px 18px 22px;max-height:88vh;overflow:auto}',
  '@media(min-width:700px){'+V+'.sv-scrim{align-items:center}'+V+'.sv-panel{border-radius:16px}}',
  V+'.sv-panel h3{font-family:"Cormorant Garamond",Georgia,serif;font-size:24px;color:var(--v);margin:0 0 4px}',
  V+'.sv-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:12px}',
  V+'.sv-opt{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1.5px solid var(--sbd);border-radius:10px;background:#fff;margin-top:8px;cursor:pointer}',
  V+'.sv-opt.on{border-color:var(--v);background:#fffaf2}',V+'.sv-opt input{width:20px;height:20px;margin-top:2px;accent-color:var(--v)}',
  V+'.sv-banner{background:#FAEEDA;border:1px solid #E4C98A;color:#5A3A00;border-radius:10px;padding:10px 14px;display:flex;align-items:center;gap:12px;margin-bottom:14px;flex-wrap:wrap}',
  V+'.sv-banner .sv-btn{margin-left:auto}',
  V+'details.sv-more summary{cursor:pointer;color:var(--vl);font-size:13px;min-height:40px;display:flex;align-items:center}',
  V+'.sv-pvw{background:#888;padding:20px;border-radius:10px;overflow:hidden}',
  V+'.sv-paper{background:#fff;margin:0 auto;box-shadow:0 4px 18px rgba(0,0,0,.35);overflow:hidden}'
  ].join('\n') + SVC_PRINT_CSS.replace(/(^|\})\s*\.(ps|pc)/g, '$1'+V+'.$2');
  var s=document.createElement('style'); s.id='svc-css'; s.textContent=css; document.head.appendChild(s);
}
