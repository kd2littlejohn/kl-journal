// Exercise the app's real companion functions and Scriptable encryption payload without a real account.
// The actual iOS WebView and UI still need device testing.
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),{webcrypto}=require('node:crypto');
const root=path.join(__dirname,'..','..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const appCode=html.split('// ---------- private iPhone widget companion ----------')[1].split('// ---------- numbers ----------')[0];
const widgetCode=fs.readFileSync(path.join(root,'widgets/axis-pioneering.js'),'utf8').split('async function cryptoCall')[1].split('async function request')[0];
function context(extras={}) {
  const ctx=vm.createContext({crypto:webcrypto,Uint8Array,TextEncoder,TextDecoder,Date,
    btoa:s=>Buffer.from(s,'binary').toString('base64'),atob:s=>Buffer.from(s,'base64').toString('binary'),
    ub:s=>new TextEncoder().encode(s),bu:b=>new TextDecoder().decode(b),axRand:n=>webcrypto.getRandomValues(new Uint8Array(n)),
    b64u:b=>Buffer.from(b).toString('base64url'),ub64u:s=>new Uint8Array(Buffer.from(s,'base64url')),
    document:{addEventListener(){}},setTimeout,clearTimeout,...extras});
  return ctx;
}
class MockWebView {
  async loadHTML(){}
  async evaluateJavaScript(js,callback){assert.equal(callback,true);return new Promise(resolve=>{const immediate=vm.runInContext(js,context({completion:v=>{assert.equal(typeof v,'string');resolve(v)}}));assert.equal(immediate,true,'WebView requires a supported immediate return type')})}
}
test('app and Scriptable encrypt/decrypt the same envelope, wrong context fails closed',async()=>{
  const cfg={id:'w_'+Buffer.alloc(16,7).toString('base64url'),key:Buffer.alloc(32,9).toString('base64url')};
  const app=context();vm.runInContext(appCode,app);
  const widget=context({cfg,WebView:MockWebView,cryptoView:null});
  vm.runInContext('async function cryptoCall'+widgetCode,widget);
  const id=await widget.cryptoCall('id',null,'');
  assert.match(id,/^w_[A-Za-z0-9_-]{22}$/);
  const record={v:1,date:'2026-12-20',minutes:90,cat:'letter'};
  const sealed=await widget.cryptoCall('seal',record,id);
  assert.equal(JSON.stringify(await app.ppwOpen(cfg,sealed,id)),JSON.stringify(record));
  await assert.rejects(app.ppwOpen(cfg,sealed,id+'different'));
  const snapshot={v:1,days:{'2026-12-20':90},weekGoal:900,monthGoal:3000};
  const encrypted=await app.ppwSeal(cfg,snapshot,'snapshot');
  assert.equal(JSON.stringify(await widget.cryptoCall('open',encrypted,'snapshot')),JSON.stringify(snapshot));
});
test('same-day completed entries require review and a command is imported only once',()=>{
  const doc={s:[{id:'existing',d:'2026-12-20',k:'log',st:'done',a:1}]};
  const app=context({today:()=> '2026-12-20',addDays:()=> '2025-11-15',
    parse:s=>{const [y,m,d]=s.split('-').map(Number);return new Date(y,m-1,d,12)},ymd:d=>d.toISOString().slice(0,10),ppYM:s=>s.slice(0,7),
    ppFind:id=>doc.s.find(s=>s.id===id),ppDoc:()=>doc,ppIsMin:()=>true,
    ppActual:list=>list.reduce((s,x)=>s+x.a,0),ppSaveDoc(){},flush(){},saveTimers:{},ppKey:s=>'pp-'+s});
  vm.runInContext(appCode,app);
  const item={id:'w_test'},rec={v:1,date:'2026-12-20',minutes:90,cat:'letter'};
  assert.equal(app.ppwImport({},item,rec,false).review,true);
  assert.equal(doc.s.length,1);
  assert.equal(app.ppwImport({},item,rec,true).ok,true);
  assert.equal(doc.s.length,2);
  assert.equal(app.ppwImport({},item,rec,true).ok,true);
  assert.equal(doc.s.length,2);
  assert.equal(app.ppwImport({},{id:'x'},{...rec,date:'2026-99-99'},true).error,'Invalid entry');
});

test('isolated app, mailbox and widget round trip: offline retry, duplicate review, weekly totals',async()=>{
  const {load}=require('../gas_mock'),crypto=require('node:crypto');
  const env=load(path.join(root,'backend/Code.gs'),{owner:'kevin@example.com'});
  env.ctx.setupAxis();env.ctx.axAdd_('members',{sub:'12345',email:'kevin@example.com',name:'Test',status:'active',role:'adult',admin:true});
  const s=env.ctx.axNewSession_('12345','AXIS');
  const cfg={v:1,url:'https://script.google.com/macros/s/test/exec',id:'w_'+crypto.randomBytes(16).toString('base64url'),token:'t_'+crypto.randomBytes(32).toString('base64url'),key:crypto.randomBytes(32).toString('base64url')};
  const hash='h_'+crypto.createHash('sha256').update(cfg.token).digest('base64url');
  assert.ok(env.post({op:'ppw_setup',s,id:cfg.id,hash}).ok);
  const doc={s:[{id:'prior-week',d:'2026-12-19',k:'log',st:'done',a:2},{id:'axis',d:'2026-12-20',k:'log',st:'done',a:1}]};
  const cache={'pp-widget-connection':{cfg},'pp-2026-12':doc};
  const fixedTime=new Date(2026,11,22,12).getTime();
  class FixedDate extends Date {constructor(...args){super(...(args.length?args:[fixedTime]))}static now(){return fixedTime}}
  const dateKey=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
  const actual=list=>list.filter(x=>['done','partial'].includes(x.st)).reduce((n,x)=>n+x.a,0);
  let pushFails=false;
  const syncState={st:'ok'};
  const app=context({Date:FixedDate,cache,today:()=> '2026-12-22',addDays:(d,n)=>{const x=new Date(d+'T12:00:00');x.setDate(x.getDate()+n);return dateKey(x)},parse:d=>new Date(d+'T12:00:00'),ymd:dateKey,
    ppS:()=>({minMonth:50}),ppYear:()=>({goal:600,ytd:actual(doc.s)}),ppYM:d=>d.slice(0,7),ppFind:id=>doc.s.find(x=>x.id===id),ppDoc:()=>doc,ppIsMin:()=>true,ppActual:actual,
    ppSaveDoc(){},flush(){},flushAll(){},saveTimers:{},ppKey:d=>'pp-'+d,axOn:()=>true,AXPULLED:true,AXSYNC:syncState,AXQ:new Map(),
    axPush:async()=>{syncState.st=pushFails?'error':'ok'},axCall:async(op,args)=>{const r=env.post({op,s,...args});if(r.error)throw Error(r.error);return r},document:{addEventListener(){},getElementById(){return null}}});
  vm.runInContext(appCode,app);
  const files=new Map(),labels=[];
  class Stack{addText(v){labels.push(v);return {}} addSpacer(){} addStack(){return new Stack()} layoutHorizontally(){} layoutVertically(){} setPadding(){}}
  let offline=false,lostReply=false;
  const widget=context({Date:FixedDate,config:{runsInWidget:true},FileManager:{local:()=>({joinPath:(a,b)=>a+'/'+b,documentsDirectory:()=>'/test',fileExists:p=>files.has(p),readString:p=>files.get(p),writeString:(p,v)=>files.set(p,v)})},Keychain:{contains:()=>true,get:()=>JSON.stringify(cfg)},WebView:MockWebView,
    Request:class{async loadJSON(){if(offline)throw Error('offline');const payload=JSON.parse(this.body),r=env.post(payload);if(lostReply&&payload.op==='ppw_submit'){lostReply=false;throw Error('response lost')}return r}},
    ListWidget:Stack,Color:class{static white(){return 'white'}},Font:{semiboldSystemFont:n=>n,systemFont:n=>n},Script:{name:()=> 'Test'}});
  vm.runInContext(fs.readFileSync(path.join(root,'widgets/axis-pioneering.js'),'utf8').split('if(config.runsInWidget){await sync();Script.setWidget')[0],widget);
  const state=()=>vm.runInContext('state',widget);
  const review=()=>vm.runInContext('PPW_REVIEW',app);
  await app.ppwSync();await widget.sync();await widget.widget();
  assert.ok(labels.includes('Week of Dec 20'));assert.ok(labels.includes('1 / 15h'));assert.ok(labels.includes('3 / 50h'));
  offline=true;await widget.enqueue('2026-12-21',90,'letter');await widget.sync();
  assert.equal(state().queue.length,1);assert.equal(state().queue[0].sent,false);
  offline=false;lostReply=true;await widget.sync();assert.equal(state().queue[0].sent,false);
  await widget.sync();assert.equal(state().queue[0].sent,true);
  pushFails=true;await app.ppwSync();assert.equal(doc.s.length,3);assert.equal(env.post({op:'ppw_read',id:cfg.id,token:cfg.token}).pending.length,1);
  pushFails=false;await app.ppwSync();await widget.sync();assert.equal(doc.s.length,3);assert.equal(state().queue.length,0);
  await widget.enqueue('2026-12-20',60,'smpw','nwp');await widget.sync();await app.ppwSync();
  assert.equal(review().length,1);assert.equal(doc.s.length,3);
  await app.ppwSync('',review()[0].id);await widget.sync();assert.equal(state().queue.length,0);assert.equal(doc.s.length,3);
  await widget.enqueue('2026-12-20',30,'other','nwp');await widget.sync();await app.ppwSync();
  await app.ppwSync(review()[0].id);await widget.sync();assert.equal(doc.s.length,4);assert.equal(doc.s[3].widgetSource,'nwp');
  labels.length=0;await widget.widget();assert.ok(labels.includes('3 / 15h'));assert.ok(labels.includes('5 / 50h'));
  assert.ok(!JSON.stringify([...files.values()]).includes(cfg.key));assert.ok(!JSON.stringify([...files.values()]).includes('"minutes"'));
});

test('record form accepts separate hours and minutes for both widget and NWP, rejecting invalid inputs',async()=>{
  for(const file of ['widgets/axis-pioneering.js']){
    const record='async function record'+fs.readFileSync(path.join(root,file),'utf8').split('async function record')[1].split('async function migrate')[0];
    const run=async(values,source='widget')=>{
      const queued=[],forms=[];
      class Alert {constructor(){this.fields=[];forms.push(this)}addAction(){}addCancelAction(){}addTextField(label,initial){this.fields.push({label,initial})}async presentAlert(){return 0}textFieldValue(i){return values[i]}}
      const ctx=context({Alert,td:'2026-12-20',cats:{'Group ministry':'h2h'},validDate:d=>d==='2026-12-20',enqueue:async(...args)=>queued.push(args),sync:async()=>{},notice:async()=>{}});
      vm.runInContext(record,ctx);await ctx.record(source);
      assert.deepEqual(forms[1].fields.map(x=>x.label),['Hours','Minutes','YYYY-MM-DD']);
      return queued[0];
    };
    assert.deepEqual(await run(['1','30','2026-12-20']),['2026-12-20',90,'h2h','widget']);
    assert.deepEqual(await run(['','45','2026-12-20'],'nwp'),['2026-12-20',45,'h2h','nwp']);
    assert.deepEqual(await run(['24','0','2026-12-20']),['2026-12-20',1440,'h2h','widget']);
    for(const v of [['0','0','2026-12-20'],['1','60','2026-12-20'],['24','1','2026-12-20'],['-1','30','2026-12-20'],['1.5','0','2026-12-20'],['1','0','2026-12-21']])await assert.rejects(run(v),/Enter 0–24 hours/);
  }
});

test('legacy Drive backup cannot upload or restore widget pairing credentials, even through a pull or stale queue',async()=>{
  const code=html.split('const drivePrivateKey=')[1].split('function bridgeCard()')[0];
  const secret='pp-widget-connection',cache={[secret]:{cfg:{token:'test-only'},_u:2},ordinary:{x:1,_u:2}};
  const DQ=new Set([secret]),out=[];
  const ctx=context({cache,DQ,dirty:new Set(),driveOn:()=>true,bcall:async(op,args)=>{if(op==='load')return {docs:{[secret]:{cfg:{token:'old'},_u:99}}};out.push(args.docs)},lsSave(){},setStatus(){},AXACCT:null,dTimer:null,DSYNC:{},render(){},scrollTo(){},main:{contains:()=>false},clearTimeout(){},setTimeout:()=>0});
  vm.runInContext('const drivePrivateKey='+code,ctx);
  await ctx.drivePull();
  assert.equal(cache[secret].cfg.token,'test-only');
  assert.ok(DQ.has('ordinary'));
  await ctx.drivePush();
  assert.equal(out.length,1);
  assert.deepEqual(Object.keys(out[0]),['ordinary']);
  assert.equal(DQ.size,0);
});

test('native shortcut logs separate hours and minutes without invoking any Scriptable alerts',async()=>{
  for(const file of ['widgets/axis-pioneering.js','widgets/staging/AXIS-Pioneer-Staging.js'].filter(f=>fs.existsSync(path.join(root,f)))){
    const script=fs.readFileSync(path.join(root,file),'utf8');
    const quick='async function quickRecord'+script.split('async function quickRecord')[1].split('async function menu')[0];
    const queued=[],syncCalls=[];
    const ctx=context({cfg:{},validateConfig:()=>true,td:'2026-12-20',cats:{'Group ministry':'h2h','Letter writing':'letter'},msg:'AXIS connected',enqueue:async(...a)=>queued.push(a),sync:async(quiet)=>syncCalls.push(quiet)});
    vm.runInContext(quick,ctx);
    assert.match(await ctx.quickRecord('AXIS|1|30|Letter writing'),/Saved 1h 30m/);
    assert.deepEqual(queued,[['2026-12-20',90,'letter','widget']]);
    assert.deepEqual(syncCalls,[true]);
    ctx.msg='Offline / sync waiting';
    assert.match(await ctx.quickRecord('AXIS|0|45|Group ministry'),/Queued for retry/);
    for(const input of [null,'AXIS|0|0|Group ministry','AXIS|1|60|Group ministry','AXIS|24|1|Group ministry','AXIS|-1|0|Group ministry','AXIS|1.5|0|Group ministry','AXIS|1|0|toString','AXIS|1|0|Unknown'])await assert.rejects(ctx.quickRecord(input));
    assert.equal(queued.length,2);
    const expected=file.includes('staging')?'AXIS Record Test Time':'AXIS Record Time';
    assert.ok(script.includes('shortcuts://run-shortcut?name='));
    assert.ok(script.includes('encodeURIComponent("'+expected+'")'));
    const tail=script.slice(script.indexOf('if(config.runsInWidget){await sync();Script.setWidget'));
    const output=[];
    const run=context({config:{runsInWidget:false,runsWithSiri:true},args:{shortcutParameter:'AXIS|1|30|Letter writing'},quickRecord:ctx.quickRecord,Script:{setShortcutOutput:x=>output.push(x),complete(){}},menu:()=>assert.fail('Shortcut opened Scriptable menu')});
    await vm.runInContext('(async()=>{'+tail+'})()',run);
    assert.match(output[0],/Saved 1h 30m/);
  }
});
