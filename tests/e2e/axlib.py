import json, urllib.request, time
EXEC='https://script.google.com/macros/s/AXFAKE/exec'
APP='http://localhost:8010/'
def api(path): return json.loads(urllib.request.urlopen('http://localhost:8788'+path).read())
def route(ctx):
    def h(route):
        r=route.request
        if r.url.startswith(EXEC): route.fulfill(response=route.fetch(url='http://localhost:8788/', method='POST', post_data=r.post_data, headers={'content-type':'text/plain'}))
        else: route.continue_()
    ctx.route('https://script.google.com/**', h)
    ctx.route(lambda u: 'fonts.g' in u or 'accounts.google.com' in u, lambda r: r.abort())
def new_ctx(b, vp=None):
    ctx=b.new_context(viewport=vp or {'width':390,'height':844}, service_workers='block'); route(ctx)
    ctx.add_init_script("if(!localStorage.getItem('axis-google'))localStorage.setItem('axis-google', JSON.stringify({url:'%s',clientId:'test.apps.googleusercontent.com'}))" % EXEC)
    return ctx
def sign_in(pg, who, pw='testpass1'):
    pg.goto(APP); pg.wait_for_timeout(1800)
    pg.click('nav.tabs button:has-text("More")'); pg.wait_for_timeout(300)
    pg.click('text=Account & family'); pg.wait_for_timeout(300)
    pg.click('#main button:has-text("Sign in with Google")'); pg.wait_for_timeout(600)
    pg.click('[data-ax="v-code"]'); pg.wait_for_timeout(300)
    pg.fill('.axbox input[data-axf=code]', api('/__pair?who='+who)['code']); pg.click('[data-ax="claimcode"]'); pg.wait_for_timeout(1500)
    if pg.locator('[data-ax=who]').count(): pg.locator('[data-ax=who]').first.click(); pg.wait_for_timeout(800)
    if pg.locator('[data-axf=p2]').count():
        pg.fill('[data-axf=p1]',pw); pg.fill('[data-axf=p2]',pw); pg.click('[data-ax=mkpass]'); pg.wait_for_timeout(2500)
        if pg.locator('[data-axf=saved]').count(): pg.check('[data-axf=saved]'); pg.click('[data-ax=recdone]'); pg.wait_for_timeout(1500)
    elif pg.locator('[data-ax=unlock]').count():
        pg.fill('[data-axf=p1]',pw); pg.click('[data-ax=unlock]'); pg.wait_for_timeout(2500)
    for _ in range(3):
        if pg.locator('[data-ax=skipfid]').count(): pg.click('[data-ax=skipfid]'); pg.wait_for_timeout(2500)
    pg.wait_for_timeout(1500)
    if pg.locator('[data-ax=unlock]').count(): pg.fill('[data-axf=p1]',pw); pg.click('[data-ax=unlock]'); pg.wait_for_timeout(2500)
    if pg.locator('[data-ax=skipfid]').count(): pg.click('[data-ax=skipfid]'); pg.wait_for_timeout(2500)
    pg.wait_for_load_state(); pg.wait_for_timeout(2500)
    try: pg.wait_for_selector('#axbell:not(.hide)', timeout=8000)
    except Exception: pass
    return pg.locator('#axbell:not(.hide)').count() == 1

def fam(pg, sec):
    for attempt in range(4):
        pg.bring_to_front(); pg.screenshot(); pg.wait_for_timeout(300)
        if pg.locator('[data-hhsec]').count() == 0:
            if pg.locator('[data-famsw=family]:visible').count() == 0:
                pg.locator('nav.tabs button:visible').first.click(); pg.wait_for_timeout(800); pg.screenshot()
            if pg.locator('[data-famsw=family]:visible').count() == 0:
                pg.goto(APP); pg.wait_for_timeout(3000); continue
            pg.click('[data-famsw=family]', force=True); pg.wait_for_timeout(900); pg.screenshot()
        if pg.locator('[data-hhsec=%s]' % sec).count():
            pg.click('[data-hhsec=%s]' % sec, force=True); pg.wait_for_timeout(700); pg.screenshot(); return
    raise Exception('could not open Family section ' + sec)
