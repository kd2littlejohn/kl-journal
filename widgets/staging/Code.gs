// AXIS Pioneer Staging — standalone, synthetic data only; no production backend or Drive/Calendar access.
const P=PropertiesService.getScriptProperties();
const STAGE_OWNER=String(Session.getEffectiveUser().getEmail()).toLowerCase();
function stageOwner_(){if(!STAGE_OWNER||String(Session.getActiveUser().getEmail()).toLowerCase()!==STAGE_OWNER)throw Error('owner_only');return {owner:true,sub:'staging-owner'}}
function axB64u_(a){return Utilities.base64EncodeWebSafe(a).replace(/=+$/,'')}
function axEq_(a,b){if(a.length!==b.length)return false;let r=0;for(let i=0;i<a.length;i++)r|=a.charCodeAt(i)^b.charCodeAt(i);return r===0}
function axSubEq_(a,b){return String(a)===String(b)}
function axLocked_(fn){const l=LockService.getScriptLock();l.waitLock(25000);try{return fn()}finally{l.releaseLock()}}
function axRows_(name){if(name!=='pp_widget')throw Error('not_allowed');const str=P.getProperty('STAGING_MAILBOX');return str?[{row:1,o:JSON.parse(str)}]:[]}
function axSet_(name,row,o){if(name!=='pp_widget'||row!==1)throw Error('not_allowed');P.setProperty('STAGING_MAILBOX',JSON.stringify(o))}
function axAdd_(name,o){axSet_(name,1,o)}
function stageCall(op,args){const me=stageOwner_();switch(op){case 'ppw_setup':return ppwSetup_(me,args);case 'ppw_exchange':return ppwExchange_(me,args);case 'ppw_revoke':return ppwRevoke_(me);default:throw Error('not_allowed')}}
function doPost(e){let r;try{const q=JSON.parse(e.postData.contents);if(q.op!=='ppw_read'&&q.op!=='ppw_submit')throw Error('not_allowed');r=ppwDevice_(q)}catch(err){r={error:String(err.message||err)}}return ContentService.createTextOutput(JSON.stringify(r)).setMimeType(ContentService.MimeType.JSON)}
function doGet(){try{stageOwner_();return HtmlService.createHtmlOutput(STAGE_HTML).setTitle('AXIS Pioneer Staging')}catch(e){return HtmlService.createHtmlOutput('AXIS Pioneer Staging. Owner access required. No personal data.')}} 

// Only the owner's signed-in AXIS app can publish a snapshot or acknowledge commands.
// A separate random capability permits precisely read/submit, not journal, family or calendar access.
// The AES-GCM key is shared locally by the owner, never sent to or stored by this server.
function ppwId_(id) {
  if (!/^w_[A-Za-z0-9_-]{22,43}$/.test(String(id || ''))) throw new Error('bad_widget_id');
  return String(id);
}
function ppwCipher_(value, max) {
  const s = String(value || '');
  if (s.length > max || !/^v1\.[A-Za-z0-9_-]{38,}$/.test(s)) throw new Error('not_encrypted');
  return s;
}
function ppwHash_(token) {
  if (!/^t_[A-Za-z0-9_-]{43}$/.test(String(token || ''))) throw new Error('widget_denied');
  return 'h_' + axB64u_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(token)));
}
function ppwOwner_(me) {
  if (!me.owner) throw new Error('owner_only');
  return axRows_('pp_widget').find(r => axSubEq_(r.o.sub, me.sub));
}
function ppwInbox_(o) { const a = JSON.parse(String(o.inbox || '[]')); if (!Array.isArray(a)) throw new Error('widget_inbox_invalid'); return a; }
function ppwSetup_(me, req) {
  const id = ppwId_(req.id), hash = String(req.hash || '');
  if (!/^h_[A-Za-z0-9_-]{43}$/.test(hash)) throw new Error('bad_widget_hash');
  return axLocked_(function () {
    const r = ppwOwner_(me);
    if (r && r.o.id && (r.o.id !== id || !axEq_(String(r.o.hash), hash))) throw new Error('widget_already_paired');
    if (!r || !r.o.id) {
      const o = { sub: me.sub, id, hash, snapshot: '', inbox: '[]', updated: Date.now() };
      if (r) axSet_('pp_widget', r.row, o); else axAdd_('pp_widget', o);
    }
    return { ok: true };
  });
}
function ppwExchange_(me, req) {
  return axLocked_(function () {
    const r = ppwOwner_(me);
    if (!r || !r.o.id || r.o.id !== ppwId_(req.id)) throw new Error('widget_not_paired');
    let inbox = ppwInbox_(r.o);
    if (req.snapshot !== undefined) {
      const snapshot = ppwCipher_(req.snapshot, 40000);
      const acks = Array.isArray(req.acks) ? req.acks.slice(0, 100).map(ppwId_) : [];
      const set = new Set(acks);
      inbox = inbox.filter(i => !set.has(i.id));
      r.o.snapshot = snapshot; r.o.inbox = JSON.stringify(inbox); r.o.updated = Date.now();
      axSet_('pp_widget', r.row, r.o);
    } else if (req.acks !== undefined) throw new Error('widget_snapshot_required');
    return { items: inbox, updated: Number(r.o.updated) };
  });
}
function ppwRevoke_(me) {
  return axLocked_(function () {
    const r = ppwOwner_(me);
    if (r) {
      if (ppwInbox_(r.o).length) throw new Error('widget_pending');
      axSet_('pp_widget', r.row, { sub: me.sub, updated: Date.now() });
    }
    return { ok: true };
  });
}
function ppwDevice_(req) {
  const hash = ppwHash_(req.token), id = ppwId_(req.id);
  return axLocked_(function () {
    const r = axRows_('pp_widget').find(x => x.o.id === id && axEq_(String(x.o.hash), hash));
    if (!r) throw new Error('widget_denied');
    const inbox = ppwInbox_(r.o);
    if (req.op === 'ppw_submit') {
      const cid = ppwId_(req.commandId), data = ppwCipher_(req.data, 2048);
      const prev = inbox.find(x => x.id === cid);
      if (prev && prev.data !== data) throw new Error('widget_id_conflict');
      if (!prev) {
        const next = inbox.concat({ id: cid, data });
        if (next.length > 100 || JSON.stringify(next).length > 40000) throw new Error('widget_inbox_full');
        r.o.inbox = JSON.stringify(next); axSet_('pp_widget', r.row, r.o);
      }
      return { ok: true };
    }
    return { snapshot: String(r.o.snapshot || ''), updated: Number(r.o.updated), pending: inbox.map(x => x.id) };
  });
}


const STAGE_HTML="<!doctype html><html><head><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><style>\nbody{background:#211a18;color:#f7eee4;font:16px system-ui;margin:24px;max-width:650px} .card{background:#3a2924;border:1px solid #87695a;border-radius:20px;padding:18px;margin:14px 0}button,input{font:inherit;border-radius:10px;padding:10px;border:1px solid #a68070;margin:5px 0}button{background:#d8b9a1;color:#291a14}input{background:#fff;color:#211a18;width:95%}button:disabled{opacity:.5}p{line-height:1.5}h1{font-size:25px}textarea{width:95%;height:100px}#ppw-review button{margin:4px}small{color:#ddc5b5}</style></head><body>\n<h1>AXIS · Pioneer widget test</h1><p>Test only. Do not enter actual ministry data. This uses the v64 reconciliation and encryption code with an isolated demo planner.</p>\n<div class=\"card\"><label>Public staging web app URL<input id=\"url\" placeholder=\"https://script.google.com/macros/s/…/exec\"></label><button id=\"pair\">Pair / copy setup</button><textarea id=\"setup\" readonly hidden></textarea><small>Paste the private setup into the separate AXIS Pioneer Staging script. Clear clipboard afterward.</small></div>\n<div class=\"card\"><h2>Demo planner</h2><button id=\"log\">Add 60 test minutes in AXIS</button><button id=\"sync\">Sync widget inbox</button><p id=\"ppw-status\"></p><div id=\"ppw-review\"></div><div id=\"totals\"></div></div><script>\nconst cache={};let activeUrl='';try{Object.assign(cache,JSON.parse(localStorage.getItem('axis-pioneer-stage-cache')||'{}'));activeUrl=localStorage.getItem('axis-pioneer-stage-url')||''}catch(e){};function persist(){try{localStorage.setItem('axis-pioneer-stage-cache',JSON.stringify(cache));localStorage.setItem('axis-pioneer-stage-url',activeUrl)}catch(e){}}\nconst td=()=>{const d=new Date();return ymd(d)},today=td,ymd=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'),parse=d=>new Date(d+'T12:00:00'),addDays=(d,n)=>{const x=parse(d);x.setDate(x.getDate()+n);return ymd(x)},ppYM=d=>d.slice(0,7),ppKey=d=>'pp-'+d;\nconst ub=s=>new TextEncoder().encode(s),bu=b=>new TextDecoder().decode(b),axRand=n=>crypto.getRandomValues(new Uint8Array(n)),b64u=b=>{let s='';for(const x of new Uint8Array(b))s+=String.fromCharCode(x);return btoa(s).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'')},ub64u=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(s.length/4)*4,'=')),c=>c.charCodeAt(0));\nconst ppDoc=ym=>cache[ppKey(ym)]||(cache[ppKey(ym)]={s:[]}),ppFind=id=>Object.keys(cache).filter(k=>/^pp-\\d{4}-\\d{2}$/.test(k)).flatMap(k=>cache[k].s).find(x=>x.id===id),ppIsMin=s=>true,ppActual=a=>a.filter(x=>['done','partial'].includes(x.st)).reduce((n,x)=>n+Number(x.a||0),0),ppS=()=>({minMonth:50}),ppYear=()=>({goal:600,ytd:0}),ppH=n=>n+'h',PPCATN={h2h:'Group ministry',letter:'Letter writing',smpw:'SMPW',other:'Other ministry'},esc=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/\"/g,'&quot;');\nconst saveTimers={},ppSaveDoc=()=>{},save=()=>{},flush=()=>{},flushAll=()=>{},axPush=async()=>{},axOn=()=>true,AXPULLED=true,AXME={owner:true},AXSYNC={st:'ok'},AXQ=new Map(),axCfg=()=>({url:activeUrl}),ppOn=()=>true;\nconst axCall=(op,args)=>new Promise((res,rej)=>google.script.run.withSuccessHandler(res).withFailureHandler(rej).stageCall(op,args));\n\n// AXIS remains the source of truth. Only a separate AES-GCM key is paired.\n// The app must be open/unlocked to reconcile the opaque mailbox with private planner documents.\nlet PPW_BUSY=false,PPW_TIMER=null,PPW_MSG='',PPW_REVIEW=[];\nconst ppwConfig=()=>cache['pp-widget-connection']?.cfg||null;\nconst ppwNewId=()=> 'w_'+b64u(axRand(16));\nasync function ppwKey(c){return crypto.subtle.importKey('raw',ub64u(c.key),'AES-GCM',false,['encrypt','decrypt'])}\nasync function ppwSeal(c,v,context){const key=await ppwKey(c),iv=axRand(12),ct=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:ub(c.id+':'+context)},key,ub(JSON.stringify(v)));const a=new Uint8Array(12+ct.byteLength);a.set(iv);a.set(new Uint8Array(ct),12);return 'v1.'+b64u(a)}\nasync function ppwOpen(c,v,context){if(!/^v1\\.[A-Za-z0-9_-]+$/.test(v))throw new Error('bad_cipher');const a=ub64u(v.slice(3));return JSON.parse(bu(await crypto.subtle.decrypt({name:'AES-GCM',iv:a.slice(0,12),additionalData:ub(c.id+':'+context)},await ppwKey(c),a.slice(12))))}\nfunction ppwSnapshot(){\n  const p=ppS(),td=today(),days={};\n  const start=addDays(td,-400);\n  Object.keys(cache).filter(k=>/^pp-\\d{4}-\\d{2}$/.test(k)).forEach(k=>{\n    const groups={};(cache[k].s||[]).filter(s=>s.d>=start&&s.d<=td).forEach(s=>(groups[s.d]=groups[s.d]||[]).push(s));\n    Object.entries(groups).forEach(([d,list])=>{days[d]=Math.round(ppActual(list)*60)})\n  });\n  const y=ppYear(td,p);\n  return {v:1,days,monthGoal:Math.round((Number(p.minMonth)||50)*60),weekGoal:900,yearGoal:Math.round(y.goal*60),yearMinutes:Math.round(y.ytd*60),at:Date.now()};\n}\nfunction ppwValid(x){return x&&x.v===1&&typeof x.date==='string'&&/^\\d{4}-\\d{2}-\\d{2}$/.test(x.date)&&ymd(parse(x.date))===x.date&&x.date<=today()&&x.date>=addDays(today(),-400)&&Number.isInteger(x.minutes)&&x.minutes>0&&x.minutes<=1440&&['h2h','letter','smpw','other'].includes(x.cat)}\nfunction ppwImport(c,item,x,force){\n  const id='ppw-'+item.id,found=ppFind(id);if(found)return {ok:true};\n  if(!ppwValid(x))return {error:'Invalid entry'};\n  const ym=ppYM(x.date),doc=ppDoc(ym),same=(doc.s||[]).filter(s=>s.d===x.date&&ppIsMin(s)&&['done','partial'].includes(s.st));\n  if(same.length&&!force)return {review:true};\n  if(ppActual(same)*60+x.minutes>1440)return {error:'Daily total exceeds 24 hours'};\n  const s={id,k:'log',d:x.date,t:'',timed:false,m:x.minutes,a:x.minutes/60,st:'done',cat:x.cat,src:'widget',ed:true,widgetSource:['nwp','legacy'].includes(x.source)?x.source:'widget'};\n  doc.s.push(s);ppSaveDoc(ym);clearTimeout(saveTimers[ppKey(ym)]);flush(ppKey(ym));return {ok:true};\n}\nfunction ppwSchedule(){if(!ppOn()||!ppwConfig()||!axOn()||!AXPULLED)return;clearTimeout(PPW_TIMER);PPW_TIMER=setTimeout(()=>ppwSync().catch(()=>{}),1200)}\nasync function ppwSync(forceId='',discardId=''){\n  const c=ppwConfig();if(!c||PPW_BUSY||!axOn()||!AXPULLED)return;\n  PPW_BUSY=true;PPW_REVIEW=[];try{\n    const r=await axCall('ppw_exchange',{id:c.id}),acks=[];\n    for(const item of r.items||[]){\n      try{\n        const x=await ppwOpen(c,item.data,item.id);\n        if(discardId===item.id){acks.push(item.id);continue}\n        const a=ppwImport(c,item,x,forceId===item.id);\n        if(a.ok)acks.push(item.id);else PPW_REVIEW.push({id:item.id,date:x.date,minutes:x.minutes,cat:x.cat,error:a.error||''});\n      }catch(_){PPW_REVIEW.push({id:item.id,error:'Unable to decrypt entry'})}\n    }\n    flushAll();await axPush();if(AXSYNC.st!=='ok'||AXQ.size)throw new Error('Planner not synced yet; entries remain in inbox');\n    const snapshot=await ppwSeal(c,ppwSnapshot(),'snapshot');\n    await axCall('ppw_exchange',{id:c.id,snapshot,acks});\n    PPW_MSG=PPW_REVIEW.length?'Review possible duplicate entries below.':'Widget synced '+new Date().toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});\n  }catch(e){PPW_MSG='Widget sync waiting: '+String(e.message||e.code||e).slice(0,130)}\n  finally{PPW_BUSY=false;const el=document.getElementById('ppw-status');if(el)el.textContent=PPW_MSG;const rev=document.getElementById('ppw-review');if(rev)rev.innerHTML=ppwReviewHTML()}\n}\nfunction ppwReviewHTML(){return PPW_REVIEW.map(x=>'<div class=\"ppalt\"><span>'+esc(x.error||((x.date||'')+' · '+ppH(x.minutes/60)+' · '+(PPCATN[x.cat]||'Ministry')))+'</span><span>'+(!x.error?'<button class=\"btn sm\" data-ppwaccept=\"'+esc(x.id)+'\">Add anyway</button>':'')+'<button class=\"btn sm\" data-ppwdiscard=\"'+esc(x.id)+'\">Already recorded / discard</button></span></div>').join('')}\nfunction ppwHTML(){if(!(AXME&&AXME.owner&&axOn()))return '';\n  const c=ppwConfig();\n  return '<div class=\"card\"><h3 class=\"vh3\">iPhone widget</h3><p class=\"calnote\">Encrypted ministry-only sync. Open AXIS to import widget entries; hours recorded when AXIS is closed stay queued. No journal access.</p><div class=\"chips\"><button class=\"btn sm\" data-ppwsetup>'+ (c?'Copy setup again':'Pair widget')+'</button>'+(c?'<button class=\"btn sm\" data-ppwsync>Sync now</button><button class=\"btn sm\" data-ppwrevoke>Unpair</button>':'')+'</div><p class=\"calnote\" id=\"ppw-status\">'+esc(PPW_MSG)+'</p><div id=\"ppw-review\">'+ppwReviewHTML()+'</div></div>';\n}\nasync function ppwPair(){\n  if(!axOn()||!AXPULLED||!(AXME&&AXME.owner))throw new Error('Sign in and unlock AXIS first');\n  let c=ppwConfig();\n  if(!c){c={id:ppwNewId(),token:'t_'+b64u(axRand(32)),key:b64u(axRand(32))};cache['pp-widget-connection']={cfg:c};save('pp-widget-connection');clearTimeout(saveTimers['pp-widget-connection']);flush('pp-widget-connection');await axPush();if(AXSYNC.st!=='ok'||AXQ.size)throw new Error('Save pending; retry pairing')}\n  const hash='h_'+b64u(await crypto.subtle.digest('SHA-256',ub(c.token)));\n  await axCall('ppw_setup',{id:c.id,hash});\n  const setup=JSON.stringify({v:1,url:axCfg().url,...c});\n  try{await navigator.clipboard.writeText(setup);PPW_MSG='Setup copied. Paste it into Scriptable. Clear your clipboard afterward.'}\n  catch(_){window.prompt('Copy this private widget setup into Scriptable:',setup);PPW_MSG='Setup ready. Keep it private.'}\n  await ppwSync();PPW_MSG='Widget setup ready. Keep it private; sync entries here.';\n}\n\nfunction show(){const p=ppwSnapshot();const sun=parse(today());sun.setDate(sun.getDate()-sun.getDay());const week=Object.entries(p.days).filter(([d])=>d>=ymd(sun)&&d<=today()).reduce((a,[,n])=>a+n,0);document.getElementById('totals').textContent='Week of '+sun.toLocaleDateString('en-US',{month:'short',day:'numeric'})+': '+week/60+' / 15h · Month: '+Object.values(p.days).reduce((a,n)=>a+n,0)/60+' / 50h';}\nasync function action(fn){try{await fn();persist();show()}catch(e){document.getElementById('ppw-status').textContent=e.message||String(e)}}\ndocument.getElementById('pair').onclick=()=>action(async()=>{activeUrl=document.getElementById('url').value.trim();if(!/^https:\\/\\/script\\.google\\.com\\/macros\\/s\\/[\\w-]+\\/exec$/.test(activeUrl))throw Error('Enter the staging deployment URL');let c=ppwConfig();if(!c){c={id:ppwNewId(),token:'t_'+b64u(axRand(32)),key:b64u(axRand(32))};cache['pp-widget-connection']={cfg:c}}const hash='h_'+b64u(await crypto.subtle.digest('SHA-256',ub(c.token)));await axCall('ppw_setup',{id:c.id,hash});const setup=JSON.stringify({v:1,url:activeUrl,...c});const el=document.getElementById('setup');el.hidden=false;el.value=setup;el.select();try{await navigator.clipboard.writeText(setup)}catch(e){}await ppwSync()});\ndocument.getElementById('log').onclick=()=>action(async()=>{ppDoc(ppYM(today())).s.push({id:ppwNewId(),d:today(),k:'log',st:'done',a:1});await ppwSync()});\ndocument.getElementById('sync').onclick=()=>action(()=>ppwSync());\ndocument.getElementById('ppw-review').onclick=e=>action(async()=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.ppwaccept)await ppwSync(b.dataset.ppwaccept);if(b.dataset.ppwdiscard)await ppwSync('',b.dataset.ppwdiscard)});\ndocument.getElementById('url').value=activeUrl;show();\n</script></body></html>";
