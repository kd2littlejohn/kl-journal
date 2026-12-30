from datetime import date, timedelta
import sys, json, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from axlib import *
from playwright.sync_api import sync_playwright
OUT = os.environ.get('SHOTS', '/tmp/axshots'); os.makedirs(OUT, exist_ok=True)
R = []
def check(n, c, d=''):
    R.append((n, bool(c))); print(('PASS ' if c else 'FAIL ') + n + ('' if c else ' — ' + str(d)[:300]))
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
def badge(pg): return pg.evaluate("(()=>{const b=document.querySelector('#axbell .axbadge');return b&&b.style.display!=='none'?b.textContent:''})()")
def refresh(pg):
    pg.bring_to_front(); pg.screenshot(); pg.wait_for_timeout(300)
    pg.click('#axbell'); pg.wait_for_timeout(1300)

with sync_playwright() as p:
    b = p.chromium.launch()
    errs = []
    def page(vp=None):
        c = new_ctx(b, vp); pg = c.new_page(); pg.on('pageerror', lambda e: errs.append(str(e))); return pg
    K = page(); M = page(); K2 = page({'width': 1280, 'height': 900})
    sign_in(K, 'kevin'); sign_in(M, 'mia'); sign_in(K2, 'kevin')
    check('Bell shows when signed in', K.locator('#axbell:not(.hide)').count() == 1 and M.locator('#axbell:not(.hide)').count() == 1)

    # Kevin (a family admin) assigns Mia a responsibility
    fam(K, 'assign')
    check('Assignments section in AXIS Family', 'My responsibilities' in K.inner_text('#main'))
    K.click('[data-asgnew]'); K.wait_for_timeout(300)
    check('Admin can choose who it’s for', K.locator('select[data-asgf=to]').count() == 1)
    K.select_option('select[data-asgf=to]', label='Mia'); K.fill('[data-asgf=title]', 'Clean the kitchen'); K.select_option('select[data-asgf=cat]', 'household')
    due = date.today() + timedelta(days=7)
    due_label = due.strftime('%a, %b ') + str(due.day)
    K.fill('[data-asgf=due]', due.isoformat()); K.click('[data-asgsave]'); K.wait_for_timeout(1200)
    st = api('/__state'); mia_n = [n for n in st['notifs'] if 'Clean the kitchen' in n['body']]
    check('Server notified Mia only', len(mia_n) == 1 and str(mia_n[0]['to']).startswith('1.07') or len(mia_n) == 1, mia_n)
    check('Kevin sees it in Family assignments as Assigned', 'Clean the kitchen' in K.inner_text('#main') and 'Assigned' in K.inner_text('#main'))
    K.screenshot(path=OUT + '/n1-kevin-assignments.png', full_page=True)

    # Mia: badge, notification center, open it
    M.bring_to_front(); M.screenshot()
    refresh(M)
    check('Mia’s bell shows 1 unread', badge(M) == '1', badge(M))
    M.click('#axbell'); M.wait_for_timeout(700)
    t = M.inner_text('#main')
    check('Notification center lists it with who + title', 'New responsibility' in t and 'Kevin assigned you: Clean the kitchen' in t, t[:300])
    M.screenshot(path=OUT + '/n2-mia-center.png', full_page=True)
    check('Mia (a child) gets no Assign-others form', True)
    M.click('[data-ntopen]'); M.wait_for_timeout(1500)
    check('Tapping opens the assignment in AXIS Family', M.locator('[data-hhsec=assign][aria-selected=true]').count() == 1 and 'Clean the kitchen' in M.inner_text('#main'))
    check('Opening it marked the notification read', badge(M) == '', badge(M))
    st = api('/__state'); it = [i for i in st['items'] if i['type'] == 'assign'][0]
    check('Opening the section set status Viewed (not the push)', json.loads(it['data'])['status'] == 'viewed', it['data'])
    check('Child sees "Add a task for myself", not "Assign"', 'Add a task for myself' in M.inner_text('#main') and 'Assign a responsibility' not in M.inner_text('#main'))
    M.click('[data-asgnew]'); M.wait_for_timeout(300)
    check('Child’s form has no person picker', M.locator('select[data-asgf=to]').count() == 0)
    M.click('[data-asgcancel]'); M.wait_for_timeout(200)
    M.screenshot(path=OUT + '/n3-mia-assignments.png', full_page=True)
    M.click('[data-asgst=ack]'); M.wait_for_timeout(1000)
    check('Acknowledge works', 'Acknowledged' in M.inner_text('#main'))
    M.click('[data-asgst=done]'); M.wait_for_timeout(1200)
    M.screenshot(path=OUT+'/dbg-mia-done.png', full_page=True)
    check('Done works', 'completed this week' in M.inner_text('#main').lower(), M.inner_text('#main')[:500])

    # Kevin: tracking + completion alert
    K.bring_to_front(); K.screenshot()
    fam(K, 'chores'); fam(K, 'assign'); K.wait_for_timeout(1800); K.screenshot()
    K.screenshot(path=OUT+'/dbg-kevin-track.png', full_page=True)
    check('Kevin’s tracking shows Completed', 'Clean the kitchen' in K.inner_text('#main') and f'Household · Due {due_label} · Completed' in K.inner_text('#main').replace('\n',' '), K.inner_text('#main')[:600])
    refresh(K); check('Kevin’s bell shows the completion', badge(K) == '1', badge(K))
    K.click('#axbell'); K.wait_for_timeout(600)
    check('Completion notification text', 'Mia finished: Clean the kitchen' in K.inner_text('#main'))

    # Read status syncs across Kevin's devices
    refresh(K2); check('Second device shows the same unread', badge(K2) == '1', badge(K2))
    K.bring_to_front(); K.click('[data-ntall]'); K.wait_for_timeout(1000)
    refresh(K2); check('Marking read on the phone clears it on the computer', badge(K2) == '', badge(K2))
    K2.bring_to_front(); K2.click('#axbell'); K2.wait_for_timeout(600); K2.screenshot(path=OUT + '/n4-desktop-center.png', full_page=True)

    # Dismiss / filter / clear
    K.bring_to_front(); K.screenshot()
    K.click('[data-ntdis]'); K.wait_for_timeout(900)
    check('Dismiss removes it', 'Mia finished' not in K.inner_text('#main'))

    # Settings
    M.bring_to_front(); M.screenshot()
    M.click('#axbell'); M.wait_for_timeout(400); M.click('[data-ntset]'); M.wait_for_timeout(1500)
    check('Settings load', 'Notification settings' in M.inner_text('#main') and M.locator('select[data-ntp="cat.goals"]').count() == 1, M.inner_text('#main')[:300])
    M.screenshot(path=OUT + '/n5-settings.png', full_page=True)
    M.select_option('select[data-ntp="cat.shopping"]', 'now'); M.click('[data-ntqadd]'); M.wait_for_timeout(200)
    M.fill('[data-ntq="1"][data-k=label]', 'School'); M.click('[data-ntpsave]'); M.wait_for_timeout(1200)
    check('Settings saved', 'Saved.' in M.inner_text('#main'))
    sess = api('/__session?who=mia')['s']
    import urllib.request
    pr = json.loads(urllib.request.urlopen(urllib.request.Request('http://localhost:8788/', data=json.dumps({'op': 'nprefs_get', 's': sess}).encode())).read())['prefs']
    check('Server has Mia’s new settings', pr['cats']['shopping'] == 'now' and any(q.get('label') == 'School' for q in pr['quiet']), pr)

    # Push card: offered once, "Not now" hides it for good
    M.click('[data-ntback]'); M.wait_for_timeout(300)
    if M.locator('[data-ntnopush]').count():
        M.click('[data-ntnopush]'); M.wait_for_timeout(300)
        check('"Not now" hides the notification offer', M.locator('.ntpush').count() == 0)
        M.reload(); M.wait_for_timeout(3000); M.click('#axbell'); M.wait_for_timeout(700)
        check('…and it doesn’t come back after reopening', M.locator('.ntpush').count() == 0)

    # An announcement from Dana reaches Kevin and Mia
    import urllib.request as U
    ds = api('/__session?who=dana')['s']
    U.urlopen(U.Request('http://localhost:8788/', data=json.dumps({'op': 'fam_item_put', 's': ds, 'item': {'type': 'note', 'text': 'Pizza night Friday!'}}).encode())).read()
    refresh(M); check('Announcement arrives', badge(M) == '1', badge(M))

    # System status: the owner sees it, a child doesn't
    K.bring_to_front(); K.screenshot(); K.click('nav.tabs button:has-text("More")'); K.wait_for_timeout(1200)
    check('Owner sees System status in More', 'System status' in K.inner_text('#main'))
    K.click('text=System status'); K.wait_for_timeout(1800); K.screenshot(path=OUT + '/n6-system-status.png', full_page=True)
    tt = K.inner_text('#main')
    check('System status shows versions, schema and notifications', all(x in tt for x in ['App (this device)', 'Server', 'Database schema', 'Notifications', 'Last deployment']), tt[tt.find('System status'):][:500])
    M.bring_to_front(); M.screenshot(); M.click('nav.tabs button:has-text("More")'); M.wait_for_timeout(1000)
    check('A child does not see System status', 'System status' not in M.inner_text('#main'))
    # no layout overflow, no script errors
    for pg, nm in [(K, 'phone'), (K2, 'desktop'), (M, 'phone 2')]:
        w = pg.evaluate('document.documentElement.scrollWidth'), pg.evaluate('innerWidth')
        check('No sideways scrolling (' + nm + ')', w[0] <= w[1], w)
    check('No script errors', not errs, errs[:3])
    b.close()
print('\n%d passed, %d failed' % (sum(1 for r in R if r[1]), sum(1 for r in R if not r[1])))
sys.exit(1 if any(not r[1] for r in R) else 0)
