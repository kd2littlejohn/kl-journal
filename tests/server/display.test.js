// Household displays (API 6): an administrator pairs a shared screen with a code; the screen gets its own session that
// can only read a household-safe feed, filtered on the server.
const test = require('node:test'), assert = require('node:assert/strict');
const { load } = require('../gas_mock');
const FILE = require('path').join(__dirname, '..', '..', 'backend', 'Code.gs');
const KEVIN = '109876543210987654321', WIFE = '108765432109876543210', MIA = '107654321098765432109';
const TODAY = '2026-12-01'; // the mock clock: 2026-12-01 09:00 New York

function family() {
  const env = load(FILE, { owner: 'kevin@example.com', props: { GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com' } });
  env.ctx.setupAxis();
  const add = (sub, email, name, admin, minor, role) => env.ctx.axAdd_('members', { sub, email, name, color: '#123456', role, admin, minor, status: 'active', joined: Date.now() });
  add(KEVIN, 'kevin@example.com', 'Kevin Littlejohn', true, false, 'adult'); add(WIFE, 'wife@example.com', 'Dana', true, false, 'adult'); add(MIA, 'mia@example.com', 'Mia', false, true, 'child');
  const s = { kevin: env.ctx.axNewSession_(KEVIN, 'k'), wife: env.ctx.axNewSession_(WIFE, 'w'), mia: env.ctx.axNewSession_(MIA, 'm') };
  const call = (who, op, args) => env.post(Object.assign({ op, s: s[who] }, args || {}));
  const pair = (name) => { const c = call('kevin', 'display_pair', { name }); return env.post({ op: 'display_claim', code: c.code }); };
  return { env, call, s, pair };
}

test('the server reports API level 6 or later', () => {
  assert.ok(family().env.post({ op: 'hello' }).build.api >= 6);
});

test('only administrators can make a pairing code; a code works once', () => {
  const F = family();
  assert.equal(F.call('mia', 'display_pair').error, 'not_admin');
  const c = F.call('kevin', 'display_pair', { name: 'Kitchen iPad' });
  assert.match(c.code, /^\d{6}$/);
  const r = F.env.post({ op: 'display_claim', code: c.code });
  assert.ok(r.d, JSON.stringify(r)); assert.equal(r.name, 'Kitchen iPad'); assert.ok(r.api >= 6);
  assert.equal(F.env.post({ op: 'display_claim', code: c.code }).error, 'code_expired', 'a code works once');
});

test('codes expire and guessing is limited', () => {
  const F = family();
  const c = F.call('kevin', 'display_pair');
  F.env.clock.now += 301e3;
  assert.equal(F.env.post({ op: 'display_claim', code: c.code }).error, 'code_expired');
  for (let i = 0; i < 9; i++) F.env.post({ op: 'display_claim', code: '000000' });
  const fresh = F.call('kevin', 'display_pair');
  assert.equal(F.env.post({ op: 'display_claim', code: fresh.code }).error, 'too_many_tries');
});

test('a display can only read its feed: every member operation refuses it', () => {
  const F = family();
  const { d } = F.pair('Kitchen');
  for (const op of ['me', 'family', 'fam_events', 'fam_items', 'docs_since', 'notif_list', 'sessions', 'display_pair', 'display_list', 'sys_status', 'fam_item_put', 'fam_chore_done'])
    assert.equal(F.env.post({ op, s: d }).error, 'signed_out', op + ' with the display token as a session');
  assert.equal(F.env.post({ op: 'fam_items', d }).error, 'bad_key', 'a display token outside display operations is not a session');
  assert.equal(F.env.post({ op: 'display_feed', d: F.s.kevin }).error, 'display_signed_out', 'a member session is not a display');
  assert.equal(F.env.post({ op: 'display_feed' }).error, 'display_signed_out');
  assert.equal(F.env.post({ op: 'display_feed', d: d.slice(0, -2) + 'xx' }).error, 'display_signed_out', 'tampered token');
  assert.ok(F.env.post({ op: 'display_feed', d }).people);
});

test('the feed carries household-safe data only', () => {
  const F = family();
  const ev = (who, event) => { const r = F.call(who, 'fam_event_put', { event }); assert.ok(r.event, JSON.stringify(r)); return r.event; };
  ev('kevin', { vis: 'shared', title: 'Midweek meeting', kind: 'meeting', location: 'Kingdom Hall', notes: 'bring the TV remote code 4321', start: '2026-12-03T19:00', end: '2026-12-03T21:00', who: [KEVIN, WIFE, MIA], driver: WIFE, recur: { f: 'weekly', n: 1 } });
  ev('wife', { vis: 'busy', title: 'Doctor about the thing', start: `${TODAY}T15:00`, end: `${TODAY}T16:00` });
  ev('kevin', { vis: 'busy', auto: 'shift', akey: 'S1', start: TODAY, end: TODAY, allday: true });
  ev('kevin', { vis: 'shared', title: 'SMPW at the station', location: 'Durham Station', start: `${TODAY}T10:00`, end: `${TODAY}T12:00`, auto: 'pioneer', akey: 'P1' });
  const item = (who, it) => { const r = F.call(who, 'fam_item_put', { item: it }); assert.ok(r.item, JSON.stringify(r)); return r.item; };
  const chore = item('kevin', { type: 'chore', title: 'Dishes', mode: 'rotate', who: [MIA, WIFE], start: '2026-11-30', recur: { f: 'daily', n: 1 }, amount: 250, check: true, details: 'secret detail' });
  item('kevin', { type: 'chore', title: 'Paused chore', who: [MIA], start: TODAY, paused: true });
  const list = item('wife', { type: 'shoplist', name: 'Groceries' });
  item('wife', { type: 'shop', list: list.id, text: 'Milk', qty: '2', note: 'the organic one' });
  item('kevin', { type: 'note', text: 'Grandma arrives Friday', pinned: true });
  item('kevin', { type: 'note', text: 'Mia: talk to me about grades', to: [MIA] });
  item('kevin', { type: 'note', text: 'Old news', until: '2026-11-20' });
  item('kevin', { type: 'goal', title: 'Pay off the car', who: [KEVIN] });
  F.call('kevin', 'fam_pay', { sub: MIA, amount: 500, note: 'allowance' });
  F.call('mia', 'fam_chore_done', { chore: chore.id, day: TODAY });

  const { d } = F.pair('Kitchen');
  const f = F.env.post({ op: 'display_feed', d });
  const raw = JSON.stringify(f);
  for (const secret of ['@example.com', 'Littlejohn', 'remote code', 'Doctor', 'SMPW', 'Durham', 'secret detail', 'the organic one', 'grades', 'Old news', 'Pay off the car', 'allowance', '"amount"', '"admin"', '"minor"', '"email"', '"details"'])
    assert.ok(!raw.includes(secret), `feed must not contain "${secret}"`);

  assert.ok(!/"(amount|pay|sub)"/.test(raw) && !raw.includes(':250') && !raw.includes(':500'), 'no allowance or pay amounts');
  assert.equal(f.today, TODAY); assert.equal(f.display, 'Kitchen');
  assert.deepEqual(f.people.map(p => p.name), ['Kevin', 'Dana', 'Mia']);
  const today = f.events.filter(e => e.date === TODAY);
  const busy = today.filter(e => e.busy);
  assert.equal(busy.length, 3, 'doctor, shift and ministry time are all Busy');
  assert.ok(busy.every(e => !e.title && !e.where && !e.kind));
  assert.deepEqual(busy.find(e => e.time === '15:00').who, [WIFE.replace(/^/, '')].map(x => String(Number(x))));
  assert.ok(busy.find(e => e.shift && e.allday), 'shift days are marked as shifts');
  const meetings = f.events.filter(e => e.title === 'Midweek meeting');
  assert.ok(meetings.length >= 5, 'weekly event repeats across the window');
  assert.ok(meetings.every(e => e.time === '19:00' && e.end === '21:00' && e.where === 'Kingdom Hall' && e.driver));
  assert.deepEqual(f.chores.map(c => c.title), ['Dishes'], 'paused chores are left out');
  assert.equal(f.chores[0].who.length, 1, 'a rotating chore shows whose turn it is');
  assert.deepEqual(f.chores[0].done, { by: String(Number(MIA)), ok: false }, 'done today, waiting for a parent');
  assert.deepEqual(f.lists, [{ id: list.id, name: 'Groceries', items: [{ id: f.lists[0].items[0].id, text: 'Milk', done: false, qty: '2' }] }]);
  assert.deepEqual(f.notes.map(n => [n.text, n.pinned]), [['Grandma arrives Friday', true]], 'only general, current announcements');
});

test('revoking a display signs it out at once', () => {
  const F = family();
  const { d } = F.pair('Hall');
  assert.ok(F.env.post({ op: 'display_feed', d }).people);
  const list = F.call('wife', 'display_list').displays;
  assert.equal(list.length, 1); assert.equal(list[0].name, 'Hall');
  assert.equal(F.call('mia', 'display_list').error, 'not_admin');
  assert.equal(F.call('mia', 'display_revoke', { sid: list[0].sid }).error, 'not_admin');
  assert.ok(F.call('wife', 'display_revoke', { sid: list[0].sid }).ok);
  assert.equal(F.env.post({ op: 'display_feed', d }).error, 'display_signed_out');
  assert.equal(F.call('wife', 'display_list').displays.length, 0);
});

test('a member’s own session list and sign-outs never touch displays', () => {
  const F = family();
  const { d } = F.pair('Hall');
  assert.ok(F.call('kevin', 'sessions').sessions.every(x => x.label !== 'Hall'));
  F.call('kevin', 'signout');
  assert.ok(F.env.post({ op: 'display_feed', d }).people, 'the display keeps working');
});
