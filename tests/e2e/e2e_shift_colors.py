"""Check calendar alignment, event markers and theme colors without an account."""
from playwright.sync_api import sync_playwright
from axlib import APP

with sync_playwright() as p:
    browser = p.chromium.launch()
    for mode, width in [('light', 320), ('dark', 390)]:
        ctx = browser.new_context(viewport={'width':width,'height':844}, service_workers='block',
                                  timezone_id='America/New_York', color_scheme=mode)
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(APP) else r.abort())
        ctx.add_init_script("""localStorage.setItem('anchors-journal-v1', JSON.stringify({
          settings:{look:{mode:'system'},goals:{},notes:'',modules:{spiritual:true,shift:true},
            sched:{mode:'cycle',s1:'2027-01-02'},pp:{on:true,meet:[]}},
          'pp-2027-01':{ym:'2027-01',appr:false,del:[],conf:[],alt:[],note:[],s:[
            {id:'rw',k:'job',t:'07:00',d:'2027-01-03',m:240,st:'planned'},
            {id:'min',k:'personal',cat:'letter',t:'19:00',d:'2027-01-03',m:90,st:'planned'}]}
        }))""")
        pg = ctx.new_page()
        pg.clock.install(time='2027-01-03T09:00:00-05:00')
        pg.goto(APP)
        pg.click('nav.tabs button[data-tab=today]')
        pg.click('[data-seg=month]')
        assert pg.locator('html').get_attribute('data-mode') == mode
        def check(selector):
            colors = pg.locator(selector).evaluate_all('els=>els.map(e=>getComputedStyle(e).backgroundColor)')
            assert len(colors)==31
            assert colors[2]==colors[11] and colors[2].startswith('rgb('), colors
            assert [i+1 for i,c in enumerate(colors) if c=='rgba(192, 57, 43, 0.2)']==[2,4,6,8,10,17,19,21,23,25], colors
            assert pg.evaluate('document.documentElement.scrollWidth<=innerWidth')
        check('.mday:not(.out)')
        assert pg.locator('[data-mday="2027-01-03"] .mdots').inner_text().strip()=='2'
        pg.click('[data-mday="2027-01-02"]')
        check('.mday:not(.out)')
        pg.click('[data-seg=week]')
        assert pg.locator('[data-goday="2027-01-03"].wkrow').evaluate('e=>getComputedStyle(e).borderLeftColor')=='rgba(0, 0, 0, 0)'
        pg.click('nav.tabs button[data-tab=spiritual]')
        pg.click('[data-ppopen]')
        check('button.ppc')
        assert pg.locator('[data-ppday="2027-01-03"].ppc .ppb').count()==2
        pg.click('[data-ppview=week]')
        assert 'A-Shift' in pg.locator('.ppwrow[data-ppday="2027-01-04"]').inner_text()
        print(mode,width,'passed')
        ctx.close()
    browser.close()
