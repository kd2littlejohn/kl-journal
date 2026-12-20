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
