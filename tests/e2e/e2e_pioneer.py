# Browser tests: AXIS Pioneer Planner.
# Part A runs the app on its own (no account) to check the scheduling engine against the real January–April 2027
# A-Shift dates, the tracking maths, Smart Capture, reminders, offline use and the layout on phone and desktop.
# Part B signs in as the owner against the real backend to check Google Calendar sync and family "Busy" sharing.
import json, os, sys, urllib.request
sys.path.insert(0, os.path.dirname(__file__))
from playwright.sync_api import sync_playwright
from axlib import APP, new_ctx, sign_in, api

PRE = "const A=window.AXPP;const {ppT,ppSStart,ppSEnd,ppDim,ppDays,ppSY,ppSYMonths,ppPlan,ppDefaults,ppIsMin,ppOv,ppActual,ppStats,ppYear,ppDoc,ppFind,ppKey,ppS,ppSave,ppGenerate,ppApprove,ppCalSync,ppShareSync,ppMove,ppSetStatus,ppReminders,ppDetect,ppSuggest,parse,addDays,weekStart}=A;const CAPDEST=A.capDest(),PPSYNC=A.sync();"
def wrap(js): return "async (arg)=>{" + PRE + " return await (" + js + ")(arg)}"
SHOTS = os.environ.get('SHOTS', '/tmp/shots'); os.makedirs(SHOTS, exist_ok=True)
F = [0]; N = [0]
def chk(name, ok, info=''):
    N[0] += 1
    if not ok: F[0] += 1
    print(('OK   ' if ok else 'FAIL ') + name + ('' if ok else ' ' + str(info)[:700]), flush=True)

# A-Shift days from the Fire Department calendar (Dec 2026 – Apr 2027), with the shift trades as they appear there
SHIFT = '2026-12-20 2026-12-22 2026-12-24 2026-12-31 2027-01-02 2027-01-04 2027-01-06 2027-01-08 2027-01-15 2027-01-17 2027-01-19 2027-01-21 2027-01-23 2027-01-30 2027-02-01 2027-02-03 2027-02-05 2027-02-07 2027-02-14 2027-02-16 2027-02-18 2027-02-20 2027-02-22 2027-03-01 2027-03-03 2027-03-05 2027-03-07 2027-03-09 2027-03-16 2027-03-18 2027-03-20 2027-03-22 2027-03-24 2027-03-31 2027-04-02 2027-04-04 2027-04-06 2027-04-08 2027-04-15 2027-04-17 2027-04-19 2027-04-21 2027-04-23 2027-04-30 2027-05-02 2027-05-04'.split()
TRADE = {'2026-12-20': 'OFF Skippy Working', '2026-12-25': 'Time trade working', '2027-01-15': 'Time trade Capt Hayes', '2027-01-16': 'Time trade Capt Hayes', '2027-01-17': 'Time trade Capt Hayes'}
CX = {'shift': SHIFT, 'trade': TRADE, 'ev': [], 'ld': [], 'job': [], 'fam': [], 'tk': [], 'src': 'calendar', 'at': 1}

ENGINE = r"""(cx)=>{const out={},P=ppDefaults(true),HR=3600000,M=60000;
  const ash=cx.shift.map(d=>[ppT(d,'07:00'),ppT(addDays(d,1),'07:00'),d]);
  for(const ym of ['2027-01','2027-02','2027-03','2027-04']){const r=ppPlan(ym,cx,[],P,{today:'2026-12-06'}),v=[];
    const S=r.s,min=S.filter(s=>ppIsMin(s)),job=S.filter(s=>s.k==='job'),rec=S.filter(s=>s.k==='recovery');
    S.forEach(s=>{if(s.k==='recovery')return;const a=ppSStart(s),b=ppSEnd(s);
      ash.forEach(([x,y,d])=>{if(a<y+30*M&&x-30*M<b)v.push('overlaps A-Shift '+d+': '+s.k+' '+s.d+' '+s.t);
        if(ppIsMin(s)&&a>=y&&a<y+30*M+4*HR)v.push('ministry inside rest after A-Shift '+d+': '+s.d+' '+s.t);
        if(s.k==='job'&&s.m>=1440&&((a>=y&&a-y<24*HR)||(x>=b&&x-b<24*HR)))v.push('24h job back to back with A-Shift '+d+': '+s.d)});
      if(ppIsMin(s)){const wd=parse(s.d).getDay();if(wd===2&&ppOv(a,b,ppT(s.d,'18:30'),ppT(s.d,'21:00')))v.push('overlaps midweek meeting '+s.d);
        if(wd===0&&ppOv(a,b,ppT(s.d,'09:30'),ppT(s.d,'12:00')))v.push('overlaps weekend meeting '+s.d);
        if(cx.trade[s.d])v.push('ministry on a trade day '+s.d);
        if(rec.some(x=>x.d===s.d))v.push('ministry on a recovery day '+s.d);
        if(job.some(j=>j.d===s.d))v.push('ministry on a second-job day '+s.d)}});
    for(let i=0;i<min.length;i++)for(let j=i+1;j<min.length;j++)if(min[i].d===min[j].d&&ppOv(ppSStart(min[i]),ppSEnd(min[i])+60*M,ppSStart(min[j]),ppSEnd(min[j])+60*M))v.push('sessions without a break '+min[i].d);
    const long=job.filter(j=>j.m>=1440).map(j=>[ppSStart(j),ppSEnd(j)]);for(let i=0;i<long.length;i++)for(let j=i+1;j<long.length;j++){const [a,b]=long[i],[c,d]=long[j];if(a<d+24*HR&&c<b+24*HR)v.push('two 24h job shifts in a row')}
    const dayH={};min.forEach(s=>{dayH[s.d]=(dayH[s.d]||0)+s.m/60});Object.entries(dayH).forEach(([d,h])=>{if(h>P.dayMax)v.push('too much in one day '+d)});
    const weeks=[...new Set(ppDays(ym).map(d=>weekStart(d)))].map(w=>[...Array(7)].map((_,i)=>addDays(w,i)).filter(d=>d.slice(0,7)===ym)).filter(w=>w.length>=4);
    const recWeeks=weeks.filter(w=>rec.some(x=>w.includes(x.d))).length,noteWeeks=r.note.filter(t=>/no unscheduled off-duty day/.test(t)).length;
    const smpw=min.filter(s=>s.k==='smpw');
    out[ym]={v,total:r.total,job:r.job,jobs:job.map(j=>j.d+' '+j.t+' '+(j.m/60)+'h'),smpw:smpw.length,smpwTent:smpw.every(s=>s.st==='tentative'&&s.m===120),
      recWeeks,weeks:weeks.length,noteWeeks,conf:r.conf.map(c=>c.t),note:r.note,cong:min.filter(s=>s.k==='cong').length,pers:min.filter(s=>s.k==='personal').length,
      tueTen:min.some(s=>parse(s.d).getDay()===2&&s.k==='cong'),sunAfter:min.filter(s=>parse(s.d).getDay()===0).map(s=>s.t)}}
  return out}"""

def part_a(b):
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, service_workers='block', timezone_id='America/New_York')
    ctx.route(lambda u: 'fonts.g' in u or 'accounts.google.com' in u or 'script.google.com' in u, lambda r: r.abort())
    pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.clock.install(time='2026-12-06T09:00:00')
    pg.goto(APP); pg.wait_for_timeout(2500)
    E = lambda js, *a: pg.evaluate(wrap(js), *a)
    # ---- engine on the real shift calendar ----
    R = E(ENGINE, CX)
    for ym, r in R.items():
        print('   ', ym, '· ministry', r['total'], 'h · second job', r['job'], 'h', r['jobs'], '· SMPW', r['smpw'], '· congregation', r['cong'], '· personal', r['pers'], '· recovery weeks', str(r['recWeeks']) + '/' + str(r['weeks']), r['conf'] or '', flush=True)
        chk(ym + ': no ministry or second job during A-Shift, its commute or the rest after it; no 24h shifts back to back; no meeting, trade, recovery-day or no-break overlaps', not r['v'], r['v'])
        chk(ym + ': at least the 50-hour minimum is planned, or the shortfall is explained with options', r['total'] >= 50 or any('minimum' in c for c in r['conf']), r)
        chk(ym + ': 48 second-job hours as 24-hour shifts, or the gap is explained', r['job'] >= 48 or any('Second job' in c for c in r['conf']), r)
        chk(ym + ': a recovery day every week where feasible (or a note saying why not)', r['recWeeks'] + r['noteWeeks'] >= r['weeks'], r)
        chk(ym + ': SMPW proposed only as tentative two-hour blocks, at most four', r['smpw'] <= 4 and r['smpwTent'], r)
        chk(ym + ': nothing on Tuesday (no congregation arrangement); Sunday ministry starts after the 10:00 meeting', not r['tueTen'] and all(t >= '12:00' for t in r['sunAfter']), r)
    chk('Jan 2027: the Capt Hayes time trade (Jan 15–17) is flagged for you to confirm, not guessed', any('Capt Hayes' in c for c in R['2027-01']['conf']))
    chk('Jan 2027: 52 hours planned', R['2027-01']['total'] >= 52, R['2027-01']['total'])
    det = E("""(cx)=>{const a=JSON.stringify(ppPlan('2027-02',cx,[],ppDefaults(true),{today:'2026-12-06'}).s.map(s=>[s.k,s.d,s.t,s.m]));const b=JSON.stringify(ppPlan('2027-02',cx,[],ppDefaults(true),{today:'2026-12-06'}).s.map(s=>[s.k,s.d,s.t,s.m]));return a===b}""", CX)
    chk('the same calendar always gives the same plan', det)
    # ---- calendar maths ----
    chk('February 2027 has 28 days; February 2028 (leap year) has 29', E("()=>[ppDim('2027-02'),ppDim('2028-02'),ppDays('2028-02').slice(-1)[0]].join()") == '28,29,2028-02-29')
    chk('service year runs September–August', E("()=>[ppSY('2026-09-01'),ppSY('2027-08-31'),ppSY('2027-09-01'),ppSYMonths(2026)[0],ppSYMonths(2026)[11]].join()") == '2026,2026,2027,2026-09,2027-08')
    chk('a 24-hour shift ends at 07:00 the next morning, even across the March 14 clock change', E("()=>[ppSEnd({d:'2027-03-13',t:'07:00',m:1440}),ppSEnd({d:'2027-01-11',t:'07:00',m:1440})].map(x=>new Date(x).toString().slice(4,21)).join(' | ')") == 'Mar 14 2027 07:00 | Jan 12 2027 07:00')
    chk('the leap-day month plans cleanly', E("(cx)=>{const c=Object.assign({},cx,{shift:['2028-02-01','2028-02-03','2028-02-05','2028-02-07','2028-02-09','2028-02-16','2028-02-18','2028-02-20','2028-02-22','2028-02-24'],trade:{}});const r=ppPlan('2028-02',c,[],ppDefaults(true),{today:'2028-01-20'});return r.s.some(s=>s.d==='2028-02-29')||r.s.length>0}", CX))
    # ---- hours: planned vs actual, no double counting ----
    acc = E("""()=>{const L=[{k:'cong',d:'2027-01-11',t:'10:00',m:120,st:'done',a:2},{k:'log',d:'2027-01-11',t:'11:00',timed:true,m:120,st:'done',a:2},{k:'smpw',d:'2027-01-12',t:'13:00',m:120,st:'partial',a:1.5},
      {k:'log',d:'2027-01-12',t:'',m:60,st:'done',a:1},{k:'cong',d:'2027-01-13',t:'10:00',m:120,st:'missed',a:0},{k:'personal',d:'2027-01-14',t:'15:00',m:60,st:'planned'},{k:'job',d:'2027-01-11',t:'07:00',m:1440,st:'done',a:24}];return ppActual(L)}""")
    chk('overlapping ministry entries count once; missed, planned and work hours don’t count (2+1 overlap → 3, +1.5 partial, +1 logged = 5.5)', acc == 5.5, acc)
    # ---- the planner screen ----
    E("(cx)=>{window.__ppGather=async()=>JSON.parse(JSON.stringify(cx))}", CX)
    pg.click('nav.tabs button:has-text("Spiritual")'); pg.wait_for_timeout(500)
    href = pg.locator('.sptext a').first.get_attribute('href')
    chk('“Open today’s text” uses a jw.org finder link (opens JW Library, like Bible reading) for the right date', href == 'https://www.jw.org/finder?wtlocale=E&prefer=lang&alias=daily-text&date=20261206', href)
    chk('Spiritual Life shows the Pioneer Planner for the owner', pg.locator('[data-ppopen]').count() >= 1)
    pg.locator('[data-ppopen]').first.click(); pg.wait_for_timeout(500)
    chk('the planner opens on this month', 'December 2026' in pg.inner_text('#main'))
    pg.click('[data-ppm="1"]'); pg.wait_for_timeout(300)
    pg.click('[data-ppgen4]'); pg.wait_for_timeout(2500)
    t = pg.inner_text('#main')
    chk('“Plan Jan–Apr 2027” proposes four months and opens January', 'January 2027' in t and E("()=>['2027-01','2027-02','2027-03','2027-04'].every(m=>ppDoc(m).s.length>10)"))
    chk('January is a proposal until approved', 'This is a proposal' in t and pg.locator('[data-ppappr]').count() == 1)
    chk('the calendar week starts on Sunday (Jan 1, 2027 is a Friday: 5 blank days before it)', pg.locator('.ppgrid .ppdh').first.inner_text() == 'S' and pg.locator('.ppgrid .ppdh').nth(1).inner_text() == 'M' and pg.locator('.ppgrid .ppc.emp').count() == 5)
    chk('week view runs Sunday to Saturday', E("()=>[parse(weekStart('2027-01-13')).getDay(),weekStart('2027-01-13'),weekStart('2027-01-17')].join()") == '0,2027-01-10,2027-01-17')
    chk('the month calendar shows A-Shift days in red', pg.locator('[data-ppday="2027-01-02"] .ppb').first.get_attribute('style').find('#c0392b') >= 0)
    chk('colour key: A-Shift, second job, congregation, SMPW, personal, recovery', all(x in t for x in ['A-Shift', 'Second job', 'Congregation ministry', 'SMPW', 'Personal ministry', 'Recovery & family']))
    pg.click('[data-ppday="2027-01-16"]'); pg.wait_for_timeout(400)
    dp = pg.inner_text('.ppday')
    chk('a trade day explains itself and asks: working or off?', 'Capt Hayes' in dp and pg.locator('[data-ppfix="2027-01-16:work"]').count() == 1)
    pg.click('[data-ppfix="2027-01-16:off"]'); pg.wait_for_timeout(300)
    chk('…and the answer is kept (no shift date is invented)', E("()=>ppS().fix['2027-01-16']") == 'off')
    pg.click('[data-ppappr="2027-01"]'); pg.wait_for_timeout(600)
    chk('approving makes proposed sessions planned (SMPW stays tentative)', E("()=>{const s=ppDoc('2027-01').s;return ppDoc('2027-01').appr&&!s.some(x=>x.st==='proposed')&&s.filter(x=>x.k==='smpw').every(x=>x.st==='tentative')}"))
    ics = E("()=>{const t=ppIcs('2027-01'),n=ppDoc('2027-01').s.filter(s=>['cong','smpw','personal','job'].includes(s.k)).length;return {ev:(t.match(/BEGIN:VEVENT/g)||[]).length,n,ok:/^BEGIN:VCALENDAR/.test(t)&&/UID:pp-/.test(t)&&/SMPW \\(tentative\\)|SMPW/.test(t)}}")
    chk('approved month exports as an .ics file, one event per session with a stable id', ics['ok'] and ics['ev'] == ics['n'] and ics['n'] > 0, ics)
    first = E("()=>ppDoc('2027-01').s.filter(s=>s.k==='cong').sort((a,b)=>a.d<b.d?-1:1)[0]")
    pg.click('[data-ppday="%s"]' % first['d']); pg.wait_for_timeout(300)
    pg.click('[data-ppset="%s:done"]' % first['id']); pg.wait_for_timeout(300)
    chk('marking a session completed records its planned length as actual hours', E("(id)=>ppFind(id).s.a", first['id']) == 2 and E("()=>ppStats('2027-01').act") == 2)
    pg.click('[data-ppedit="%s"]' % first['id']); pg.wait_for_timeout(200)
    pg.fill('[data-ppf=a][data-id="%s"]' % first['id'], '1.5'); pg.press('[data-ppf=a][data-id="%s"]' % first['id'], 'Tab'); pg.wait_for_timeout(300)
    chk('actual hours can be adjusted (1.5 of 2)', E("()=>ppStats('2027-01').act") == 1.5)
    pg.fill('[data-ppf=d][data-id="%s"]' % first['id'], '2027-01-15'); pg.dispatch_event('[data-ppf=d][data-id="%s"]' % first['id'], 'change'); pg.wait_for_timeout(300)
    chk('moving a session onto an A-Shift day is refused', E("(id)=>ppFind(id).s.d", first['id']) == first['d'])
    smp = E("()=>ppDoc('2027-01').s.find(s=>s.k==='smpw')")
    if smp:
        pg.click('[data-ppday="%s"]' % smp['d']); pg.wait_for_timeout(300)
        pg.click('[data-ppset="%s:confirmed"]' % smp['id']); pg.wait_for_timeout(300)
        chk('a tentative SMPW block can be confirmed', E("(id)=>ppFind(id).s.st", smp['id']) == 'confirmed')
    nxt = E("()=>ppDoc('2027-01').s.filter(s=>s.k==='cong'&&s.st==='planned').sort((a,b)=>a.d<b.d?-1:1)[0]")
    pg.click('[data-ppday="%s"]' % nxt['d']); pg.wait_for_timeout(300)
    before = E("()=>ppStats('2027-01').proj")
    pg.click('[data-ppset="%s:missed"]' % nxt['id']); pg.wait_for_timeout(400)
    chk('a missed session lowers the projection and is never rescheduled on its own', E("()=>ppStats('2027-01').proj") < before and E("()=>ppDoc('2027-01').s.filter(s=>s.st==='planned'||s.st==='proposed').every(s=>s.src!=='gen'||s.st!=='proposed')"))
    E("()=>{const P=ppS();P.planMonth=52;P.minMonth=200}"); pg.click('[data-ppm="0"]') if pg.locator('[data-ppm="0"]').count() else None
    pg.click('[data-ppview=week]'); pg.click('[data-ppview=month]'); pg.wait_for_timeout(300)
    chk('when the goal is out of reach, open times that fit are suggested with an Add button', pg.locator('[data-ppsug]').count() >= 1)
    n0 = E("()=>ppDoc('2027-01').s.length"); pg.locator('[data-ppsug]').first.click(); pg.wait_for_timeout(300)
    chk('…and nothing is added until you tap Add', E("()=>ppDoc('2027-01').s.length") == n0 + 1)
    E("()=>{const P=ppS();P.minMonth=50}")
    pg.click('[data-ppview=week]'); pg.wait_for_timeout(300)
    chk('week view lists each day', pg.locator('.ppwrow').count() == 7)
    pg.click('[data-ppview=month]'); pg.wait_for_timeout(200)
    regen = E("()=>{const s=ppDoc('2027-01').s;return {keep:s.filter(x=>['done','partial','missed','cancelled','confirmed'].includes(x.st)||x.ed).map(x=>x.id).sort()}}")
    pg.click('[data-ppgen="2027-01"]'); pg.wait_for_timeout(2000)
    chk('regenerating keeps completed, missed, confirmed and edited sessions', all(E("(id)=>!!ppFind(id)", i) for i in regen['keep']))
    st = pg.inner_text('.ppstats')
    chk('summary: actual, remaining, projected, SMPW, second job, service year', all(x in st for x in ['Actual', 'Remaining', 'Projected', 'SMPW', 'Second job', 'Service year']))
    # ---- Smart Capture ----
    caps = E("""()=>{const b='2027-01-12',f=s=>{const r=ppDetect(s,b);return r?r.recs.map(x=>[x.act,x.cat||'',x.h||0,x.d].join(';')).join('|'):''};
      return {smpw:f('Completed two hours of SMPW.'),job:f('Worked 24 hours at my second job.'),fs:f('Did three hours of field service.'),rv:f('Schedule a return visit Tuesday.'),miss:f('Missed Wednesday morning service.'),none:f('Bought milk and eggs.')}}""")
    chk('“Completed two hours of SMPW” → 2h SMPW today', caps['smpw'].startswith('log;smpw;2;2027-01-12'), caps)
    chk('“Worked 24 hours at my second job” → 24 second-job hours', caps['job'].startswith('job;;24;'), caps)
    chk('“Did three hours of field service” → 3h house-to-house', caps['fs'].startswith('log;h2h;3;'), caps)
    chk('“Schedule a return visit Tuesday” → a return visit next Tuesday', caps['rv'].startswith('plan;rv;1;2027-01-19'), caps)
    chk('“Missed Wednesday morning service” → last Wednesday', caps['miss'].startswith('miss;;0;2027-01-06'), caps)
    chk('ordinary notes are left alone', caps['none'] == '')
    flow = E("""()=>{const ctx={kind:'dump',date:'2027-01-12',key:'t1',id:'n1'},r=capAnalyze('Did three hours of field service.',ctx),it=r.items.find(i=>i.dest==='pp');if(!it)return {err:'no item'};
      const before=ppStats('2027-01').act;const created=capApply1([it],ctx);const after=ppStats('2027-01').act;const again=capAnalyze('Did three hours of field service.',ctx).items.find(i=>i.dest==='pp');
      capUndo(created);const undone=ppStats('2027-01').act;return {title:it.title,dest:CAPDEST[it.dest],before,after,dup:again&&again.prev&&!again.sel,undone}}""")
    chk('Smart Capture shows a Pioneer Planner preview before saving', flow.get('dest') == 'Pioneer Planner' and 'House-to-house' in flow.get('title', ''), flow)
    chk('…saving adds the hours (or completes the planned session)', flow.get('after', 0) > flow.get('before', 0), flow)
    chk('…the same note can’t be logged twice', flow.get('dup') is True, flow)
    chk('…and Undo puts it back', flow.get('undone') == flow.get('before'), flow)
    # ---- reminders ----
    rem = E("""()=>{const P=ppS();const all=ppReminders();const per={};all.forEach(r=>{const k=new Date(r.at).toDateString();per[k]=(per[k]||0)+1});
      Object.keys(P.notify).forEach(k=>{if(typeof P.notify[k]==='boolean')P.notify[k]=false});const off=ppReminders().length;Object.keys(P.notify).forEach(k=>{if(typeof P.notify[k]==='boolean')P.notify[k]=true});
      return {max:Math.max(0,...Object.values(per)),off,guilt:all.some(r=>/behind|failed|overdue|streak/i.test(r.t))}}""")
    chk('no more than two planner reminders a day, none guilt-inducing', rem['max'] <= 2 and not rem['guilt'], rem)
    chk('every reminder can be turned off', rem['off'] == 0, rem)
    # ---- home card ----
    pg.clock.set_fixed_time('2027-01-12T09:00:00'); pg.click('nav.tabs button >> nth=0'); pg.wait_for_timeout(600)
    chk('Home shows a compact Pioneer Planner card', pg.locator('.pphome').count() == 1 and 'remaining' in pg.inner_text('.pphome'))
    pg.screenshot(path=SHOTS + '/pp-home-phone.png', full_page=True)
    # ---- offline ----
    pg.locator('.pphome').click(); pg.wait_for_timeout(400)
    ctx.set_offline(True); E("()=>{window.__ppGather=async()=>{throw new Error('offline')}}")
    pg.click('[data-ppm="1"]'); pg.wait_for_timeout(200); pg.click('[data-ppgen]'); pg.wait_for_timeout(1500)
    chk('offline: regenerating February reuses the saved A-Shift snapshot', E("()=>ppDoc('2027-02').cx&&ppDoc('2027-02').cx.shift.includes('2027-02-01')&&ppDoc('2027-02').s.length>10"))
    chk('offline: plans are saved on the device', 'pp-2027-02' in E("()=>Object.keys(localStorage).map(k=>localStorage.getItem(k)||'').join('').slice(0,5e6)"))
    ctx.set_offline(False)
    # ---- layout ----
    pg.click('[data-ppm="-1"]'); pg.wait_for_timeout(300); pg.click('[data-ppday="2027-01-11"]'); pg.wait_for_timeout(300)
    pg.screenshot(path=SHOTS + '/pp-phone.png', full_page=True)
    over = E("()=>document.documentElement.scrollWidth-innerWidth")
    chk('phone layout: nothing spills off the screen', over <= 1, over)
    pg.set_viewport_size({'width': 1280, 'height': 900}); pg.wait_for_timeout(400)
    pg.screenshot(path=SHOTS + '/pp-desktop.png', full_page=True)
    chk('desktop layout: nothing spills off the screen', E("()=>document.documentElement.scrollWidth-innerWidth") <= 1)
    chk('no script errors', not errs, errs)
    ctx.close()

def part_b(b):
    ctx = new_ctx(b); pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    ok = sign_in(pg, 'kevin'); chk('owner signs in against the real backend', ok)
    E = lambda js, *a: pg.evaluate(wrap(js), *a)
    E("(cx)=>{window.__ppGather=async()=>JSON.parse(JSON.stringify(cx))}", CX)
    E("async()=>{const st=get('settings',setDef);}") if False else None
    E("async()=>{await ppGenerate('2027-03');ppApprove('2027-03')}"); pg.wait_for_timeout(400)
    evening = E("()=>{const c={};['2027-01','2027-02','2027-03','2027-04'].forEach(m=>ppDoc(m).s.filter(s=>ppIsMin(s)&&(s.t||'')>='17:00').forEach(s=>{const w=weekStart(s.d);c[w]=(c[w]||0)+1}));return Math.max(0,...Object.values(c))}")
    E("async()=>{await ppCalSync()}"); pg.wait_for_timeout(500)
    state = api('/__state'); want = E("()=>ppDoc('2027-03').s.filter(s=>['cong','smpw','personal','job'].includes(s.k)).length")
    cal = [e for e in state['calendar'] if 'pp:' in e['desc']]
    chk('approving puts each session on Google Calendar once (%d events)' % len(cal), len(cal) == want and want > 0, (len(cal), want))
    chk('…tentative SMPW is labelled tentative', any(e['title'] == 'SMPW (tentative)' for e in cal) or not any('SMPW' in e['title'] for e in cal))
    E("async()=>{await ppCalSync()}"); pg.wait_for_timeout(300)
    chk('syncing again makes no duplicates', len([e for e in api('/__state')['calendar'] if 'pp:' in e['desc']]) == want)
    s0 = E("()=>ppDoc('2027-03').s.find(s=>s.k==='cong')")
    E("(id)=>{ppMove(id,'t','14:00')}", s0['id']); E("async()=>{await ppCalSync()}"); pg.wait_for_timeout(300)
    ev = [e for e in api('/__state')['calendar'] if ('pp:' + s0['id']) in e['desc']]
    chk('moving a session moves its Google Calendar event (still one)', len(ev) == 1 and E("(id)=>ppFind(id).s.gid", s0['id']) == ev[0]['id'])
    E("(id)=>ppSetStatus(id,'cancelled')", s0['id']); E("async()=>{await ppCalSync()}"); pg.wait_for_timeout(300)
    chk('cancelling removes it from Google Calendar', not [e for e in api('/__state')['calendar'] if ('pp:' + s0['id']) in e['desc']])
    E("async()=>{const P=ppS();P.feat.share=true;ppSave();await ppShareSync()}"); pg.wait_for_timeout(800)
    fam = [e for e in api('/__state')['famEvents'] if e.get('auto') == 'pioneer']
    chk('family sharing posts approved times as locked “Busy” events with no details', len(fam) > 0 and all(not e.get('title') and e.get('vis') == 'busy' for e in fam), fam[:2])
    raw = json.dumps(api('/__state')['famEvents'])
    chk('…no ministry titles, categories or hours reach the family calendar', not any(w in raw for w in ['SMPW', 'Field service', 'House-to-house', 'Ministry']))
    E("async()=>{const P=ppS();P.feat.share=false;ppSave();await ppShareSync()}"); pg.wait_for_timeout(800)
    chk('turning sharing off removes them', not [e for e in api('/__state')['famEvents'] if e.get('auto') == 'pioneer'])
    pg.wait_for_timeout(2500)
    ids = E("()=>ppDoc('2027-03').s.slice(0,8).map(s=>s.id)"); store = api('/__state')['store']
    chk('the server never holds the plan in readable form (no session ids, categories or titles in the store)', not any(i in store for i in ids) and 'Field service' not in store and 'house-to-house' not in store.lower(), [i for i in ids if i in store])
    chk('no script errors (signed in)', not errs, errs)
    ctx.close()

with sync_playwright() as p:
    b = p.chromium.launch()
    part_a(b)
    part_b(b)
    b.close()
print('\n%d/%d passed' % (N[0] - F[0], N[0]))
sys.exit(1 if F[0] else 0)
