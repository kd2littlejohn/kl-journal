"""Redwood calendar: real UI, legacy records, recurrence, edits, filtering and phone fit."""
from playwright.sync_api import sync_playwright
from axlib import APP

with sync_playwright() as p:
    browser = p.chromium.launch()
    for width in (320, 390, 768):
        ctx = browser.new_context(viewport={"width":width,"height":844}, service_workers="block", timezone_id="America/New_York")
        ctx.route(lambda u: "fonts.g" in u or "accounts.google.com" in u or "script.google.com" in u, lambda r:r.abort())
        # Load the same legacy local records the app would restore on startup.
        ctx.add_init_script("""if (!localStorage.getItem('anchors-journal-v1')) {
          const ym='2027-01';
          localStorage.setItem('anchors-journal-v1', JSON.stringify({
            settings:{goals:{},notes:'',modules:{spiritual:true},
              pp:{on:true,job:{title:'Second job',match:'second job'},meet:[]}},
            ['pp-'+ym]:{ym,s:[{id:'legacy',k:'job',d:'2027-01-03',
              t:'07:00',m:720,st:'done',a:12}],appr:false,del:[],conf:[],alt:[],note:[]}
          }));
        }""")
        pg = ctx.new_page()
        dialogs = []
        def confirm_local_save(dialog):
            dialogs.append(dialog.message)
            dialog.accept()
        pg.on("dialog", confirm_local_save)
        pg.clock.install(time="2027-01-05T09:00:00-05:00")
        pg.goto(APP)
        pg.click('nav.tabs button[data-tab=today]')
        pg.click('[data-seg=month]')
        pg.click('[data-mday="2027-01-05"]')
        card = pg.locator(".rw-card")
        assert "12h / 48h" in card.inner_text()
        pg.click("[data-rwnew]")
        pg.fill("#rw-form [name=title]","Training")
        pg.fill("#rw-form [name=start]","08:00")
        pg.fill("#rw-form [name=end]","16:00")
        pg.select_option("#rw-form [name=repeat]","weekly")
        pg.fill("#rw-form [name=until]","2027-01-19")
        assert pg.locator("#rw-form").evaluate("(e)=>e.scrollWidth<=e.clientWidth+2")
        assert pg.evaluate("document.documentElement.scrollWidth<=innerWidth+2")
        pg.click("#rw-form [type=submit]")
        pg.wait_for_function("""() => !document.querySelector('#rw-form') ||
            !document.querySelector('#rw-form [type=submit]').disabled""")
        assert not pg.locator("#rw-form").count(), pg.locator(".rw-msg").inner_text()
        assert pg.evaluate("rwSessions().filter(s=>s.title==='Training').length") == 3
        assert pg.evaluate("ppStats('2027-01').jobPlan") == 24
        pg.click("[data-rwedit]")
        pg.fill("#rw-form [name=end]","17:00")
        pg.click("#rw-form [type=submit]")
        pg.wait_for_function("""() => !document.querySelector('#rw-form') ||
            !document.querySelector('#rw-form [type=submit]').disabled""")
        assert not pg.locator("#rw-form").count(), pg.locator(".rw-msg").inner_text()
        assert pg.evaluate("ppStats('2027-01').jobPlan") == 25
        assert pg.evaluate("rwSessions().filter(s=>s.title==='Training').map(s=>[s.d,s.m]).sort()") == [
            ["2027-01-05", 540], ["2027-01-12", 480], ["2027-01-19", 480]
        ]
        pg.click("[data-rwfilter]")
        assert pg.locator("[data-rwfilter]").get_attribute("aria-pressed") == "true"
        assert pg.evaluate("rwMergeEvents([{id:'other',t:'Other',s:'2027-01-05T08:00:00'}],'2027-01-05',true).map(x=>x.t)") == ["Redwood · Training"]
        assert pg.evaluate("rwDraftConflict({id:'x',k:'job',d:'2027-01-05',t:'09:00',m:60},{shift:[],src:'calendar'},null).includes('Redwood')")
        assert pg.evaluate("rwDraftConflict({id:'x',k:'job',d:'2027-01-06',t:'09:00',m:60},{shift:['2027-01-06'],src:'calendar'},null).includes('A-Shift')")
        assert dialogs == [
            "Google Calendar could not be fully checked. Save to AXIS using the available schedule?"
        ] * 2
        assert "37h / 48h" in card.inner_text()
        pg.click("[data-rwdel]")
        pg.click("[data-rwdel]")
        assert "28h / 48h" in card.inner_text()
        assert "12h / 48h" in card.inner_text()
        assert pg.evaluate("ppStats('2027-01').jobPlan")==16
        print(f"PASS Redwood calendar at {width}px", flush=True)
        ctx.close()
    browser.close()
print("Redwood phone/tablet calendar tests passed")
