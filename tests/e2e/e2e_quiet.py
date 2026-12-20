"""Personal notification regression checks: no credentials, real app, simulated phone/tablet."""
import os
from playwright.sync_api import sync_playwright
from axlib import APP

with sync_playwright() as p:
    b = p.chromium.launch()
    for width, height in [(320, 700), (390, 844), (768, 1024)]:
        ctx = b.new_context(viewport={'width': width, 'height': height}, service_workers='block', timezone_id='America/New_York')
        ctx.route(lambda u: 'fonts.g' in u or 'accounts.google.com' in u or 'script.google.com' in u, lambda r: r.abort())
        # Seed the normal local data store before boot; keep it untouched on reload.
        ctx.add_init_script("""if (!localStorage.getItem('anchors-journal-v1')) {
          const ym='2027-01',d='2027-01-12',old='2026-12';
          localStorage.setItem('anchors-journal-v1',JSON.stringify({
            settings:{goals:{},notes:'',modules:{spiritual:true},pp:{on:true}},
            ['pp-'+ym]:{ym,s:[],appr:false,gen:1,conf:[{k:'trade',d,t:'Shift trade to confirm'},{k:'trade',d,t:'Shift trade to confirm'},{k:'hours',t:'Minimum hours not reached'},{k:'trade',d:'2027-01-02',t:'Past trade'}],note:['Planning note'],alt:[],del:[],cx:null,variant:''},
            ['pp-'+old]:{ym:old,s:[],conf:[{k:'trade',d:old+'-12',t:'Outdated'}],note:[],alt:[],del:[]}
          }));
        }""")
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.clock.install(time='2027-01-06T09:00:00')
        page.goto(APP)
        page.wait_for_timeout(2500)
        def open_planner():
            page.click('nav.tabs button[data-tab=spiritual]')
            page.locator('[data-ppopen]').first.click()
            page.locator('.sphead').wait_for()
        open_planner()
        page.locator('.quiet-summary').wait_for()
        assert page.locator('text=Things to look at').count() == 0
        assert page.evaluate('quietPlannerItems().length') == 3
        assert page.locator('.quiet-summary').evaluate('(el)=>el.getBoundingClientRect().height < 100 && el.scrollWidth <= el.clientWidth + 1')
        assert page.locator('[data-quiet-month]').evaluate('(el)=>el.getBoundingClientRect().height>=44 && el.getBoundingClientRect().width>=44')
        if width >= 390:
            assert page.evaluate('document.documentElement.scrollWidth-innerWidth') <= 1
        page.click('[data-quiet-review]')
        assert page.locator('[data-quiet-dismiss]').count() == 3
        assert page.evaluate('document.documentElement.scrollWidth-innerWidth') <= 1
        page.locator('[data-quiet-dismiss]').first.click()
        assert page.locator('[data-quiet-dismiss]').count() == 2
        page.click('[data-quiet-all]')
        assert page.locator('[data-quiet-dismiss]').count() == 0
        page.click('.quiet-history summary')
        assert page.locator('.quiet-history .quiet-row:visible').count() == 3
        page.reload()
        page.wait_for_timeout(2500)
        open_planner()
        assert page.locator('.quiet-summary').count() == 0
        page.evaluate("""()=>{window.AXPP.ppDoc('2027-01').conf.push({k:'trade',d:'2027-01-12',t:'Changed trade'});render()}""")
        assert page.evaluate('quietUnread()') == 1
        page.click('[data-quiet-month]')
        assert page.locator('.quiet-summary').count() == 0
        assert page.evaluate("window.AXPP.ppDoc('2027-01').conf.length") == 5
        assert page.evaluate("""()=>{const r={id:'test-reminder',at:Date.now(),t:'Reminder'};return [quietRecordReminders([r,r]).length,quietRecordReminders([r]).length,quietReminders().length]}""") == [1,0,1]
        page.evaluate("()=>capToast('Test confirmation',null)")
        page.locator('#captoast.show').wait_for()
        page.clock.run_for(5100)
        assert page.locator('#captoast.show').count() == 0
        page.evaluate("()=>capToast('Dismiss me',null)")
        page.click('#captoast [data-ct=x]')
        assert page.locator('#captoast.show').count() == 0
        page.click('#axbell')
        assert page.locator('[data-quiet-reminder]').count() == 1
        page.click('[data-quiet-reminder]')
        assert page.locator('[data-quiet-reminder]').count() == 0
        assert not errors, errors
        print(f'PASS quiet notifications at {width}×{height}', flush=True)
        ctx.close()
    b.close()
