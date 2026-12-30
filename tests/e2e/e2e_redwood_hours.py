"""Read-only Google simulation. No credentials or network access outside localhost."""
from playwright.sync_api import sync_playwright
from axlib import APP

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={'width':320,'height':844}, timezone_id='America/New_York',
                              service_workers='block')
    ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(APP) else r.abort())
    ctx.add_init_script("""{
      const d='2027-01-05', base={k:'job',t:'07:00',m:720,st:'planned'};
      localStorage.setItem('anchors-journal-v1',JSON.stringify({
        settings:{goals:{},notes:'',modules:{spiritual:true},pp:{on:true,meet:[],feat:{job:true}}},
        'pp-2027-01':{ym:'2027-01',appr:false,conf:[],note:[],alt:[],del:[{id:'gone',gid:'old'}],s:[
          {...base,id:'worked',d:'2027-01-01',st:'partial',a:9.5},
          {...base,id:'local',d,gid:'abc',src:'user'},
          {...base,id:'offer',d:'2027-01-07',st:'tentative'},
          {...base,id:'oldImport',d:'2027-01-10',src:'cal',st:'confirmed'},
          {...base,id:'draft',d:'2027-01-12',st:'proposed'},
          {...base,id:'miss',d:'2027-01-14',st:'missed'},
          {...base,id:'overnight',d:'2027-01-31',t:'19:00'}]}
      }));
      const ev=(id,date,hours,extra={})=>{
        const a=Date.parse(date+'T07:00:00-05:00');
        return {id,summary:'Redwood',start:{dateTime:new Date(a).toISOString()},
          end:{dateTime:new Date(a+hours*3600000).toISOString()},...extra}
      };
      window.records=[
        ev('abc_'+Date.parse(d+'T07:00:00-05:00'),d,12),
        ev('moved','2027-01-06',12,{description:'AXIS Pioneer Planner · pp:local'}),
        ev('old','2027-01-09',12),ev('one','2027-01-11',24),ev('copy','2027-01-11',24),
        ev('two','2027-01-19',12),ev('three','2027-01-21',12,{status:'tentative'}),
        ev('four','2027-01-23',12,{summary:'Redwood availability'}),
        ev('five','2027-01-25',12,{status:'cancelled'}),
        ev('other','2027-01-26',12,{summary:'A-Shift'})];
      window.writes=[];
      window.claude={use:async name=>name==='mcp'?{callTool:async (_,tool,args)=>{
        if(tool==='list_calendars')return {payload:{calendars:[{id:'g',summary:'Work'}]}};
        if(tool==='list_events')return {payload:{nextPageToken:window.more,events:records.filter(e=>
          Date.parse(e.start.dateTime)>=Date.parse(args.startTime)&&Date.parse(e.start.dateTime)<Date.parse(args.endTime))}};
        writes.push(tool);throw Error(tool)
      }}:null};
    }""")
    pg=ctx.new_page()
    pg.set_default_timeout(6000)
    pg.on('pageerror',lambda e: print(e))
    pg.clock.install(time='2027-01-05T09:00:00-05:00')
    pg.goto(APP)
    pg.click('nav.tabs button[data-tab=today]')
    pg.click('[data-seg=month]')
    def check(hours):
        pg.wait_for_function("h=>ppStats('2027-01').jobScheduled===h",arg=hours)
        assert pg.evaluate("ppStats('2027-01').jobDone")==9.5
        label=pg.locator('.rw-card [data-rwhours]').inner_text()
        assert f'{hours}h / 48h' in label and '9.5h / 48h' in label, label
        assert pg.evaluate("document.documentElement.scrollWidth<=innerWidth")
    pg.wait_for_function("()=>ppStats('2027-01').jobSource==='AXIS + Google Calendar'")
    check(72)
    pg.evaluate("records.find(e=>e.id==='two').end.dateTime='2027-01-19T20:00:00Z'")
    pg.clock.fast_forward(181000)
    pg.click('[data-mday="2027-01-19"]')
    check(68)
    pg.evaluate("window.more='incomplete';window.records=records.filter(e=>e.id!=='two')")
    pg.clock.fast_forward(181000)
    pg.click('[data-mday="2027-01-06"]')
    pg.wait_for_function("()=>ppStats('2027-01').jobSource.includes('Partial')")
    check(68)
    pg.evaluate("window.more=null")
    pg.clock.fast_forward(181000)
    pg.click('[data-mday="2027-01-05"]')
    check(60)
    pg.click('[data-calmonth="1"]')
    assert pg.evaluate("ppStats('2027-02').jobScheduled")==0
    pg.click('[data-calmonth="-1"]')
    pg.click('nav.tabs button[data-tab=spiritual]')
    pg.click('[data-ppopen]')
    check(60)
    assert '60h scheduled' in pg.locator('[data-rwcompact]').inner_text()
    # A full clock day across DST remains a 24-hour tour. Recurrences
    # share a title but have separate occurrence start times.
    pg.evaluate("""records.push(...[
      ['series_1','2027-03-13T07:00:00-05:00','2027-03-14T07:00:00-04:00'],
      ['series_2','2027-03-20T07:00:00-04:00','2027-03-21T07:00:00-04:00'],
      ['night','2027-03-31T19:00:00-04:00','2027-04-01T07:00:00-04:00']
    ].map(([id,a,b])=>({id,summary:'Second job',start:{dateTime:a},end:{dateTime:b}})))""")
    pg.click('[data-ppm="1"]')
    pg.click('[data-ppm="1"]')
    pg.wait_for_function("()=>ppStats('2027-03').jobScheduled===60")
    assert pg.evaluate("ppStats('2027-03').jobDone")==0
    pg.click('[data-ppm="1"]')
    pg.wait_for_function("()=>ppStats('2027-04').jobSource==='AXIS + Google Calendar'")
    assert pg.evaluate("ppStats('2027-04').jobScheduled")==0
    assert pg.evaluate('writes')==[]
    assert pg.evaluate("ppDoc('2027-01').s.length")==7
    print('PASS synced Redwood totals, edits, deletion, overlap, history and month allocation')
    browser.close()
