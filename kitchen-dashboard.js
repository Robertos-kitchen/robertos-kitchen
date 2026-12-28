// Dashboard blocks (28 Dec 2026) - Francesco: "Needs you now", who is in, events coming up and
// what has been done today, added to the Dashboard that was already there.
// READ ONLY: nothing here writes. Every figure comes from the module that owns it, and a read
// that fails shows a dash and the reason, never 0.
// renderDashboard() repaints on every prep tap, so these blocks keep their own answers (KD.src)
// and refresh on their own clock instead of asking again on each repaint.
var KD = { src:{}, open:{}, timer:null };
var KD_TTL = { team:120000, book:300000, maint:300000, events:900000, done:120000, cost:900000 };

function kdMins(t){ var m=String(t==null?'':t).match(/(\d{1,2}):(\d{2})/); return m ? (+m[1])*60+(+m[2]) : null; }
// Minutes since the start of the SERVICE date: 01:00 after a dinner is 1500, not 60.
function kdNow(){ return Math.floor((Date.now()-Date.parse(TODAY+'T00:00:00+04:00'))/60000); }
function kdShift(day,n){ return formatDate(addDays(new Date(day+'T12:00:00'),n)); }
function kdDay(day){ return new Date(String(day).slice(0,10)+'T12:00:00').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'}); }
function kdClock(iso){ return new Date(iso).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Dubai'}); }
function kdOk(r){ if(r.error) throw new Error(r.error.message||'read failed'); return r.data||[]; }
function kdFetch(url,opt){
  var c=new AbortController(), t=setTimeout(function(){ c.abort(); },20000);
  opt=opt||{}; opt.signal=c.signal; opt.cache='no-store';
  return fetch(url,opt).then(function(r){ if(!r.ok) throw new Error('HTTP '+r.status); return r.json(); })
    .finally(function(){ clearTimeout(t); });
}

var KD_READ = {
  // Same clock rules as the FOH dashboard, so the two apps never disagree on who is in.
  team: async function(){
    var a=await Promise.all([
      sb.from('staff').select('id,name,emp_id,station_key,in_schedule').eq('active',true),
      sb.from('roster').select('staff_id,shift_start,station_override').eq('work_date',TODAY).eq('status','working'),
      sb.from('sched_sections').select('section_key,label,sort_order').order('sort_order'),
      sb.from('attendance').select('synced_at').not('synced_at','is',null).order('synced_at',{ascending:false}).limit(1)
    ]);
    var staff={}, ids=[], att={}, sec={}, now=kdNow();
    kdOk(a[0]).forEach(function(s){ if(s.in_schedule!==false){ staff[s.id]=s; if(s.emp_id) ids.push(s.emp_id); } });
    if(ids.length) kdOk(await sb.from('attendance').select('emp_id,first_in,punches').eq('att_date',TODAY).in('emp_id',ids).limit(1000))
      .forEach(function(x){ att[x.emp_id]=x; });
    var seen=kdOk(a[3])[0], seenAt=seen?Date.parse(seen.synced_at):0, midnight=Date.parse(TODAY+'T00:00:00+04:00');
    var out={ total:0, inn:0, waiting:0, later:0, late:[], sections:[], seenAt:seenAt };
    kdOk(a[1]).forEach(function(r){
      var s=staff[r.staff_id]; if(!s) return;
      var k=r.station_override||s.station_key||'other', g=sec[k]||(sec[k]={ label:k, total:0, inn:0 });
      out.total++; g.total++;
      var x=s.emp_id?att[s.emp_id]:null;
      // A punch before 05:00 is last night's clock-out, not an arrival.
      if(x && ((x.punches&&x.punches.length)?x.punches:[x.first_in]).some(function(p){ var m=kdMins(p); return m!=null&&m>=300; })){ out.inn++; g.inn++; return; }
      var st=kdMins(r.shift_start);
      if(st==null || now<=st+15){ out.later++; return; }
      // The clock sends its punches in batches: "not clocked in" only once it has
      // reported after this person was due.
      if(seenAt<midnight+(st+15)*60000){ out.waiting++; return; }
      out.late.push({ name:s.name, k:k, start:String(r.shift_start).slice(0,5) });
    });
    kdOk(a[2]).forEach(function(s){ if(sec[s.section_key]) sec[s.section_key].label=s.label; });
    out.late.forEach(function(l){ l.section=sec[l.k].label; });
    out.late.sort(function(p,q){ return p.start<q.start?-1:1; });
    var order=kdOk(a[2]).map(function(s){ return s.section_key; });
    out.sections=Object.keys(sec).sort(function(p,q){ var i=order.indexOf(p), j=order.indexOf(q); return (i<0?99:i)-(j<0?99:j); }).map(function(k){ return sec[k]; });
    return out;
  },
  // The booking feed carries guest names. This is a wall screen: only time, party, table and
  // the food need are kept; the name and the note are dropped here and never stored or drawn.
  book: async function(){
    var d=await kdFetch(SUPABASE_URL+'/functions/v1/sevenrooms-sync?daysheet='+TODAY,{ method:'POST',
      headers:{ 'Content-Type':'application/json', Authorization:'Bearer '+SUPABASE_KEY, 'x-proxy-secret':KITCHEN_PROXY_SECRET } });
    if(!d.ok || !Array.isArray(d.reservations)) throw new Error('no bookings');
    return d.reservations.map(function(r){
      var n=kdFoodNeeds(r.notes);
      return n && { time:r.time, pax:r.pax, tables:(r.tables||[]).join(', '), done:r.state==='completed', allergy:n.allergy, needs:n.needs };
    }).filter(Boolean).sort(function(a,b){ function k(t){ var m=kdMins(t)||0; return m<360?m+1440:m; } return k(a.time)-k(b.time); });
  },
  maint: async function(){
    var s=await kdFetch(SUPABASE_URL+'/rest/v1/rpc/maint_summary',{ headers:{ apikey:SUPABASE_KEY, Authorization:'Bearer '+SUPABASE_KEY } });
    if(!s || s.open==null) throw new Error('no count');
    return s;
  },
  events: async function(){
    var d=await kdFetch(FOH_EVENTS_URL,{ headers:{ 'x-proxy-secret':KITCHEN_PROXY_SECRET } });
    if(!d || d.error || !Array.isArray(d.events)) throw new Error('no events');
    var hl=Array.isArray(d.highlights)?d.highlights:[];
    var list=d.events.map(function(e){ return { d:String(e.date).slice(0,10), t:e.time_from, name:e.name, area:e.area, guests:e.guests, diet:!!e.dietary, bev:!!e.bev_only }; })
      .concat(hl.map(function(x){ return { d:String(x.date).slice(0,10), t:x.time_from, name:x.name||x.title||'Highlight', area:x.area, guests:x.guests }; }));
    list.sort(function(a,b){ return (a.d+(a.t||''))<(b.d+(b.t||''))?-1:1; });
    return { list:list.filter(function(e){ return e.d>=TODAY; }), hlFailed:d.highlights===null };
  },
  done: async function(){
    var ml=kdMarketDay(), a=await Promise.all([
      sb.from('chef_checks').select('status,updated_at').eq('service_date',TODAY).limit(1000),
      sb.from('order_quantities').select('updated_at').eq('week_start',ml.week).eq('weekday',ml.wd).limit(1000),
      sb.from('fish_display_sheet').select('updated_at').eq('biz_date',TODAY),
      sb.from('service_count_sheet').select('slot,updated_at').eq('biz_date',TODAY)
    ]);
    // Each line stands alone: one table that fails must not blank the other three.
    return { ml:ml, checks:a[0], market:a[1], fish:a[2], count:a[3] };
  },
  // Saved once a morning by the 09:00 Simphony task from the Food cost screen's own figures
  // (food-cost-days.sql). Worked out there, only shown here.
  cost: async function(){
    var y=kdShift(TODAY,-1);
    return { y:y, days:kdOk(await sb.from('food_cost_days').select('day,food_net,lunch_net,dinner_net,cost,lunch_cost,dinner_cost,uncosted_net,bread_missing')
      .lte('day',y).order('day',{ascending:false}).limit(7)) };
  }
};

// The team writes each day's Market List two evenings ahead (measured 14-28 Dec 2026); there is
// no Sunday order, so Friday's evening list is Monday's.
function kdMarketDay(){
  var d=kdShift(TODAY,2), wd=new Date(d+'T12:00:00').getDay();
  if(wd===0){ d=kdShift(d,1); wd=1; }
  return { day:d, wd:wd, week:kdShift(d,1-wd) };
}

var KD_NEEDS=[[/gluten[- ]?free|\bgluten\b|coeliac|celiac/i,'Gluten free'],[/\bvegan\b/i,'Vegan'],[/\bvegetarian\b/i,'Vegetarian'],
  [/lactose|dairy[- ]?free/i,'No dairy'],[/\bhalal\b/i,'Halal'],[/alcohol[- ]?free|no alcohol|non[- ]?alcoholic/i,'No alcohol']];
var KD_ALLERGENS=/\b(sea ?food|tree nuts?|nuts?|peanuts?|shell ?fish|crustaceans?|prawns?|shrimps?|fish|sesame|eggs?|milk|dairy|lactose|soya?|gluten|wheat|mustard|celery|molluscs?|sulphites?|garlic|onions?|mushrooms?|strawberr(?:y|ies)|kiwi|tomato(?:es)?)\b/ig;
function kdFoodNeeds(note){
  var raw=String(note||'').replace(/\b(no|without)\s+(known\s+)?(food\s+)?(allerg\w*|intoleran\w*)|\bnot\s+allergic\b/ig,' ');
  var needs=[], allergy=/allerg\w*|intoleran\w*|anaphyla\w*/i.test(raw);
  if(allergy){
    var found={};
    raw.split(/[·.;\n]/).forEach(function(s){ if(/allerg|intoleran|anaphyla/i.test(s)) (s.match(KD_ALLERGENS)||[]).forEach(function(w){ found[w.toLowerCase()]=1; }); });
    var f=Object.keys(found);
    needs.push(f.length?'Allergy: '+f.join(', '):'Allergy: ask FOH which');
  }
  // "no nuts please" and "nut-free" are the same warning without the word allergy.
  var no={}, w='('+KD_ALLERGENS.source.slice(3,-3)+')', m, re=new RegExp('\\b(?:no|without|avoid)\\s+(?:any\\s+)?'+w+'\\b|\\b'+w+'[- ]free\\b','ig');
  while((m=re.exec(raw))){ var x=(m[1]||m[2]).toLowerCase(); if(!/gluten|dairy|lactose/.test(x)||m[1]) no[x]=1; }
  if(Object.keys(no).length) needs.push('No '+Object.keys(no).join(', '));
  KD_NEEDS.forEach(function(n){ if(n[0].test(raw)) needs.push(n[1]); });
  return needs.length?{ allergy:allergy, needs:needs }:null;
}

function kdVisible(){ var v=document.getElementById('dashboard-view'); return !!v && v.style.display!=='none' && !document.hidden; }
function kdRefresh(){
  if(!KD.timer) KD.timer=setInterval(function(){ if(kdVisible()) kdRefresh(); },60000);
  if(!kdVisible()) return;
  Object.keys(KD_READ).forEach(function(k){
    var s=KD.src[k]||(KD.src[k]={ at:0 });
    if(s.busy || Date.now()-s.at<(s.err?55000:KD_TTL[k])) return;
    s.busy=true;
    var late=new Promise(function(_,no){ setTimeout(function(){ no(new Error('timeout')); },30000); });
    Promise.race([KD_READ[k](),late]).then(function(d){ s.data=d; s.err=null; },function(e){ s.data=null; s.err=e; console.warn('[dashboard] '+k,e); })
      .then(function(){ s.busy=false; s.at=Date.now(); kdPaint(); });
  });
  kdPaint();
}
function kdPaint(){
  [['kd-cost',kdCostCard],['kd-team',kdTeamCard],['kd-now',kdNowHtml],['kd-more',kdMoreHtml]].forEach(function(p){
    var el=document.getElementById(p[0]); if(!el) return;
    var h=p[1](); if(el.__kd!==h){ el.__kd=h; el.innerHTML=h; }
  });
}
function kdToggle(k){ KD.open[k]=!KD.open[k]; kdPaint(); }
// 'wait' until the first answer, 'fail' when the last read failed, else the data.
function kdGet(k){ var s=KD.src[k]; return !s||(!s.data&&!s.err)?'wait':s.err?'fail':s.data; }

function kdTeamCard(){
  var t=kdGet('team'), num='—', sub='';
  if(t==='wait') num='…';
  else if(t==='fail') sub='Could not read the roster or the clock';
  else if(!t.total) sub='No roster for today';
  else {
    num=t.inn+' <span class="kd-of">of '+t.total+'</span>';
    sub=[t.late.length?t.late.length+' not clocked in':'', t.waiting?t.waiting+' waiting for the clock':'', t.later?t.later+' start later':''].filter(Boolean).join(' · ')||'Everyone is in';
  }
  return '<div class="ops-num">'+num+'</div><div class="ops-label">Team in</div>'+(sub?'<div class="kd-cardsub">'+sub+'</div>':'');
}

// Percentages only: this card is on the wall screens, so no sales or cost in AED.
function kdCostCard(){
  var c=kdGet('cost'), num='—', label='Food cost yesterday', sub=[];
  function pc(a,b){ return +b>0 ? (a/b*100).toFixed(1)+'%' : '—'; }
  function costed(d){ return 1-d.uncosted_net/d.food_net; }
  if(c==='wait') num='…';
  else if(c==='fail') sub.push('Could not be read');
  else if(!c.days.length) sub.push('No day saved yet');
  else {
    var d=c.days[0], from=kdShift(d.day,-6), s=0, k=0, n=0;
    num=pc(d.cost,d.food_net);
    if(d.day!==c.y){ label='Food cost '+kdDay(d.day); sub.push('<b class="kd-al">Yesterday is not in yet</b>'); }
    // Under 95% of sales with a recipe cost, the % reads lower than the truth.
    if(costed(d)<0.95) sub.push('<b class="kd-al">Incomplete: '+Math.floor(costed(d)*100)+'% of sales costed</b>');
    if(d.lunch_net!=null) sub.push([['Lunch',d.lunch_net,d.lunch_cost],['Dinner',d.dinner_net,d.dinner_cost]].map(function(x){ return +x[1]>0 ? x[0]+'&nbsp;'+pc(x[2],x[1]) : 'No '+x[0].toLowerCase()+' sales'; }).join(' · '));
    c.days.forEach(function(x){ if(x.day>=from && costed(x)>=0.95){ s+=+x.food_net; k+=+x.cost; n++; } });
    if(n>1) sub.push('7-day average '+pc(k,s)+(n<7?' ('+n+'&nbsp;complete&nbsp;days)':''));
    sub.push('From recipes'+(d.bread_missing?', bread not counted':''));
  }
  return '<div class="ops-num">'+num+'</div><div class="ops-label">'+label+'</div>'+(sub.length?'<div class="kd-cardsub">'+sub.join('<br>')+'</div>':'');
}

// One line of "Needs you now": tone, headline, detail rows and the module it opens.
function kdLine(k,tone,text,sub,rows,open,go){
  var has=rows&&rows.length, isOpen=has&&KD.open[k], id='kd-d-'+k;
  return '<div class="kd-line '+tone+'"><div class="kd-line-top">'+
    (has?'<button type="button" class="kd-main" aria-expanded="'+!!isOpen+'" aria-controls="'+id+'" onclick="kdToggle(\''+k+'\')">':'<div class="kd-main">')+
      '<span class="kd-text">'+text+(has?' <span class="kd-chev" aria-hidden="true">'+(isOpen?'▴':'▾')+'</span>':'')+'</span>'+(sub?'<span class="kd-sub">'+sub+'</span>':'')+
    (has?'</button>':'</div>')+
    '<button type="button" class="kd-go" onclick="'+go+'">'+open+'</button></div>'+
    (isOpen?'<ul class="kd-rows" id="'+id+'">'+rows.map(function(r){ return '<li>'+r+'</li>'; }).join('')+'</ul>':'')+'</div>';
}
function kdState(k,d,label,open,go){
  return d==='wait' ? kdLine(k,'idle',label+': checking…','',null,open,go) : kdLine(k,'fail',label+': —','Could not be read. It tries again every minute.',null,open,go);
}
function kdNowHtml(){
  var h='', all=allCounts();
  // Prep: the station furthest behind, from the same counts as Station readiness below.
  if(!all.total) h+=kdLine('prep','fail','Prep: —','The prep list has not loaded.',null,'Prep List','openPrep()');
  else if(all.none===all.total) h+=kdLine('prep','warn','Prep is not marked yet today','0 of '+all.total+' items checked',null,'Prep List','openPrep()');
  else {
    var st=STATIONS.map(function(s){ return { s:s, p:stationReadiness(s), c:stationCounts(s) }; })
      .filter(function(x){ return x.c.sos+x.c.bu+x.c.ok+x.c.none; }).sort(function(a,b){ return a.p-b.p||b.c.sos-a.c.sos; });
    var low=st[0];
    if(low.p===100) h+=kdLine('prep','good','All prep is ready','',null,'Prep List','openPrep()');
    else h+=kdLine('prep',all.sos?'bad':'warn',escHtml(low.s.label)+' is furthest behind: '+low.p+'% ready',
      [low.c.sos+' SOS',low.c.bu+' backup',low.c.none+' not checked'].join(' · '),null,'Prep List',"openPrep('"+low.s.key+"')");
  }
  var b=kdGet('book');
  if(typeof b==='string') h+=kdState('book',b,'Allergies and diets','Floor map',"kdJump('floorplan-panel-wrap')");
  else {
    var live=b.filter(function(x){ return !x.done; }), al=live.filter(function(x){ return x.allergy; }).length, di=live.length-al;
    h+=kdLine('book',al?'bad':di?'warn':'good',
      live.length?[al?al+' booking'+(al>1?'s':'')+' with an allergy':'',di?di+' with a diet request':''].filter(Boolean).join(' · '):'No allergy or diet in the bookings'+(b.length?' still to come':' today'),
      live.length?'Read from the booking notes. FOH has the full note.':'Only what is written in SevenRooms. Still ask at the table.',
      live.map(function(x){ return '<b>'+escHtml(x.time)+'</b> · '+escHtml(x.pax)+' guest'+(x.pax==1?'':'s')+(x.tables?' · table '+escHtml(x.tables):'')+' · <span class="'+(x.allergy?'kd-al':'')+'">'+escHtml(x.needs.join(' · '))+'</span>'; }),
      'Floor map',"kdJump('floorplan-panel-wrap')");
  }
  var t=kdGet('team');
  if(typeof t==='string') h+=kdState('team',t,'Team','Scheduling','openScheduling()');
  else h+=kdLine('team',t.late.length?'bad':t.waiting||!t.total?'warn':'good',
    !t.total?'No roster for today':t.late.length?t.late.length+' not clocked in':t.waiting?t.waiting+' waiting for the clock':'Nobody is missing',
    [t.late.length&&t.waiting?t.waiting+' waiting for the clock':'',t.seenAt?'Clock last read '+(formatDate(new Date(t.seenAt))===TODAY?'':kdDay(formatDate(new Date(t.seenAt)))+' ')+kdClock(t.seenAt):''].filter(Boolean).join(' · '),
    t.late.map(function(l){ return '<b>'+escHtml(l.name)+'</b> · '+escHtml(l.section)+' · due '+escHtml(l.start); })
      .concat(t.sections.map(function(s){ return escHtml(s.label)+': '+s.inn+' of '+s.total+' in'; })),'Scheduling','openScheduling()');
  var m=kdGet('maint');
  if(typeof m==='string') h+=kdState('maint',m,'Maintenance','Maintenance','openMaintenance()');
  else h+=kdLine('maint',m.open||m.overdue?'warn':'good',m.open?m.open+' maintenance job'+(m.open>1?'s':'')+' open':'No open maintenance jobs',
    [m['new']?m['new']+' new':'',m.to_check?m.to_check+' to check':'',m.overdue?m.overdue+' overdue service'+(m.overdue>1?'s':''):''].filter(Boolean).join(' · '),null,'Maintenance','openMaintenance()');
  return '<div class="ops-panel-head">Needs you now</div><div class="kd-lines">'+h+'</div>';
}

function kdDoneRow(name,res,done,go){
  var r=res&&res.error?{ c:'fail', t:'— could not be read' }:done(res&&res.data||[]);
  return '<button type="button" class="kd-done '+r.c+'" onclick="'+go+'"><span class="kd-mark" aria-hidden="true">'+(r.c==='good'?'✓':r.c==='fail'?'!':'○')+'</span><span class="kd-done-n">'+name+'</span><span class="kd-done-t">'+r.t+'</span></button>';
}
function kdLast(rows){ return rows.map(function(r){ return r.updated_at||''; }).sort().pop(); }
function kdMoreHtml(){
  var e=kdGet('events'), ev, d=kdGet('done'), dn;
  if(e==='wait') ev='<div class="report-no-data">Checking…</div>';
  else if(e==='fail') ev='<div class="report-no-data">— Events could not be read. This is not the same as no events.</div>';
  else {
    var end=kdShift(TODAY,14), near=e.list.filter(function(x){ return x.d<=end; }), far=e.list.length-near.length;
    ev=(e.hlFailed?'<div class="report-no-data">The highlights from the events desk could not be read.</div>':'')+
      near.map(function(x){ return '<button type="button" class="kd-ev" onclick="kdEvents()"><span class="kd-ev-d">'+(x.d===TODAY?'Today':kdDay(x.d))+'</span><span><b>'+escHtml(x.name||'Event')+'</b><span class="kd-sub">'+
        [x.guests?escHtml(x.guests)+' guests':'',x.area?escHtml(x.area):'',x.t?escHtml(String(x.t).slice(0,5)):'',x.bev?'drinks only':'',x.diet?'<b class="kd-al">dietary note</b>':''].filter(Boolean).join(' · ')+'</span></span></button>'; }).join('')+
      (near.length?'':'<div class="report-no-data">No events in the next 2 weeks</div>')+
      (far?'<div class="kd-foot">'+far+' more after that, on Home</div>':'');
  }
  if(typeof d==='string') dn='<div class="report-no-data">'+(d==='wait'?'Checking…':'— Could not be read. It tries again every minute.')+'</div>';
  else dn=kdDoneRow('Chef Checklist',d.checks,function(r){ var bad=r.filter(function(x){ return x.status!=='ok'; }).length;
        return r.length?{ c:'good', t:r.length+' checked'+(bad?', '+bad+' need attention':'')+' · '+kdClock(kdLast(r)) }:{ c:'todo', t:'not started' }; },'openChecklist()')+
    kdDoneRow('Market List for '+kdDay(d.ml.day),d.market,function(r){ return r.length?{ c:'good', t:r.length+' item'+(r.length>1?'s':'')+' written' }:{ c:'todo', t:'nothing written yet' }; },'openMarketList()')+
    kdDoneRow('Fish display',d.fish,function(r){ return r.length?{ c:'good', t:'saved '+kdClock(kdLast(r)) }:{ c:'todo', t:'not saved yet today' }; },'openFishDisplay()')+
    [['mid','Service Count, mid'],['night','Service Count, night']].map(function(s){ return kdDoneRow(s[1],d.count,function(r){ r=r.filter(function(x){ return x.slot===s[0]; });
      return r.length?{ c:'good', t:'saved '+kdClock(kdLast(r)) }:{ c:'todo', t:'not saved yet' }; },'openServiceCount()'); }).join('');
  return '<div class="ops-panel"><div class="ops-panel-head">Events coming up</div><div class="ops-panel-body">'+ev+'</div></div>'+
    '<div class="ops-panel"><div class="ops-panel-head">Done today</div><div class="ops-panel-body">'+dn+'</div></div>';
}
function kdJump(id){ var el=document.getElementById(id); if(el) el.scrollIntoView({ behavior:'smooth', block:'start' }); }
function kdEvents(){ openHome(); setTimeout(function(){ kdJump('kev-strip'); },150); }
