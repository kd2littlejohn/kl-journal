"""Redwood calendar: real UI, legacy records, recurrence, edits, filtering and phone fit."""
from playwright.sync_api import sync_playwright
from axlib import APP

with sync_playwright() as p:
    browser = p.chromium.launch()
    for width in (320, 390, 768):
        ctx = browser.new_context(viewport={"width":width,"height":844}, service_workers="block", timezone_id="America/New_York")
        ctx.route(lambda u: "fonts.g" in u or "accounts.google.com" in u or "script.google.com" in u, lambda r:r.abort())
        pg=ctx.new_page()
        pg.clock.install(time="2026-12-06T09:00:00")
        pg.goto(APP)
        pg.wait_for_timeout(1000)
        pg.evaluate("""()=>{const P=ppDefaults(true);P.job.title='Second job';P.job.match='second job';P.meet=[];cache.settings={pp:P};cache['pp-2027-01']={ym:'2027-01',s:[{id:'legacy',k:'job',d:'2027-01-03',t:'07:00',m:720,st:'done',a:12}],appr:false,del:[],conf:[],alt:[],note:[]};ppGather=async()=>({shift:[],src:'calendar',calOk:true,job:[],ev:[],fam:[],tk:[]});S.tab='today';S.seg='month';S.month='2027-01';S.mday='2027-01-05';render()}""")
        assert pg.locator(".rw-card").inner_text().find("12h / 48h")>=0
        pg.click("[data-rwnew]")
        pg.fill("#rw-form [name=title]","Training")
        pg.fill("#rw-form [name=start]","08:00")
        pg.fill("#rw-form [name=end]","16:00")
        pg.select_option("#rw-form [name=repeat]","weekly")
        pg.fill("#rw-form [name=until]","2027-01-19")
        assert pg.locator("#rw-form").evaluate("(e)=>e.scrollWidth<=e.clientWidth+2")
        assert pg.evaluate("document.documentElement.scrollWidth<=innerWidth+2")
        pg.click("#rw-form [type=submit]")
        pg.wait_for_timeout(300)
        assert pg.evaluate("rwSessions().filter(s=>s.title==='Training').length") == 3
        assert pg.evaluate("ppStats('2027-01').jobPlan") == 24
        pg.click("[data-rwedit]")
        pg.fill("#rw-form [name=end]","17:00")
        pg.click("#rw-form [type=submit]")
        pg.wait_for_timeout(300)
        assert pg.evaluate("ppStats('2027-01').jobPlan") == 25
        pg.click("[data-rwfilter]")
        assert pg.evaluate("rwMergeEvents([{id:'other',t:'Other',s:'2027-01-05T08:00:00'}],'2027-01-05',true).every(x=>x.redwood)")
        assert pg.evaluate("rwDraftConflict({id:'x',k:'job',d:'2027-01-05',t:'09:00',m:60},{shift:[],src:'calendar'},null).includes('Redwood')")
        assert pg.evaluate("rwDraftConflict({id:'x',k:'job',d:'2027-01-06',t:'09:00',m:60},{shift:['2027-01-06'],src:'calendar'},null).includes('A-Shift')")
        ctx.close()
    browser.close()
print("Redwood phone/tablet calendar tests passed")
