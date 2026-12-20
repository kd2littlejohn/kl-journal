const test=require('node:test'), assert=require('node:assert/strict'), vm=require('node:vm'), fs=require('node:fs');
const html=fs.readFileSync(require('node:path').join(__dirname,'../../index.html'),'utf8');
function harness(){
 const c=vm.createContext({document:{addEventListener(){}},AXLOCKED:false,wsOwnerDefaults:()=>true,axModOn:()=>true,shiftOn:()=>false,cache:{},setDef:{},S:{},esc:s=>String(s),fmtDate:s=>s,today:()=> '2026-12-20', save(){},get(k,d){return c.cache[k]??(c.cache[k]=d)},structuredClone,console});
 vm.runInContext(`const parse=d=>new Date(d+'T00:00:00'),ymd=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-'),addDays=(d,n)=>{const x=parse(d);x.setDate(x.getDate()+n);return ymd(x)};`+html.slice(html.indexOf('const PPCOL='),html.indexOf('// ---------- reading the person\'s world'))+html.slice(html.indexOf('const ppMeetOn='),html.indexOf('// ---------- the scheduling engine'))+html.slice(html.indexOf('function ppActual('),html.indexOf('function ppYear('))+html.slice(html.indexOf('function ppTitle('),html.indexOf('const ppGSig=')),c);
 return c;
}
const run=(c,s)=>vm.runInContext(s,c);
test('legacy job data retains hours and old recognition; Redwood is the display label',()=>{
 const c=harness();assert.equal(run(c,`cache.settings={pp:ppDefaults(true)};cache.settings.pp.job.title='Second job';cache.settings.pp.job.match='second job';cache['pp-2027-01']={s:[{id:'old',k:'job',d:'2027-01-01',m:720,t:'07:00',st:'done',a:12}]};ppS().job.title`),'Redwood');
 assert.equal(run(c,"ppStats('2027-01').jobDone"),12);assert.equal(run(c,"ppStats('2027-01').jobMin"),48);assert.equal(run(c,"ppReRx(ppS().job.match).test('Redwood')&&ppReRx(ppS().job.match).test('Second job')"),true)
});
test('repeat dates across months and leap years; one-year limit',()=>{
 const c=harness();assert.equal(run(c,"rwDates('2027-01-31','monthly','2027-04-30').join(',')"),'2027-01-31,2027-03-31');assert.equal(run(c,"rwDates('2027-01-25','weekly','2027-02-08').join(',')"),'2027-01-25,2027-02-01,2027-02-08');assert.equal(run(c,"rwDates('2027-01-01','daily','2029-01-01').length"),0)
});
test('calendar deduplicates synced Redwood and filters out other events',()=>{
 const c=harness();assert.equal(run(c,`cache['pp-2027-01']={s:[{id:'one',gid:'g1',k:'job',d:'2027-01-03',t:'07:00',m:720,st:'planned'}]};rwMergeEvents([{id:'g1',t:'Second job',s:'2027-01-03T07:00:00'},{id:'other',t:'Other',s:'2027-01-03T09:00:00'}],'2027-01-03',true).map(e=>e.id).join(',')`),'rw-one')
});
test('A-Shift overlap and previous-day Redwood overlap are detected; adjacent short shifts allowed',()=>{
 const c=harness();assert.match(run(c,`rwDraftConflict({d:'2027-01-04',t:'06:00',m:120,k:'job'},{shift:['2027-01-03'],src:'calendar'})`),/A-Shift/);
 assert.match(run(c,`cache['pp-2027-01']={s:[{id:'overnight',k:'job',d:'2027-01-03',t:'22:00',m:480,st:'planned'}]};rwDraftConflict({d:'2027-01-04',t:'05:00',m:120,k:'job'},{shift:[],src:'calendar'})`),/Redwood/);
 assert.equal(run(c,`rwDraftConflict({d:'2027-01-04',t:'06:00',m:120,k:'job'},{shift:[],src:'calendar'})`),'')
});
