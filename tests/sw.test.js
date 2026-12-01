// Runs the real sw.js in a simulated service-worker environment.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), vm = require('vm'), path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');

function sw({ cfg, server, reminders }) {
  const handlers = {}, shown = [], calls = [], opened = [], store = {};
  const cache = name => ({ match: async k => { const v = store[name + k]; return v === undefined ? undefined : { json: async () => JSON.parse(v) }; },
    put: async (k, r) => { store[name + k] = typeof r === 'string' ? r : await r.text(); }, delete: async k => { delete store[name + k]; }, addAll: async () => {} });
  if (cfg) store['ax-sw./ax-sw.json'] = JSON.stringify(cfg);
  if (reminders) store['kl-remind./kl-remind.json'] = JSON.stringify(reminders);
  class Resp { constructor(b) { this.b = b; } async text() { return this.b; } async json() { return JSON.parse(this.b); } clone() { return this; } }
  const self = {
    addEventListener: (t, f) => { (handlers[t] = handlers[t] || []).push(f); },
    registration: { showNotification: async (title, opts) => { shown.push({ title, opts }); } },
    clients: { matchAll: async () => [], openWindow: async u => { opened.push(u); }, claim: async () => {} }, skipWaiting: () => {}, location: { origin: 'https://x' }
  };
  const ctx = { self, caches: { open: async n => cache(n), keys: async () => [], match: async () => undefined, delete: async () => {} }, Response: Resp, URL, JSON, Math, Date, Promise, console,
    fetch: async (url, o) => { const body = JSON.parse(o.body); calls.push(body); if (server === 'offline') throw new Error('offline'); return new Resp(JSON.stringify(server(body))); } };
  vm.createContext(ctx); vm.runInContext(SRC, ctx);
  const fire = async (type, ev) => { const ps = []; ev.waitUntil = p => ps.push(p); (handlers[type] || []).forEach(h => h(ev)); await Promise.all(ps); };
  return { push: () => fire('push', {}), click: (data, action) => fire('notificationclick', { action: action || '', notification: { data, close() {} } }), shown, calls, opened };
}
const CFG = { url: 'https://script.google.com/macros/s/X/exec', s: 'sess.tok', device: 'd1' };

test('signed-in family push: asks the server, shows who + title with action buttons', async () => {
  const w = sw({ cfg: CFG, server: b => b.op === 'notif_pull' ? { items: [{ id: 'n1', title: 'New responsibility', body: 'Kevin assigned you: Clean the kitchen', created: 1, ref: { kind: 'assign', id: 'a1' }, acts: ['ack', 'done'] }], more: 0, unread: 1, mr: false } : {} });
  await w.push();
  assert.deepEqual(w.calls[0], { op: 'notif_pull', s: 'sess.tok', device: 'd1' });
  assert.equal(w.shown.length, 1); assert.equal(w.shown[0].title, 'New responsibility'); assert.equal(w.shown[0].opts.body, 'Kevin assigned you: Clean the kitchen');
  assert.deepEqual(w.shown[0].opts.actions.map(a => a.title), ['Acknowledge', 'Mark done']); assert.equal(w.shown[0].opts.tag, 'axn-n1');
});
test('a Mindful Reset push for a signed-in person still shows Mindful Reset', async () => {
  const w = sw({ cfg: CFG, server: () => ({ items: [], unread: 0, mr: true }) });
  await w.push(); assert.equal(w.shown.length, 1); assert.equal(w.shown[0].title, 'Mindful Reset');
});
test('not signed in to a family account: unchanged behaviour (Mindful Reset), no server call', async () => {
  const w = sw({ cfg: null, server: () => { throw new Error('should not call'); } });
  await w.push(); assert.equal(w.calls.length, 0); assert.equal(w.shown[0].title, 'Mindful Reset');
});
test('offline: a neutral notification, never a wrong Mindful Reset', async () => {
  const w = sw({ cfg: CFG, server: 'offline' });
  await w.push(); assert.equal(w.shown.length, 1); assert.equal(w.shown[0].title, 'AXIS'); assert.match(w.shown[0].opts.body, /new notification/);
});
test('already read on another device: something is still shown (iPhone requires it)', async () => {
  const w = sw({ cfg: CFG, server: () => ({ items: [], unread: 0, mr: false }) });
  await w.push(); assert.equal(w.shown.length, 1); assert.match(w.shown[0].opts.body, /caught up/);
});
test('a device’s own timed task reminder still shows', async () => {
  const w = sw({ cfg: CFG, server: () => ({ items: [], unread: 0, mr: false }), reminders: [{ id: 't1', at: Date.now(), t: 'Call the dentist' }] });
  await w.push(); assert.equal(w.shown[0].title, 'Task reminder');
});
test('more than four new: a summary line', async () => {
  const items = [1, 2, 3, 4].map(i => ({ id: 'n' + i, title: 'T' + i, body: 'b', created: i, ref: {}, acts: [] }));
  const w = sw({ cfg: CFG, server: () => ({ items, more: 3, unread: 7, mr: false }) });
  await w.push(); assert.equal(w.shown.length, 5); assert.match(w.shown[4].opts.body, /3 more updates/);
});
test('action buttons call the server (which checks permission) and mark it read', async () => {
  const w = sw({ cfg: CFG, server: () => ({ ok: true }) });
  await w.click({ id: 'n1', ref: { kind: 'assign', id: 'a1' }, url: './?axn=n1' }, 'done');
  assert.deepEqual(w.calls.map(c => c.op), ['fam_assign', 'notif_read']); assert.equal(w.calls[0].status, 'done'); assert.equal(w.calls[0].id, 'a1');
  const w2 = sw({ cfg: CFG, server: () => ({ ok: true }) });
  await w2.click({ id: 'n2', ref: { kind: 'event', id: 'e1' } }, 'no'); assert.deepEqual(w2.calls[0], { s: 'sess.tok', op: 'fam_rsvp', id: 'e1', answer: 'no' });
  const w3 = sw({ cfg: CFG, server: () => ({ error: 'not_allowed' }) });
  await w3.click({ id: 'n3', ref: { kind: 'assign', id: 'a9' }, url: './?axn=n3' }, 'done'); assert.deepEqual(w3.opened, ['./?axn=n3'], 'refused: opens AXIS instead');
});
test('tapping the notification opens AXIS at it', async () => {
  const w = sw({ cfg: CFG, server: () => ({}) });
  await w.click({ id: 'n1', ref: { kind: 'assign', id: 'a1' }, url: './?axn=n1' }); assert.deepEqual(w.opened, ['./?axn=n1']);
});
