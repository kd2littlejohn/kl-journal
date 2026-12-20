// AXIS Pioneer companion for Scriptable. Pair via AXIS > Spiritual > Pioneer Planner > iPhone widget.
// Keeps the legacy tracker file untouched. The new device token and independent AES key live in Keychain.
const fm=FileManager.local();
const statePath=fm.joinPath(fm.documentsDirectory(),"axis-pioneer-staging-v1.json");
const legacyPath=fm.joinPath(fm.documentsDirectory(),"axis-staging-no-legacy.json");
const keyName="axis-pioneer-staging-v1";
let state={queue:[],snapshot:"",legacyImported:[]},cfg=null,cryptoView=null,msg="";
const cats={"Group ministry":"h2h","Letter writing":"letter","SMPW":"smpw","Other ministry":"other"};
const dateKey=d=>d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
const td=dateKey(new Date());
const validDate=s=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&dateKey(new Date(s+"T12:00:00"))===s&&s<=td;
const h=m=>String(Math.round(m/60*100)/100);
function save(){fm.writeString(statePath,JSON.stringify(state))}
try{if(fm.fileExists(statePath)){state=JSON.parse(fm.readString(statePath));if(!Array.isArray(state.queue)||!Array.isArray(state.legacyImported))throw Error("Invalid queue")}}catch(e){throw Error("Companion storage cannot be read. It has not been overwritten.")}
try{if(Keychain.contains(keyName))cfg=JSON.parse(Keychain.get(keyName))}catch(e){}
function validateConfig(c){return c&&c.v===1&&/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(c.url)&&/^w_[A-Za-z0-9_-]{22,43}$/.test(c.id)&&/^t_[A-Za-z0-9_-]{43}$/.test(c.token)&&/^[A-Za-z0-9_-]{43}$/.test(c.key)}
async function notice(title,message){const a=new Alert();a.title=title;a.message=message;a.addAction("OK");await a.presentAlert()}
async function cryptoCall(op,data,context){
  if(!cryptoView){cryptoView=new WebView();await cryptoView.loadHTML("<html><head><meta http-equiv='Content-Security-Policy' content=\"default-src 'none'\"></head><body></body></html>","https://localhost/")}
  // This WebView has no remote content. Fail closed on iOS builds without WebCrypto.
  const input=JSON.stringify({op,data,context,key:cfg.key,id:cfg.id});
  const raw=await cryptoView.evaluateJavaScript(`(async()=>{const finish=v=>completion(JSON.stringify(v));try{
    if(!crypto.subtle)throw Error('WebCrypto not available');
    const q=${input},ub=s=>new TextEncoder().encode(s),bu=b=>new TextDecoder().decode(b);
    const b64=b=>{let s='';for(const v of new Uint8Array(b))s+=String.fromCharCode(v);return btoa(s).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'')};
    const un=s=>{s=s.replace(/-/g,'+').replace(/_/g,'/');while(s.length%4)s+='=';return Uint8Array.from(atob(s),c=>c.charCodeAt(0))};
    const rnd=n=>crypto.getRandomValues(new Uint8Array(n));
    if(q.op==='id'){finish({value:'w_'+b64(rnd(16))});return}
    const k=await crypto.subtle.importKey('raw',un(q.key),'AES-GCM',false,['encrypt','decrypt']);
    const aad=ub(q.id+':'+q.context);
    if(q.op==='seal'){const iv=rnd(12),ct=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},k,ub(JSON.stringify(q.data)));const a=new Uint8Array(12+ct.byteLength);a.set(iv);a.set(new Uint8Array(ct),12);finish({value:'v1.'+b64(a)})}
    else{if(!/^v1\\.[A-Za-z0-9_-]+$/.test(q.data))throw Error('Invalid ciphertext');const a=un(q.data.slice(3));finish({value:JSON.parse(bu(await crypto.subtle.decrypt({name:'AES-GCM',iv:a.slice(0,12),additionalData:aad},k,a.slice(12))))})}
  }catch(e){finish({error:String(e.message||e)})}})(); true;`,true);
  const r=JSON.parse(raw);
  if(!r||r.error)throw Error(r&&r.error||"Encryption unavailable");return r.value;
}
async function request(op,args={}){
  if(!validateConfig(cfg))throw Error("Pair widget first");
  const r=new Request(cfg.url);r.method="POST";r.timeoutInterval=config.runsInWidget?8:20;r.headers={"Content-Type":"text/plain;charset=utf-8"};
  r.body=JSON.stringify({op,id:cfg.id,token:cfg.token,...args});
  const j=await r.loadJSON();if(!j||j.error)throw Error(j&&j.error||"Invalid server response");return j;
}
async function sync(quiet=false){
  if(!cfg)return;
  try{
    // Only encrypted commands and the encrypted aggregate are saved locally.
    for(const q of state.queue){if(!q.sent){await request("ppw_submit",{commandId:q.id,data:q.data});q.sent=true;save()}}
    const r=await request("ppw_read");
    if(r.snapshot){await cryptoCall("open",r.snapshot,"snapshot");state.snapshot=r.snapshot}
    const pending=new Set(r.pending||[]);
    state.queue=state.queue.filter(q=>!q.sent||pending.has(q.id));save();
    msg=state.queue.length?state.queue.length+" awaiting AXIS":"AXIS connected";
  }catch(e){msg="Offline / sync waiting";if(!quiet&&!config.runsInWidget)await notice("Sync waiting",String(e.message||e)+"\nYour queued records are safe.")}
}
async function enqueue(date,minutes,cat,source="widget",legacyIndex=null){
  if(!cfg)throw Error("Pair first");
  const id=await cryptoCall("id",null,"");
  const data=await cryptoCall("seal",{v:1,date,minutes,cat,source},id);
  state.queue.push({id,data,sent:false});if(legacyIndex!==null)state.legacyImported.push(legacyIndex);save();
}
async function pair(){
  const a=new Alert();a.title="Pair AXIS";a.message="In AXIS, open Pioneer Planner > iPhone widget > Pair widget. Paste the private setup here.";a.addTextField("Setup JSON","");a.addAction("Connect");a.addCancelAction("Cancel");if(await a.presentAlert()<0)return;
  const c=JSON.parse(a.textFieldValue(0).trim());if(!validateConfig(c))throw Error("Invalid setup");
  if(state.queue.length&&(!cfg||cfg.id!==c.id))throw Error("Existing queued entries must be synced before switching pairing.");
  const prior=cfg;cfg=c;try{await cryptoCall("id",null,"");await request("ppw_read")}catch(e){cfg=prior;throw e}
  if(!prior||prior.id!==c.id)state.snapshot="";
  Keychain.set(keyName,JSON.stringify(c));save();await sync();await notice("Paired","Open AXIS to sync the planner. Keep the setup private and clear the clipboard.");
}
async function record(source="widget"){
  const a=new Alert();a.title=source==="nwp"?"Import NW Publisher time":"Record ministry time";Object.keys(cats).forEach(x=>a.addAction(x));a.addCancelAction("Cancel");const i=await a.presentAlert();if(i<0)return;
  const b=new Alert();b.title="Record time";b.message="Enter hours and minutes for one date. AXIS will review possible duplicates.";b.addTextField("Hours","0");b.addTextField("Minutes","0");b.addTextField("YYYY-MM-DD",td);b.addAction("Save");b.addCancelAction("Cancel");if(await b.presentAlert()<0)return;
  const hv=b.textFieldValue(0).trim()||"0",mv=b.textFieldValue(1).trim()||"0",hours=Number(hv),minutes=Number(mv),m=hours*60+minutes,d=b.textFieldValue(2).trim();
  if(!/^\d+$/.test(hv)||!/^\d+$/.test(mv)||hours>24||minutes>59||m<1||m>1440||!validDate(d))throw Error("Enter 0–24 hours, 0–59 minutes, a total of 1–1440 minutes, and a valid past or current date.");
  await enqueue(d,m,Object.values(cats)[i],source);await sync();await notice("Record saved","Open AXIS to import it into your planner. Possible duplicates will be listed for review.");
}
async function migrate(){
  if(!fm.fileExists(legacyPath)){await notice("No previous log","No legacy tracker records were found.");return}
  const rows=JSON.parse(fm.readString(legacyPath));if(!Array.isArray(rows))throw Error("Invalid original tracker file");
  const valid=rows.map((x,i)=>({x,i})).filter(({x,i})=>!state.legacyImported.includes(i)&&x&&validDate(x.date)&&Number.isInteger(x.minutes)&&x.minutes>0&&x.minutes<=1440&&cats[x.category]);
  const a=new Alert();a.title="Import previous tracker";a.message=valid.length+" new entries. AXIS will review possible duplicates. The original file will not be changed.";a.addAction("Import");a.addCancelAction("Cancel");if(await a.presentAlert()<0)return;
  for(const {x,i} of valid)await enqueue(x.date,x.minutes,cats[x.category],"legacy",i);
  await sync();
}
// Native Shortcuts gathers input; this headless path never presents Scriptable UI.
async function quickRecord(input){
  if(!validateConfig(cfg))throw Error("Pair the widget in Scriptable first.");
  const parts=typeof input==="string"?input.split("|").map(x=>x.trim()):[];
  if(parts.length!==4||parts[0]!=="AXIS")throw Error("Shortcut input must contain hours, minutes and category.");
  const [,hv,mv,category]=parts,hours=Number(hv),minutes=Number(mv),m=hours*60+minutes;
  if(!/^\d+$/.test(hv)||!/^\d+$/.test(mv)||hours>24||minutes>59||m<1||m>1440)throw Error("Enter 0–24 hours and 0–59 minutes, with a total of 1–1440 minutes.");
  if(!Object.prototype.hasOwnProperty.call(cats,category))throw Error("Choose a valid ministry category.");
  await enqueue(td,m,cats[category],"widget");
  await sync(true);
  return "Saved "+hours+"h "+minutes+"m. "+(msg==="Offline / sync waiting"?"Queued for retry.":"Open AXIS to reconcile your time.");
}
async function menu(){
  const a=new Alert();a.title="AXIS Pioneer Staging";a.message=cfg?msg:"Pair with AXIS to begin.";
  a.addAction("Record ministry time");a.addAction("Import NW Publisher time");a.addAction("Import previous widget log");a.addAction("Pair / reconnect");a.addAction("Sync now");a.addAction("Preview widget");a.addCancelAction("Cancel");
  const i=await a.presentAlert();try{if(i===0)await record();if(i===1)await record("nwp");if(i===2)await migrate();if(i===3)await pair();if(i===4)await sync();if(i===5)await (await widget()).presentMedium()}catch(e){await notice("AXIS",String(e.message||e))}
}
async function widget(){
  const w=new ListWidget();w.backgroundColor=new Color("#292523");if(config.runsInWidget){try{w.backgroundStyle="transparent"}catch(e){}}
  w.url=cfg?"shortcuts://run-shortcut?name="+encodeURIComponent("AXIS Record Test Time"):"scriptable:///run/"+encodeURIComponent(Script.name());w.setPadding(14,16,14,16);w.refreshAfterDate=new Date(Date.now()+15*60000);
  const text=(o,v,size,bold=false,opacity=1)=>{const t=o.addText(v);t.font=bold?Font.semiboldSystemFont(size):Font.systemFont(size);t.textColor=Color.white();t.textOpacity=opacity;t.lineLimit=1;t.minimumScaleFactor=.65;return t};
  text(w,"PIONEERING · TEST ONLY",11,true,.85);w.addSpacer(8);
  let snap=null;try{if(cfg&&state.snapshot)snap=await cryptoCall("open",state.snapshot,"snapshot")}catch(e){}
  if(!snap){text(w,cfg?"Open AXIS to sync":"Tap to pair with AXIS",15,true);w.addSpacer();text(w,state.queue.length+" queued",11,false,.8);return w}
  const sunday=new Date();sunday.setDate(sunday.getDate()-sunday.getDay());const first=dateKey(sunday);
  const week=Object.entries(snap.days||{}).filter(([d])=>d>=first&&d<=td).reduce((s,[,m])=>s+m,0);
  const month=Object.entries(snap.days||{}).filter(([d])=>d.startsWith(td.slice(0,7))&&d<=td).reduce((s,[,m])=>s+m,0);
  const label="Week of "+["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][sunday.getMonth()]+" "+sunday.getDate();
  const row=w.addStack();row.layoutHorizontally();
  function metric(l,m,g){const col=row.addStack();col.layoutVertically();text(col,l,11,false,.8);text(col,h(m)+" / "+h(g)+"h",21,true);const n=Math.round(Math.min(1,m/g)*10);text(col,"━".repeat(n)+"┄".repeat(10-n),12,true,.9);text(col,h(Math.max(0,g-m))+"h remaining",10,false,.8)}
  metric(label,week,snap.weekGoal||900);row.addSpacer();metric("This month",month,snap.monthGoal||3000);w.addSpacer(6);
  const age=Date.now()-snap.at;
  text(w,state.queue.length?state.queue.length+" awaiting AXIS · Tap to log":age>3600000?"Last synced "+new Date(snap.at).toLocaleDateString()+" · Tap to log":"+ Tap to record time · AXIS",10,true,.85);
  return w;
}
if(config.runsInWidget){await sync();Script.setWidget(await widget())}else if(config.runsWithSiri||(typeof args!=="undefined"&&args.shortcutParameter!=null)){
  try{Script.setShortcutOutput(await quickRecord(args.shortcutParameter))}
  catch(e){Script.setShortcutOutput("Not recorded — "+String(e.message||e))}
}else await menu();
Script.complete();
