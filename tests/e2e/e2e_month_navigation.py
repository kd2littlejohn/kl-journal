"""Navigate the Calendar and Pioneer grids from the app tabs, offline."""
from playwright.sync_api import sync_playwright
from axlib import APP

with sync_playwright() as p:
    browser = p.chromium.launch()
    for mode, width in [('light', 320), ('dark', 390)]:
        ctx = browser.new_context(viewport={'width':width,'height':844}, service_workers='block',
                                  timezone_id='America/New_York', color_scheme=mode, locale='en-US')
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(APP) else r.abort())
        ctx.add_init_script("""localStorage.setItem('anchors-journal-v1', JSON.stringify({
          settings:{look:{mode:'system'},goals:{},notes:'',modules:{spiritual:true,shift:true},
            sched:{mode:'cycle',s1:'2027-01-02'},pp:{on:true,meet:[]}}
        }))""")
        pg = ctx.new_page()
        pg.set_default_timeout(4500)
        pg.clock.install(time='2027-01-03T09:00:00-05:00')
        pg.goto(APP)
        def navigate(grid):
            nav=pg.locator('.month-nav')
            assert pg.locator('.month-nav + '+grid).count()==1
            assert not pg.locator('#prev').is_visible()
            assert nav.locator('h2').inner_text()=='January 2027'
            for direction, label in [('Previous','December 2026'),('Next','January 2027'),
                                     ('Previous','December 2026'),('Previous','November 2026'),
                                     ('Previous','October 2026'),('Previous','September 2026')]:
                btn=nav.get_by_role('button', name=direction+' month')
                box=btn.bounding_box()
                assert min(box['width'],box['height'])>=44
                btn.click()
                assert nav.locator('h2').inner_text()==label
                assert btn.evaluate('el=>document.activeElement===el')
                assert pg.evaluate('document.documentElement.scrollWidth<=innerWidth')
            assert nav.locator('h2').bounding_box()['height']<38
        pg.click('nav.tabs button[data-tab=today]')
        pg.click('[data-seg=month]')
        navigate('.mgrid')
        pg.click('[data-mday="2026-09-18"]')
        assert pg.locator('[data-goday="2026-09-18"]').count()==1
        pg.click('[data-seg=day]')
        assert pg.locator('#prev').is_visible()
        pg.click('nav.tabs button[data-tab=spiritual]')
        pg.click('[data-ppopen]')
        navigate('.ppgrid')
        pg.click('button.ppc[data-ppday="2026-09-18"]')
        assert pg.locator('.ppday [data-ppadd="2026-09-18"]').count()==1
        print(mode,width,'passed')
        ctx.close()
    browser.close()
