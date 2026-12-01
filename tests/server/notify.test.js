// Tests AXIS notifications against the real Code.gs running on the Apps Script stand-in.
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('crypto');
const { load } = require('../gas_mock');
const FILE = require('path').join(__dirname, '..', '..', 'backend', 'Code.gs');
const KEVIN = '109876543210987654321', WIFE = '108765432109876543210', MIA = '107654321098765432109', JAY = '106543210987654321098';
const NY = (y, mo, d, h, mi) => { // New York local time -> epoch ms (EST in December)
  return Date.UTC(y, mo - 1, d, h + 5, mi || 0);
};

function family(opts) {
  const env = load(FILE, Object.assign({ owner: 'kevin@example.com', props: { GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com' } }, opts));
  env.ctx.setupAxis();
  const add = (sub, email, name, admin, minor) => env.ctx.axAdd_('members', { sub, email, name, color: '#bda16b', role: minor ? 'child' : 'adult', admin, minor, status: 'active', joined: Date.now() });
  add(KEVIN, 'kevin@example.com', 'Kevin', true, false); add(WIFE, 'wife@example.com', 'Dana', true, false);
  add(MIA, 'mia@example.com', 'Mia', false, true); add(JAY, 'jay@example.com', 'Jay', false, true);
  const s = {}; [['kevin', KEVIN], ['wife', WIFE], ['mia', MIA], ['jay', JAY]].forEach(([n, sub]) => { s[n] = env.ctx.axNewSession_(sub, n + ' phone'); });
  const call = (who, op, args) => env.post(Object.assign({ op, s: s[who] }, args || {}));
  const dev = who => { const r = call(who, 'pushsub', { device: 'dev_' + who, sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/' + who + '-token' }, name: 'iPhone' }); assert.ok(r.ok, JSON.stringify(r)); };
  const pushedTo = who => env.pushes.filter(p => p.url.includes('/' + who + '-token'));
  const notifs = who => call(who, 'notif_list').items;
  return { env, s, call, dev, pushedTo, notifs };
}
const assign = (F, who, args) => F.call(who, 'fam_item_put', { item: Object.assign({ type: 'assign' }, args) });

test('old device list in the 9 KB script property moves into the sheet; Mindful Reset still works', () => {
  const env = load(FILE, { owner: 'kevin@example.com', props: { GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com',
    PUSH_DEVICES: JSON.stringify({ dold: { ep: 'https://web.push.apple.com/QOLD', times: [Math.round((Date.UTC(2026, 11, 1, 14, 0)) / 60000)], seen: 0, sent: 0, at: 1, name: 'iPhone', sub: '' } }) } });
  env.ctx.setupAxis();
  env.ctx.pushTick();
  assert.equal(env.props.PUSH_DEVICES, undefined, 'property removed');
  const rows = env.rows('pdevices'); assert.equal(rows.length, 1); assert.equal(rows[0].ep, 'https://web.push.apple.com/QOLD');
  assert.equal(env.pushes.filter(p => p.url.includes('QOLD')).length, 1, 'due Mindful Reset still sent');
  assert.deepEqual(JSON.parse(rows[0].data).queue, ['mr'], 'the phone is told it was a check-in');
});

test('a family of five people with several devices each fits (the old property would overflow)', () => {
  const F = family();
  ['kevin', 'wife', 'mia', 'jay'].forEach(w => { for (let i = 0; i < 3; i++) { const r = F.call(w, 'pushsub', { device: 'd' + w + i, sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/' + w + i + '-' + 'x'.repeat(150) }, name: 'Phone' }); assert.ok(r.ok); } });
  F.call('kevin', 'pushplan', { device: 'dkevin0', times: Array.from({ length: 300 }, (_, i) => Date.now() + (i + 1) * 3600e3) });
  assert.equal(F.env.rows('pdevices').length, 12);
});

test('a parent assigns a responsibility: only that person is notified and pushed, lock-screen text is who + title', () => {
  const F = family(); ['kevin', 'mia', 'jay'].forEach(F.dev);
  const r = assign(F, 'kevin', { to: MIA, title: 'Clean the kitchen', cat: 'household', due: '2026-12-03' });
  assert.ok(r.ok, JSON.stringify(r)); assert.equal(r.item.status, 'assigned');
  const mia = F.notifs('mia'); assert.equal(mia.length, 1);
  assert.equal(mia[0].title, 'New responsibility'); assert.equal(mia[0].body, 'Kevin assigned you: Clean the kitchen · due Thu, Dec 3');
  assert.equal(F.notifs('jay').length, 0, 'sibling not notified'); assert.equal(F.notifs('kevin').length, 0, 'assigner not notified');
  assert.equal(F.pushedTo('mia').length, 1); assert.equal(F.pushedTo('jay').length, 0); assert.equal(F.pushedTo('kevin').length, 0);
  const p = F.pushedTo('mia')[0]; assert.equal(p.o.payload, '', 'push carries no content'); assert.match(p.o.headers.Authorization, /^vapid t=/);
  // what the phone shows when the push arrives
  const pull = F.call('mia', 'notif_pull', { device: 'dev_mia' });
  assert.equal(pull.items.length, 1); assert.deepEqual(pull.items[0].acts, ['ack', 'done']); assert.equal(pull.mr, false);
  assert.equal(F.call('mia', 'notif_pull', { device: 'dev_mia' }).items.length, 0, 'not shown twice');
});

test('spiritual assignments use their own wording and category', () => {
  const F = family();
  assign(F, 'wife', { to: JAY, title: 'Weekly Bible reading: Isaiah 1–3', cat: 'bible' });
  const n = F.notifs('jay')[0]; assert.equal(n.cat, 'spiritual'); assert.equal(n.title, 'Bible reading assigned'); assert.equal(n.body, 'Dana assigned you: Weekly Bible reading: Isaiah 1–3');
});

test('only family admins can assign to someone else; anyone can add a task for themselves (no notification)', () => {
  const F = family();
  assert.equal(assign(F, 'mia', { to: JAY, title: 'Do my homework' }).error, 'not_admin');
  const self = assign(F, 'mia', { title: 'Practice piano', cat: 'personal' }); assert.ok(self.ok); assert.equal(self.item.to, Number(MIA) ? F.env.ctx.axK_(MIA) : MIA);
  assert.equal(F.notifs('mia').length, 0);
  assert.equal(assign(F, 'kevin', { to: '999', title: 'x' }).error, 'not_found');
});

test('assignments are visible only to the person, whoever assigned it, and admins', () => {
  const F = family();
  assign(F, 'kevin', { to: MIA, title: 'Clean the kitchen' }); assign(F, 'mia', { title: 'Private-ish personal task' });
  const ids = who => F.call(who, 'fam_items').items.filter(x => x.type === 'assign').map(x => x.title).sort();
  assert.deepEqual(ids('jay'), []);
  assert.deepEqual(ids('mia'), ['Clean the kitchen', 'Private-ish personal task']);
  assert.deepEqual(ids('wife'), ['Clean the kitchen', 'Private-ish personal task']);
});

test('assignment tracking: viewed / acknowledged / in progress / completed; delivery is never "viewed"', () => {
  const F = family(); ['kevin', 'mia'].forEach(F.dev);
  const it = assign(F, 'kevin', { to: MIA, title: 'Clean the kitchen' }).item;
  F.call('mia', 'notif_pull', { device: 'dev_mia' });   // the push reached her phone and was shown
  const st = () => F.call('kevin', 'fam_items').items.find(x => x.id === it.id);
  assert.equal(st().status, 'assigned', 'a delivered push does not count as viewed');
  assert.equal(F.call('kevin', 'fam_assign', { id: it.id, status: 'viewed' }).item.status, 'assigned', 'only Mia can view it');
  assert.equal(F.call('jay', 'fam_assign', { id: it.id, status: 'done' }).error, 'not_allowed');
  assert.equal(F.call('mia', 'fam_assign', { id: it.id, status: 'viewed' }).item.status, 'viewed');
  assert.equal(F.call('mia', 'fam_assign', { id: it.id, status: 'ack' }).item.status, 'ack');
  assert.equal(F.call('mia', 'fam_assign', { id: it.id, status: 'viewed' }).item.status, 'ack', 'viewing again does not go backwards');
  assert.equal(F.call('mia', 'fam_assign', { id: it.id, status: 'progress' }).item.status, 'progress');
  const done = F.call('mia', 'fam_assign', { id: it.id, status: 'done' }).item; assert.equal(done.status, 'done'); assert.ok(done.at.assigned && done.at.viewed && done.at.ack && done.at.progress && done.at.done);
  const k = F.notifs('kevin'); assert.equal(k.length, 1); assert.equal(k[0].body, 'Mia finished: Clean the kitchen');
  assert.equal(F.pushedTo('kevin').length, 1);
  assert.equal(F.call('mia', 'fam_assign', { id: it.id, status: 'bogus' }).error, 'bad_status');
});

test('completion alerts respect the assigner’s setting', () => {
  const F = family();
  F.call('kevin', 'nprefs_put', { prefs: { completions: false } });
  const it = assign(F, 'kevin', { to: MIA, title: 'Fold laundry' }).item;
  F.call('mia', 'fam_assign', { id: it.id, status: 'done' });
  assert.equal(F.notifs('kevin').length, 0);
});

test('reassigning, rescheduling and cancelling notify the right people once', () => {
  const F = family();
  const it = assign(F, 'kevin', { to: MIA, title: 'Walk the dog', due: '2026-12-02' }).item;
  assign(F, 'kevin', { id: it.id, to: MIA, title: 'Walk the dog', due: '2026-12-02' });       // saved again, nothing changed
  assert.equal(F.notifs('mia').length, 1, 'no duplicate on an unchanged save');
  assign(F, 'kevin', { id: it.id, to: MIA, title: 'Walk the dog', due: '2026-12-04' });
  assert.equal(F.notifs('mia')[0].title, 'Date changed');
  const r = assign(F, 'kevin', { id: it.id, to: JAY, title: 'Walk the dog', due: '2026-12-04' }).item;
  assert.equal(r.status, 'assigned'); assert.equal(F.notifs('jay')[0].type, 'reassigned');
  assert.equal(F.notifs('mia')[0].title, 'Responsibility reassigned');
  F.call('kevin', 'fam_item_del', { id: it.id });
  assert.equal(F.notifs('jay')[0].title, 'Responsibility cancelled');
});

test('chores: assigned people are told; added/removed people are told; completion tells the parent', () => {
  const F = family();
  const c = F.call('wife', 'fam_item_put', { item: { type: 'chore', title: 'Take out trash', mode: 'fixed', who: [MIA], start: '2026-12-01', recur: { f: 'weekly', by: [1, 4] } } }).item;
  assert.equal(F.notifs('mia')[0].body, 'Dana assigned you: Take out trash (every Mon, Thu)');
  F.call('wife', 'fam_item_put', { item: Object.assign({}, c, { who: [JAY] }) });
  assert.equal(F.notifs('jay')[0].title, 'New household chore'); assert.equal(F.notifs('mia')[0].title, 'Chore changed');
  F.call('jay', 'fam_chore_done', { chore: c.id, day: '2026-12-03' });
  assert.equal(F.notifs('wife')[0].body, 'Jay finished: Take out trash');
  assert.equal(F.call('mia', 'fam_item_put', { item: { type: 'chore', title: 'x', who: [JAY], start: '2026-12-01' } }).error, 'not_admin');
});

test('calendar: invited people notified, time changes and cancellations too; busy-only events never', () => {
  const F = family();
  const ev = F.call('kevin', 'fam_event_put', { event: { title: 'Family worship', start: '2026-12-05T18:00', end: '2026-12-05T19:00', who: [KEVIN, WIFE, MIA, JAY], kind: 'worship' } }).event;
  assert.equal(F.notifs('mia')[0].body, 'Family worship — Sat, Dec 5 at 6 PM (from Kevin)'); assert.equal(F.notifs('kevin').length, 0);
  F.call('kevin', 'fam_event_put', { event: Object.assign({}, ev, { start: '2026-12-05T18:30', end: '2026-12-05T19:30' }) });
  assert.equal(F.notifs('jay')[0].title, 'Time changed');
  F.call('kevin', 'fam_event_del', { id: ev.id });
  assert.equal(F.notifs('wife')[0].title, 'Event cancelled');
  const before = F.env.rows('notifs').length;
  F.call('mia', 'fam_event_put', { event: { vis: 'busy', title: 'secret', start: '2026-12-06T10:00', end: '2026-12-06T11:00' } });
  assert.equal(F.env.rows('notifs').length, before);
  assert.ok(!JSON.stringify(F.env.rows('notifs')).includes('secret'));
});

test('announcements go to the family (or selected people), never back to the author', () => {
  const F = family();
  F.call('kevin', 'fam_item_put', { item: { type: 'note', text: 'Dinner at Grandma’s on Sunday' } });
  assert.equal(F.notifs('mia')[0].body, 'Kevin: Dinner at Grandma’s on Sunday'); assert.equal(F.notifs('kevin').length, 0);
  F.call('wife', 'fam_item_put', { item: { type: 'note', text: 'Parents only: gift ideas', to: [KEVIN] } });
  assert.equal(F.notifs('kevin').length, 1); assert.equal(F.notifs('mia').length, 1);
});

test('notification center: read, mark all, dismiss, clear history, and nobody can touch someone else’s', () => {
  const F = family();
  for (let i = 0; i < 3; i++) assign(F, 'kevin', { to: MIA, title: 'Task ' + i });
  assign(F, 'kevin', { to: JAY, title: 'Jay task' });
  let L = F.call('mia', 'notif_list'); assert.equal(L.unread, 3);
  const jayId = F.notifs('jay')[0].id;
  F.call('mia', 'notif_read', { ids: [L.items[0].id, jayId] });
  assert.equal(F.call('mia', 'notif_list').unread, 2); assert.equal(F.call('jay', 'notif_list').unread, 1, 'can’t mark another person’s');
  F.call('mia', 'notif_dismiss', { ids: [L.items[1].id, jayId] }); assert.equal(F.call('mia', 'notif_list').items.length, 2); assert.equal(F.notifs('jay').length, 1);
  F.call('mia', 'notif_read', { all: true }); assert.equal(F.call('mia', 'notif_list').unread, 0);
  F.call('mia', 'notif_clear'); assert.equal(F.notifs('mia').length, 0); assert.equal(F.notifs('jay').length, 1);
  // read status is the same on every device (it lives on the server)
  const s2 = F.env.ctx.axNewSession_(JAY, 'Jay iPad'); assert.equal(F.env.post({ op: 'notif_list', s: s2 }).unread, 1);
  F.env.post({ op: 'notif_read', s: s2, all: true }); assert.equal(F.call('jay', 'notif_list').unread, 0);
  assert.equal(F.env.post({ op: 'notif_list' }).error, 'bad_key', 'no session, no notifications');
  assert.equal(F.env.post({ op: 'notif_list', s: 'forged.token' }).error, 'signed_out');
});

test('a phone can only collect its own account’s notifications', () => {
  const F = family(); F.dev('mia');
  assign(F, 'kevin', { to: MIA, title: 'Clean the kitchen' });
  const p = F.call('jay', 'notif_pull', { device: 'dev_mia' });
  assert.equal(p.items.length, 0);
  assert.equal(F.call('mia', 'notif_pull', { device: 'dev_mia' }).items.length, 1, 'Jay’s attempt didn’t use up Mia’s');
});

test('reminders: due tomorrow, due today (morning), overdue once a day; completing stops them; no duplicates', () => {
  const F = family(); F.dev('mia');
  F.env.clock.now = NY(2026, 12, 1, 6, 0);
  const it = assign(F, 'kevin', { to: MIA, title: 'Science project', due: '2026-12-02' }).item;
  const kinds = () => F.notifs('mia').map(n => n.type);
  F.env.clock.now = NY(2026, 12, 1, 7, 2); F.env.ctx.pushTick(); F.env.ctx.pushTick();
  assert.deepEqual(kinds().filter(k => k !== 'new'), ['due_soon']);
  F.env.clock.now = NY(2026, 12, 2, 7, 3); F.env.ctx.pushTick(); F.env.ctx.pushTick();
  assert.equal(kinds().filter(k => k === 'due_today').length, 1);
  F.env.clock.now = NY(2026, 12, 3, 7, 1); F.env.ctx.pushTick(); F.env.ctx.pushTick();
  assert.equal(kinds().filter(k => k === 'overdue').length, 1);
  F.env.clock.now = NY(2026, 12, 4, 7, 1); F.env.ctx.pushTick();
  assert.equal(kinds().filter(k => k === 'overdue').length, 2, 'one overdue reminder per day');
  F.call('mia', 'fam_assign', { id: it.id, status: 'done' });
  F.env.clock.now = NY(2026, 12, 5, 7, 1); F.env.ctx.pushTick();
  assert.equal(kinds().filter(k => k === 'overdue').length, 2, 'completed: no more reminders');
});

test('rescheduling replaces the old reminders; timed deadlines remind 24 hours before', () => {
  const F = family();
  F.env.clock.now = NY(2026, 12, 1, 8, 0);
  const it = assign(F, 'kevin', { to: JAY, title: 'Return library book', due: '2026-12-03', time: '15:00' }).item;
  assign(F, 'kevin', { id: it.id, to: JAY, title: 'Return library book', due: '2026-12-05', time: '15:00' });
  F.env.clock.now = NY(2026, 12, 2, 15, 5); F.env.ctx.pushTick();
  assert.equal(F.notifs('jay').filter(n => n.type === 'due_soon').length, 0, 'old date gives no reminder');
  F.env.clock.now = NY(2026, 12, 4, 15, 2); F.env.ctx.pushTick();
  const soon = F.notifs('jay').filter(n => n.type === 'due_soon'); assert.equal(soon.length, 1); assert.match(soon[0].body, /due tomorrow at 3 PM/);
});

test('quiet hours hold the push (the notification still appears in AXIS) until the quiet time ends', () => {
  const F = family(); F.dev('mia');
  F.call('mia', 'nprefs_put', { prefs: { quiet: [{ days: [0, 1, 2, 3, 4, 5, 6], from: '21:00', to: '07:00' }, { days: [1, 2, 3, 4, 5], from: '08:00', to: '15:00', label: 'School' }] } });
  F.env.clock.now = NY(2026, 12, 1, 22, 30);
  assign(F, 'kevin', { to: MIA, title: 'Pack gym bag' });
  assert.equal(F.notifs('mia').length, 1, 'in the notification center right away');
  assert.equal(F.pushedTo('mia').length, 0, 'no push at night');
  F.env.clock.now = NY(2026, 12, 2, 6, 55); F.env.ctx.pushTick(); assert.equal(F.pushedTo('mia').length, 0);
  F.env.clock.now = NY(2026, 12, 2, 7, 1); F.env.ctx.pushTick(); assert.equal(F.pushedTo('mia').length, 1, 'sent when quiet time ends');
  F.env.clock.now = NY(2026, 12, 2, 9, 0); assign(F, 'kevin', { to: MIA, title: 'Bring permission slip' });
  assert.equal(F.pushedTo('mia').length, 1, 'held during school');
  F.env.clock.now = NY(2026, 12, 2, 15, 2); F.env.ctx.pushTick(); assert.equal(F.pushedTo('mia').length, 2);
});

test('the hourly cap prevents a flood; extra updates wait in the notification center', () => {
  const F = family(); F.dev('mia');
  for (let i = 0; i < 10; i++) { assign(F, 'kevin', { to: MIA, title: 'Task ' + i }); F.env.clock.now += 60000; }
  assert.equal(F.pushedTo('mia').length, 6); assert.equal(F.notifs('mia').length, 10);
  F.env.clock.now += 3600e3; F.env.ctx.pushTick(); assert.equal(F.pushedTo('mia').length, 7, 'one more push brings the rest');
});

test('daily summary instead of immediate pushes for chosen categories', () => {
  const F = family(); F.dev('kevin');
  F.call('kevin', 'nprefs_put', { prefs: { cats: { announcements: 'digest' }, digestAt: '18:00' } });
  F.env.clock.now = NY(2026, 12, 1, 10, 0);
  F.call('wife', 'fam_item_put', { item: { type: 'note', text: 'Library books due Friday' } });
  F.call('mia', 'fam_item_put', { item: { type: 'note', text: 'I got an A!' } });
  assert.equal(F.pushedTo('kevin').length, 0); assert.equal(F.notifs('kevin').length, 2);
  F.env.clock.now = NY(2026, 12, 1, 18, 1); F.env.ctx.pushTick(); F.env.ctx.pushTick();
  const d = F.notifs('kevin').filter(n => n.type === 'digest'); assert.equal(d.length, 1); assert.match(d[0].body, /^2 updates/);
  assert.equal(F.pushedTo('kevin').length, 1);
  F.call('kevin', 'nprefs_put', { prefs: { cats: { shopping: 'off', announcements: 'off' } } });
  F.call('wife', 'fam_item_put', { item: { type: 'note', text: 'another' } }); assert.equal(F.notifs('kevin').length, 3, 'off: nothing recorded');
});

test('family event reminders: an hour before by default, the event’s own reminder if set, none after declining', () => {
  const F = family();
  F.env.clock.now = NY(2026, 12, 1, 9, 0);
  F.call('kevin', 'fam_event_put', { event: { title: 'Dentist', start: '2026-12-01T16:00', end: '2026-12-01T17:00', who: [MIA, JAY], kind: 'appointment' } });
  const ev2 = F.call('kevin', 'fam_event_put', { event: { title: 'Meeting', start: '2026-12-01T19:00', end: '2026-12-01T21:00', who: [MIA, JAY], kind: 'meeting', remind: 30 } }).event;
  F.call('jay', 'fam_rsvp', { id: ev2.id, answer: 'no' });
  F.env.clock.now = NY(2026, 12, 1, 15, 0); F.env.ctx.pushTick();
  assert.equal(F.notifs('mia').filter(n => n.type === 'event_soon').length, 1);
  F.env.clock.now = NY(2026, 12, 1, 18, 25); F.env.ctx.pushTick();
  assert.equal(F.notifs('mia').filter(n => n.type === 'event_soon').length, 1, 'not yet (30 min before)');
  F.env.clock.now = NY(2026, 12, 1, 18, 31); F.env.ctx.pushTick();
  assert.equal(F.notifs('mia').filter(n => n.type === 'event_soon').length, 2);
  assert.equal(F.notifs('jay').filter(n => n.type === 'event_soon' && /Meeting/.test(n.body)).length, 0, 'declined');
});

test('recurring and rotating chores: the morning summary goes to whoever’s turn it is', () => {
  const F = family();
  F.env.clock.now = NY(2026, 11, 30, 12, 0);
  F.call('kevin', 'fam_item_put', { item: { type: 'chore', title: 'Dishes', mode: 'rotate', who: [MIA, JAY], start: '2026-11-30', recur: { f: 'daily', n: 1 } } });
  F.env.clock.now = NY(2026, 12, 1, 7, 5); F.env.ctx.pushTick();
  assert.equal(F.notifs('jay').filter(n => n.type === 'due_today').length, 1, 'day 2 is Jay’s turn');
  assert.equal(F.notifs('mia').filter(n => n.type === 'due_today').length, 0);
});

test('snooze brings a reminder back later', () => {
  const F = family(); F.dev('mia');
  assign(F, 'kevin', { to: MIA, title: 'Call Grandma' });
  const n = F.notifs('mia')[0]; F.call('mia', 'notif_read', { ids: [n.id] });
  F.call('mia', 'notif_snooze', { id: n.id, minutes: 60 });
  assert.equal(F.call('mia', 'notif_list').unread, 1);
  const before = F.pushedTo('mia').length;
  F.env.clock.now += 30 * 60000; F.env.ctx.pushTick(); assert.equal(F.pushedTo('mia').length, before);
  F.env.clock.now += 31 * 60000; F.env.ctx.pushTick(); assert.equal(F.pushedTo('mia').length, before + 1);
  assert.equal(F.call('jay', 'notif_snooze', { id: n.id, minutes: 5 }).items.length, 0, 'can’t snooze someone else’s');
});

test('signing out, signing out another device, or removal stops pushes to those devices', () => {
  const F = family(); F.dev('mia'); F.dev('jay');
  const s2 = F.env.ctx.axNewSession_(MIA, 'Mia iPad');
  F.env.post({ op: 'pushsub', s: s2, device: 'dev_mia_ipad', sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/miaipad-token' } });
  F.call('mia', 'signout', { device: 'dev_mia' });
  let ids = F.env.rows('pdevices').map(r => r.id); assert.ok(!ids.includes('dev_mia')); assert.ok(ids.includes('dev_mia_ipad'));
  const sid2 = JSON.parse(Buffer.from(s2.split('.')[0], 'base64url').toString()).sid;
  F.call('kevin', 'session_revoke', { sid: sid2 }); assert.ok(F.env.rows('pdevices').map(r => r.id).includes('dev_mia_ipad'), 'can’t revoke someone else’s');
  F.env.post({ op: 'session_revoke', s: F.env.ctx.axNewSession_(MIA, 'Mia laptop'), sid: sid2 });
  assert.ok(!F.env.rows('pdevices').map(r => r.id).includes('dev_mia_ipad'));
  F.call('kevin', 'member_remove', { sub: JAY });
  assert.ok(!F.env.rows('pdevices').map(r => r.id).includes('dev_jay'));
});

test('optional email: off by default, on when chosen', () => {
  const F = family();
  assign(F, 'kevin', { to: MIA, title: 'Clean room' }); assert.equal(F.env.mails.length, 0);
  F.call('mia', 'nprefs_put', { prefs: { email: true } });
  assign(F, 'kevin', { to: MIA, title: 'Feed the cat' });
  assert.equal(F.env.mails.length, 1); assert.equal(F.env.mails[0].to, 'mia@example.com'); assert.match(F.env.mails[0].body, /Feed the cat/);
});

test('settings are cleaned on the server', () => {
  const F = family();
  const p = F.call('mia', 'nprefs_put', { prefs: { soon: 999, eventBefore: -5, morning: '7am', cats: { assignments: 'yes', goals: 'off' }, quiet: [{ days: [9], from: 'x', to: 'y' }], maxHour: 500 } }).prefs;
  assert.equal(p.soon, 24); assert.equal(p.eventBefore, 60); assert.equal(p.morning, '07:00'); assert.equal(p.cats.assignments, 'now'); assert.equal(p.cats.goals, 'off'); assert.deepEqual(p.quiet, []); assert.equal(p.maxHour, 20);
  assert.equal(F.call('jay', 'nprefs_get').prefs.cats.goals, 'digest', 'each person has their own');
});

test('a dead subscription is removed when the push service says it’s gone', () => {
  const F = family(); F.dev('mia'); F.env.setPushCode(410);
  assign(F, 'kevin', { to: MIA, title: 'x' });
  assert.ok(!F.env.rows('pdevices').map(r => r.id).includes('dev_mia'));
});

test('the VAPID signature on pushes verifies (ES256)', () => {
  const F = family(); F.dev('mia'); assign(F, 'kevin', { to: MIA, title: 'x' });
  const auth = F.pushedTo('mia')[0].o.headers.Authorization, m = /vapid t=([^,]+), k=(\S+)/.exec(auth);
  const [h, b, sig] = m[1].split('.'), pub = Buffer.from(m[2], 'base64url');
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + b), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(b, 'base64url')).aud, 'https://fcm.googleapis.com');
});

test('notifications never include private journal content', () => {
  const F = family();
  F.call('mia', 'docs_put', { docs: [{ id: 'abcdefgh1234', data: 'ENCRYPTED:my secret diary' }] });
  assign(F, 'kevin', { to: MIA, title: 'Chores' }); F.env.ctx.pushTick();
  assert.ok(!JSON.stringify(F.env.rows('notifs')).includes('diary'));
});
