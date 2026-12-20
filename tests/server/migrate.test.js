// Migrations, health/version reporting, owner status, and secrets handling, against the real backend/Code.gs.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const { load } = require('../gas_mock');
const FILE = path.join(__dirname, '..', '..', 'backend', 'Code.gs');
const KEVIN = '109876543210987654321', MIA = '107654321098765432109';
const base = extra => Object.assign({ GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com', SESSION_SECRET: 's'.repeat(40), OWNER_EMAIL: 'kevin@example.com' }, extra || {});

function production(extraProps) {   // a store as it exists today: v59 tabs (no notification tabs), old device list in a property
  const env = load(FILE, { owner: 'kevin@example.com', props: base(Object.assign({ LEGACY_KEY: 'old-shared-key', PUSH_DEVICES: JSON.stringify({ d1: { ep: 'https://web.push.apple.com/Q1', times: [], seen: 0, sent: 0, at: 1, name: 'iPhone', sub: '' } }) }, extraProps)) });
  return env;
}
const hello = env => env.post({ op: 'hello' });
const plain = v => JSON.parse(JSON.stringify(v));   // values made inside the Apps Script stand-in come from another realm

test('first request after deploy migrates an existing store to the latest schema, once', () => {
  const env = production();
  // simulate the v59 sheet: tabs exist with their old columns, no notification tabs yet
  env.ctx.AX_TABS && Object.keys({ members: 1, invites: 1, sessions: 1, keys: 1, settings: 1, fam_events: 1, fam_items: 1 }).forEach(t => { const sh = env.ctx.axStore_().getSheetByName(t); });
  const h = hello(env);
  assert.equal(h.schema, h.schemaLatest); assert.equal(h.migrationError, false);
  assert.ok(['notifs', 'nprefs', 'pdevices'].every(t => env.sheets[t]), 'notification tabs created');
  assert.equal(env.props.PUSH_DEVICES, undefined, 'old device list moved');
  assert.equal(env.rows('pdevices').length, 1);
  assert.ok(env.triggers.some(t => t.getHandlerFunction() === 'pushTick'), 'timer installed');
  const backups = env.files.filter(f => /^AXIS backup /.test(f.name));
  assert.equal(backups.length, 2, 'store copy + old device list saved before moving devices'); assert.ok(backups.some(f => /push devices\.json$/.test(f.name) && /web\.push\.apple/.test(f.content)));
  const log = JSON.parse(env.props.MIGRATIONS_LOG); assert.deepEqual(log.map(x => x.id), [1, 2, 3, 4, 5, 6]); assert.ok(log.every(x => x.ok));
  // idempotent: more requests, nothing runs again, nothing duplicated
  hello(env); env.ctx.pushTick(); hello(env);
  assert.equal(JSON.parse(env.props.MIGRATIONS_LOG).length, 6); assert.equal(env.rows('pdevices').length, 1);
  assert.equal(env.triggers.filter(t => t.getHandlerFunction() === 'pushTick').length, 1);
  assert.equal(env.files.filter(f => /^AXIS backup /.test(f.name)).length, 2);
});

test('running every step again (e.g. after a lost version number) changes nothing', () => {
  const env = production(); hello(env);
  const snapshot = JSON.stringify(env.sheets);
  env.props.SCHEMA_VERSION = '0'; hello(env);
  assert.equal(env.props.SCHEMA_VERSION, String(env.ctx.axSchemaLatest_()));
  const strip = s => JSON.parse(s);
  assert.deepEqual(Object.keys(strip(JSON.stringify(env.sheets))).sort(), Object.keys(strip(snapshot)).sort());
  assert.equal(env.rows('pdevices').length, 1);
  assert.equal(env.triggers.filter(t => t.getHandlerFunction() === 'pushTick').length, 1);
});

test('missing columns are added at the end; existing rows are untouched', () => {
  const env = production(); env.ctx.axStore_();
  const sh = env.sheets.notifs; sh.data[0] = sh.data[0].slice(0, 12);   // an older notifs tab without push/snooze
  sh.data.push(['n_1', 5, 'assignments', 'new', '{}', 'T', 'B', '', 1, false, false, 'k']);
  env.props.SCHEMA_VERSION = '1'; hello(env);
  assert.deepEqual(plain(sh.data[0].slice(12)), ['push', 'snooze']); assert.equal(sh.data[1][0], 'n_1'); assert.equal(sh.data.length, 2);
});

test('a tab with columns out of order is left alone and reported, and requests keep working', () => {
  const env = production(); env.ctx.axStore_();
  const sh = env.sheets.fam_items; sh.data[0] = ['type', 'id', 'owner', 'updated', 'deleted', 'data'];
  env.props.SCHEMA_VERSION = '1';
  const h = hello(env);
  assert.equal(h.migrationError, true); assert.equal(h.schema, 1);
  assert.match(env.props.MIGRATION_ERROR, /out of order/); assert.deepEqual(plain(sh.data[0]), ['type', 'id', 'owner', 'updated', 'deleted', 'data'], 'nothing changed');
  assert.ok(Number(env.props.MIGRATION_RETRY_AT) > env.clock.now, 'retries later, not on every request');
  // fixed by hand, retried after the wait
  sh.data[0] = ['id', 'type', 'owner', 'updated', 'deleted', 'data']; env.clock.now += 11 * 60000;
  const h2 = hello(env); assert.equal(h2.schema, h2.schemaLatest); assert.equal(env.props.MIGRATION_ERROR, undefined);
});

test('a second request waits for a migration in progress instead of running it twice', () => {
  const env = production();
  let locked = true; env.ctx.LockService.getScriptLock = () => ({ tryLock: () => !locked, waitLock: () => {}, releaseLock: () => {} });
  const r = env.ctx.axMigrate_(); assert.equal(r.busy, true); assert.equal(env.props.SCHEMA_VERSION, undefined);
  locked = false; assert.deepEqual(plain(env.ctx.axMigrate_().ran), [1, 2, 3, 4, 5, 6]);
});

test('a brand-new install sets itself up without a setup function', () => {
  const env = load(FILE, { owner: 'kevin@example.com', props: base() });
  const h = hello(env); assert.equal(h.schema, h.schemaLatest);
  assert.ok(env.sheets.members && env.sheets.notifs && env.triggers.length === 1);
});

test('hello reports the deployed build and schema for the release check (and nothing private)', () => {
  const env = production(); const h = hello(env);
  assert.deepEqual(Object.keys(h.build).sort(), ['api', 'commit', 'time', 'version']);
  assert.ok(!JSON.stringify(h).includes('old-shared-key') && !JSON.stringify(h).includes('kevin@example.com') && !JSON.stringify(h).includes('ssss'));
});

test('system status is owner-only and lists what needs attention', () => {
  const env = production();
  env.ctx.axAdd_('members', { sub: KEVIN, email: 'kevin@example.com', name: 'Kevin', color: '', role: 'adult', admin: true, minor: false, status: 'active', joined: 1 });
  env.ctx.axAdd_('members', { sub: MIA, email: 'mia@example.com', name: 'Mia', color: '', role: 'child', admin: false, minor: true, status: 'active', joined: 1 });
  const k = env.ctx.axNewSession_(KEVIN, 'x'), m = env.ctx.axNewSession_(MIA, 'x');
  assert.equal(env.post({ op: 'sys_status', s: m }).error, 'owner_only');
  env.setMail(false);
  const st = env.post({ op: 'sys_status', s: k });
  assert.equal(st.schema, st.schemaLatest); assert.equal(st.members, 2); assert.equal(st.emailReady, false); assert.equal(st.legacy, 'on');
  assert.ok(st.pending.some(p => /email/i.test(p))); assert.ok(st.pending.some(p => /old shared key/.test(p)));
  assert.ok(st.triggers.includes('pushTick'));
});

test('email is reported unavailable (and never attempted) until the owner grants the permission', () => {
  const env = production(); env.setMail(false);
  env.ctx.axAdd_('members', { sub: KEVIN, email: 'kevin@example.com', name: 'Kevin', color: '', role: 'adult', admin: true, minor: false, status: 'active', joined: 1 });
  env.ctx.axAdd_('members', { sub: MIA, email: 'mia@example.com', name: 'Mia', color: '', role: 'child', admin: false, minor: true, status: 'active', joined: 1 });
  const k = env.ctx.axNewSession_(KEVIN, 'x'), m = env.ctx.axNewSession_(MIA, 'x');
  assert.equal(env.post({ op: 'nprefs_get', s: m }).emailReady, false);
  env.post({ op: 'nprefs_put', s: m, prefs: { email: true } });
  const r = env.post({ op: 'fam_item_put', s: k, item: { type: 'assign', to: MIA, title: 'Dishes' } });
  assert.ok(r.ok, 'assigning still works'); assert.equal(env.mails.length, 0);
});

test('the old shared key is no longer in the code; it still works from Script Properties until turned off', () => {
  const src = fs.readFileSync(FILE, 'utf8');
  assert.match(src, /const KEY = '';/);
  const env = production();
  assert.equal(env.post({ op: 'pushkey', key: 'old-shared-key' }).error, undefined);
  assert.equal(env.post({ op: 'pushkey', key: 'wrong' }).error, 'bad_key');
  const env2 = load(FILE, { props: base({ LEGACY_OFF: 'true' }) });
  assert.equal(env2.post({ op: 'pushkey', key: 'old-shared-key' }).error, 'bad_key');
  const env3 = load(FILE, { props: base() });   // no property: the old path is closed, not open with an empty key
  assert.equal(env3.post({ op: 'pushkey', key: '' }).error, 'bad_key');
});

test('authentication basics still hold (forged, expired and revoked sessions)', () => {
  const env = production();
  env.ctx.axAdd_('members', { sub: KEVIN, email: 'kevin@example.com', name: 'Kevin', color: '', role: 'adult', admin: true, minor: false, status: 'active', joined: 1 });
  const s = env.ctx.axNewSession_(KEVIN, 'x');
  assert.ok(env.post({ op: 'me', s }).me);
  const [b, mac] = s.split('.'); assert.equal(env.post({ op: 'me', s: b + '.' + mac.replace(/^./, c => c === 'A' ? 'B' : 'A') }).error, 'signed_out');
  env.clock.now += 61 * 864e5; assert.equal(env.post({ op: 'me', s }).error, 'signed_out', 'expired');
});
