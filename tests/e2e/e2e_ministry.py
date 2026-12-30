"""One schedule through Today and Pioneer Planner, entirely local."""
from playwright.sync_api import sync_playwright
from axlib import APP

with sync_playwright() as p:
    browser = p.chromium.launch()
    for width in (320, 390):
        ctx = browser.new_context(viewport={"width":width,"height":844},
                                  service_workers="block", timezone_id="America/New_York")
        ctx.route("**/*", lambda r: r.continue_() if r.request.url.startswith(APP) else r.abort())
        ctx.add_init_script("""if (!localStorage.getItem('anchors-journal-v1')) {
          localStorage.setItem('anchors-journal-v1', JSON.stringify({
            settings:{goals:{},notes:'',modules:{spiritual:true},pp:{on:true,meet:[]}},
            'pp-2027-01':{ym:'2027-01',appr:false,del:[],conf:[],alt:[],note:[],s:[
              {id:'past',k:'log',d:'2027-01-02',st:'done',a:1.5,cat:'letter'},
              {id:'group',gid:'external',k:'cong',d:'2027-01-05',t:'10:00',
               m:120,st:'planned',ed:true,note:'Keep me',cat:'h2h',src:'user'}]}
          }));
        }""")
        pg = ctx.new_page()
        pg.set_default_timeout(3500)
        pg.on("pageerror", lambda e: print(e))
        pg.clock.install(time="2027-01-05T09:00:00-05:00")
        pg.goto(APP)
        pg.click('nav.tabs button[data-tab=today]')
        assert pg.locator('[data-minsession=group]').count()==1
        pg.click('[data-seg=month]')
        pg.click('[data-mday="2027-01-05"]')
        pg.click('[data-minday]')
        pg.click('.ppday summary')
        pg.select_option('#ppak','personal')
        pg.select_option('#ppac','letter')
        pg.fill('#ppat','19:00')
        pg.click('[data-ppadd]')
        assert pg.evaluate("AXPP.ppStats('2027-01').act")==1.5
        assert pg.evaluate("document.documentElement.scrollWidth<=innerWidth")
        pg.click('nav.tabs button[data-tab=spiritual]')
        pg.click('[data-ppopen]')
        pg.click('[data-ppday="2027-01-05"]')
        row=pg.locator('.ppsess').filter(has_text='Letter writing')
        row.locator('[data-ppedit]').click()
        row.locator('[data-ppf=m]').select_option('90')
        pg.click('nav.tabs button[data-tab=today]')
        pg.click('[data-seg=month]')
        assert '1.5h planned' in ' '.join(pg.locator('.ev').all_inner_texts())
        pg.locator('.ppsess').filter(has_text='Letter writing').locator('[data-ppdel]').click()
        assert pg.evaluate("AXPP.ppDoc('2027-01').s.length")==2
        assert pg.evaluate("AXPP.ppFind('group').s.note")=='Keep me'
        assert pg.evaluate('''()=>{
          const {ministryCalendar:merge,ppMove,ppT}=AXPP,d='2027-01-05';
          const event={t:'Field service',s:new Date(ppT(d,'10:00')).toISOString()};
          const input=[{...event,id:'external_'+ppT(d,'10:00')},
                       {...event,id:'manual'},{...event,id:'mirror',ppRef:'group'}];
          const result=merge(merge(input,d),d);
          if(result.length!==2||!result.some(e=>e.id==='manual'))return false;
          ppMove('group','d','2027-02-01');
          return merge(input.slice(1),d).length===1&&merge([],'2027-02-01').length===1
            &&AXPP.ppStats('2027-01').act===1.5;
        }''')
        print(width,'passed')
        ctx.close()
    browser.close()
