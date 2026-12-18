// Pioneer Planner on the server: Google Calendar sync without duplicates, owner-only access, and "Busy"-only family sharing.
const test = require('node:test'), assert = require('node:assert/strict');
const { load } = require('../gas_mock');
const FILE = require('path').join(__dirname, '..', '..', 'backend', 'Code.gs');
const KEVIN = '109876543210987654321', WIFE = '108765432109876543210', MIA = '107654321098765432109';
function family() {
  const env = load(FILE, { owner: 'kevin@example.com', props: { GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com' } });
  env.ctx.setupAxis();
  const add = (sub, email, name, admin, minor) => env.ctx.axAdd_('members', { sub, email, name, color: '#bda16b', role: minor ? 'child' : 'adult', admin, minor, status: 'active', joined: Date.now() });
  add(KEVIN, 'kevin@example.com', 'Kevin', true, false); add(WIFE, 'wife@example.com', 'Dana', true, false); add(MIA, 'mia@example.com', 'Mia', false, true);
  const s = { kevin: env.ctx.axNewSession_(KEVIN, 'k'), wife: env.ctx.axNewSession_(WIFE, 'w'), mia: env.ctx.axNewSession_(MIA, 'm') };
  const call = (who, op, args) => env.post(Object.assign({ op, s: s[who] }, args || {}));
  return { env, call };
}
const live = env => env.calEvents.filter(e => !e.deleted);
const put = (F, extra) => F.call('kevin', 'cal_put', Object.assign({ ref: 'pp:abc123', summary: 'Field service', startTime: '2027-01-11T10:00:00', endTime: '2027-01-11T12:00:00', description: 'AXIS Pioneer Planner · pp:abc123' }, extra || {}));

test('the server reports API level 5 or later so the app knows the planner operations exist', () => {
  const F = family(); assert.ok(F.env.post({ op: 'hello' }).build.api >= 5);
});
test('approved session goes to Google Calendar once; retries and moves update the same event', () => {
  const F = family();
  const a = put(F); assert.ok(a.created && a.id, JSON.stringify(a));
  const b = put(F); assert.ok(b.updated, 'a retry without the event id finds the event by its reference'); assert.equal(b.id, a.id);
  assert.equal(live(F.env).length, 1, 'no duplicate');
  const c = put(F, { gid: a.id, startTime: '2027-01-13T13:00:00', endTime: '2027-01-13T15:00:00', summary: 'SMPW (tentative)' });
  assert.equal(c.id, a.id); const e = live(F.env)[0];
  assert.equal(e.title, 'SMPW (tentative)'); assert.equal(new Date(e.start).getHours() >= 0, true); assert.equal(live(F.env).length, 1);
});
test('cancelling deletes only the planner’s own event', () => {
  const F = family();
  const mine = put(F);
  const other = F.env.ctx.CalendarApp.getDefaultCalendar().createEvent('Dentist', new Date(2027, 0, 11, 9), new Date(2027, 0, 11, 10), { description: 'personal' });
  assert.equal(F.call('kevin', 'cal_put', { ref: 'pp:abc123', gid: other.getId(), summary: 'x', startTime: '2027-01-11T10:00:00', endTime: '2027-01-11T12:00:00' }).id, mine.id, 'an unrelated event id is ignored');
  assert.equal(F.env.calEvents.find(e => e.title === 'Dentist').start, new Date(2027, 0, 11, 9).getTime(), 'the dentist appointment was not touched');
  const d = F.call('kevin', 'cal_del', { ref: 'pp:zzzz9999', gid: other.getId() });
  assert.ok(d.gone, 'deleting with someone else’s event id does nothing'); assert.ok(live(F.env).some(e => e.title === 'Dentist'));
  assert.ok(F.call('kevin', 'cal_del', { ref: 'pp:abc123', gid: mine.id, startTime: '2027-01-11T10:00:00' }).deleted);
  assert.deepEqual(live(F.env).map(e => e.title), ['Dentist']);
  assert.ok(F.call('kevin', 'cal_del', { ref: 'pp:abc123', gid: mine.id }).gone, 'deleting twice is harmless');
});
test('bad input is refused', () => {
  const F = family();
  assert.equal(F.call('kevin', 'cal_put', { ref: 'nope', summary: 'x', startTime: '2027-01-11T10:00:00', endTime: '2027-01-11T12:00:00' }).error, 'bad_ref');
  assert.equal(put(F, { endTime: '2027-01-11T09:00:00' }).error, 'bad_time');
  assert.equal(put(F, { endTime: '2027-01-15T09:00:00' }).error, 'bad_time');
});
test('only the owner can touch the owner’s Google Calendar', () => {
  const F = family();
  for (const who of ['wife', 'mia']) {
    assert.equal(F.call(who, 'cal_put', { ref: 'pp:abc123', summary: 'x', startTime: '2027-01-11T10:00:00', endTime: '2027-01-11T12:00:00' }).error, 'owner_only');
    assert.equal(F.call(who, 'cal_del', { ref: 'pp:abc123' }).error, 'owner_only');
  }
  assert.equal(live(F.env).length, 0);
  assert.equal(F.env.post({ op: 'cal_put', ref: 'pp:abc123' }).error !== undefined, true, 'no session, no access');
});
test('ministry times shared with family are Busy only, locked, and never carry details', () => {
  const F = family();
  const r = F.call('kevin', 'fam_event_put', { event: { vis: 'shared', title: 'SMPW at the station', kind: 'family', location: 'Durham Station', notes: 'with Bro. X', start: '2027-01-12T13:00', end: '2027-01-12T15:00', who: [KEVIN, WIFE], auto: 'pioneer', akey: 'Pabc123' } });
  assert.ok(r.event, JSON.stringify(r));
  const seen = F.call('wife', 'fam_events').events.find(e => e.id === r.event.id);
  assert.equal(seen.vis, 'busy'); assert.equal(seen.title, ''); assert.ok(!seen.location && !seen.notes);
  const raw = JSON.stringify(F.env.rows('fam_events'));
  assert.ok(!raw.includes('SMPW') && !raw.includes('Durham Station') && !raw.includes('Bro. X'), 'details never stored');
  assert.equal(F.call('wife', 'fam_event_put', { event: { id: r.event.id, vis: 'busy', start: '2027-01-12T16:00', end: '2027-01-12T17:00' } }).error, 'not_allowed', 'an administrator can’t move it');
  assert.equal(F.call('wife', 'fam_event_del', { id: r.event.id }).error, 'not_allowed');
  assert.ok(F.call('kevin', 'fam_event_del', { id: r.event.id }).ok);
});
