import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from axlib import *
from playwright.sync_api import sync_playwright
ok=True
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=new_ctx(b); pg=ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
    sign_in(pg,'kevin'); pg.wait_for_timeout(3000); pg.screenshot()
    bell=pg.locator('#axbell:not(.hide)').count()
    print('signed-in screen:', pg.inner_text('body')[:200].replace('\n',' | '))
    pg.click('#axbell'); pg.wait_for_timeout(300)
    personal = 'Personal notifications' in pg.inner_text('#main') and pg.locator('[data-ntset]').count() == 0
    fam(pg, 'chores')
    tabs=pg.eval_on_selector_all('[data-hhsec]','bs=>bs.map(b=>b.dataset.hhsec)')
    print('bell visible with OLD server:', bell, '| family tabs:', tabs, '| errors:', errs[:2])
    ok=bell==1 and personal and 'assign' not in tabs and not errs
    print('RESULT', 'PASS' if ok else 'FAIL')
    sys.exit(0 if ok else 1)
