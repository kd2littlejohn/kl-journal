const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync(require('node:path').join(__dirname,'../../index.html'),'utf8');
const source=html.slice(html.indexOf('const QUIET_KEY='),html.indexOf('async function start(){\n'));
const date=s=>new Date(s+'T00:00:00Z');
const addDays=(s,n)=>new Date(date(s).valueOf()+n*86400000).toISOString().slice(0,10);
const store=new Map();
const make=(account='a')=>{
  const doc={conf:[{k:'trade',d:'2027-01-20',t:'Trade'},{k:'trade',d:'2027-01-20',t:'Trade'},{k:'trade',d:'2027-01-01',t:'Expired'},{k:'hours',t:'Hours'}],note:['Note'],s:[]};
  const c={AXLOCKED:false,ppOn:()=>true,ppYM:d=>d.slice(0,7),today:()=> '2027-01-06',ppS:()=>({feat:{},fix:{}}),cache:{'pp-2027-01':doc,'pp-2026-12':doc},ppStats:()=>({proj:0,min:50,plan:52,jobDone:0,jobPlan:0,jobMin:48}),ppDays:()=>[],weekStart:s=>s,addDays,ppLive:()=>true,capHash:s=>Buffer.from(s).toString('hex'),nsk:k=>k+'-'+account,localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v)},document:{addEventListener(){}},esc:String,ppMonthName:s=>s,findTask:()=>null,ntOn:()=>false,NT:{unread:0}};
  vm.createContext(c);vm.runInContext(source,c);return c;
};
test('deduplicates and expires past warnings without changing scheduling data',()=>{
  const c=make();assert.equal(c.quietPlannerItems().length,3);assert.equal(c.cache['pp-2027-01'].conf.length,4);
});
test('dismissal persists through a new context and is account-scoped; changed alert is new',()=>{
  const c=make();const state=c.quietState();for(const n of c.quietPlannerItems())state.dismissed[n.id]=Date.now();c.quietSave(state);
  const reloaded=make();assert.equal(reloaded.quietUnread(),0);assert.equal(reloaded.quietPlannerSummary('2027-01'),'');
  reloaded.cache['pp-2027-01'].conf.push({k:'trade',d:'2027-01-20',t:'Changed'});assert.equal(reloaded.quietUnread(),1);
  assert.equal(make('b').quietUnread(),3);
});
test('reminder identities deduplicate across reloads and age out',()=>{
  const c=make('c'),r={id:'task',at:Date.now(),t:'Private title'};assert.equal(c.quietRecordReminders([r,r]).length,1);
  assert.equal(make('c').quietRecordReminders([r]).length,0);assert.equal(c.quietReminders().length,1);
  assert.ok(![...store.values()].some(x=>x.includes(r.t)));
  const state=c.quietState();state.reminders.old={source:'task',at:Date.now()-8*86400000};c.quietSave(state);assert.equal(c.quietReminders().length,1);
});
