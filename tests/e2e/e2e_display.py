# Browser test: an administrator pairs a household display from AXIS, sees it listed and removes it; a child can't.
import json, os, sys, urllib.request
sys.path.insert(0, os.path.dirname(__file__))
from playwright.sync_api import sync_playwright
from axlib import new_ctx, sign_in

F = [0]; N = [0]
def chk(name, ok, info=''):
    N[0] += 1
    if not ok: F[0] += 1
    print(('OK   ' if ok else 'FAIL ') + name + ('' if ok else ' ' + str(info)[:500]), flush=True)
def backend(body):
    req = urllib.request.Request('http://localhost:8788/', data=json.dumps(body).encode(), headers={'content-type': 'text/plain'})
    return json.loads(urllib.request.urlopen(req).read())
def account(pg):
    pg.click('nav.tabs button:has-text("More")'); pg.wait_for_timeout(300)
    if not pg.locator('h3:has-text("Family")').first.is_visible():
        pg.click('text=Account & family'); pg.wait_for_timeout(1500)

with sync_playwright() as p:
    b = p.chromium.launch(); errs = []
    K = new_ctx(b).new_page(); K.on('pageerror', lambda e: errs.append(str(e)))
    sign_in(K, 'kevin'); account(K)
    chk('administrators see Household displays', K.locator('h3:has-text("Household displays")').first.is_visible())
    K.fill('[data-axd=name]', 'Kitchen iPad'); K.click('[data-axa=dpair]'); K.wait_for_timeout(1200)
    code = K.locator('.axpair .axrec').last.inner_text().strip()
    chk('pairing shows a 6-digit code', code.isdigit() and len(code) == 6, code)
    r = backend({'op': 'display_claim', 'code': code})
    chk('the display can claim the code', bool(r.get('d')) and r.get('name') == 'Kitchen iPad', r)
    feed = backend({'op': 'display_feed', 'd': r.get('d')})
    chk('the display reads a household-safe feed', 'people' in feed and '@example.com' not in json.dumps(feed), feed)
    K.click('[data-axa=dlist]'); K.wait_for_timeout(1200)
    chk('the paired display is listed', K.locator('[data-axa=drevoke]').count() == 1 and 'Kitchen iPad' in K.inner_text('#main'))
    K.click('[data-axa=drevoke]'); K.wait_for_timeout(300); K.click('[data-axa=drevoke]'); K.wait_for_timeout(1500)
    chk('removing it signs the display out', backend({'op': 'display_feed', 'd': r.get('d')}).get('error') == 'display_signed_out')
    chk('…and it leaves the list', K.locator('[data-axa=drevoke]').count() == 0)
    M = new_ctx(b).new_page(); M.on('pageerror', lambda e: errs.append(str(e)))
    sign_in(M, 'mia'); account(M)
    chk('children don’t see Household displays', M.locator('h3:has-text("Family")').first.is_visible() and M.locator('h3:has-text("Household displays")').count() == 0)
    chk('no script errors', not errs, errs)
    b.close()
print('\n%d/%d passed' % (N[0] - F[0], N[0]))
sys.exit(1 if F[0] else 0)
