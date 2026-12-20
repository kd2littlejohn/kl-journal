/**
 * AXIS backend (Google Apps Script). Formerly the KL Journal bridge.
 *
 * This file lives in GitHub (backend/Code.gs) and is deployed automatically by the release workflow
 * (.github/workflows/release.yml): tests → push to the existing Apps Script project → new version →
 * the existing web-app deployment is moved to it (same URL) → health check, with automatic rollback.
 * Database changes are versioned migrations (AX_SCHEMA below) that run themselves on the first request
 * after a deploy, under a lock, with a Drive backup before risky steps. See DEPLOYMENT.md.
 *
 * Secrets never live in this file. They are Script Properties in the Apps Script project:
 *   GOOGLE_CLIENT_ID, SESSION_SECRET, OWNER_EMAIL, LEGACY_KEY (old shared key, until turned off),
 *   PUSH_VAPID_D (push signing key), OPENAI_API_KEY / ANTHROPIC_API_KEY (optional AI features).
 */
// The old shared key now lives only in Script Properties (LEGACY_KEY); it is never in source control.
// Turn it off from AXIS (More › Account & family) once every device signs in with Google.
const KEY = '';

// Filled in by the release workflow at deploy time (version, commit, time). 'api' rises when operations are added;
// operations are never removed or changed incompatibly, so older copies of the app keep working during updates.
const AX_BUILD = { version: 'dev', commit: 'local', time: 0, api: 7 };

const FOLDER_NAME = 'KL Journal'; // keep: your existing Drive backups live in this folder
const FILE_NAME = 'kl-journal-data.json';

function setup() {
  // Touches Calendar and Drive once so Google asks for permission.
  const n = CalendarApp.getAllCalendars().length;
  const f = dataFile_();
  Logger.log('Ready. Calendars found: ' + n + '. Journal file: ' + f.getUrl());
}

function doGet() {
  try { axMigrate_(); } catch (err) {}
  return ContentService.createTextOutput('AXIS bridge is running. Version ' + AX_BUILD.version + ' (' + String(AX_BUILD.commit).slice(0, 7) + ').');
}

function doPost(e) {
  try { axMigrate_(); } catch (err) { console.error('migrations: ' + err); }
  // Google's redirect sign-in (iPhone/iPad) arrives as a form post with a "credential" field.
  if (e && e.parameter && e.parameter.credential && !(e.postData && /json|text\/plain/.test(String(e.postData.type || '')) && String(e.postData.contents || '').charAt(0) === '{')) return axLoginForm_(e);
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out_({ error: 'bad_request' }); }
  if (!req || typeof req.op !== 'string') return out_({ error: 'bad_request' });
  // The Pioneer widget has a separate, narrowly scoped capability; it cannot use account operations.
  if (req.op === 'ppw_read' || req.op === 'ppw_submit') {
    try { return out_(ppwDevice_(req)); }
    catch (err) { return out_({ error: String(err && err.message || err) }); }
  }
  // New: every request is a signed-in family member (see "AXIS accounts" below).
  if (req.s || AX_OPEN[req.op]) {
    try { const res = axRoute_(req, e); try { ntFlush_(); } catch (x) {} return out_(res); }
    catch (err) { NT_Q = []; NT_EMAIL = []; return out_({ error: String(err && err.message || err) }); }
  }
  // Old shared key: only while it hasn't been turned off, and only for the owner's own tools.
  const lk = axLegacyKey_();
  if (!axLegacyOpen_() || !lk || !axEq_(String(req.key || ''), lk)) return out_({ error: 'bad_key' });
  try { return out_(axLegacyOps_(req, { owner: true, legacy: true, sub: 'legacy' })); }
  catch (err) { return out_({ error: 'failed', message: String(err && err.message || err) }); }
}

// The owner's tools (Calendar, Drive backup) plus AI and push, shared by the new and old paths.
function axLegacyOps_(req, me) {
  if (AX_OWNER_ONLY[req.op] && !me.owner) throw new Error('owner_only');
  {
    switch (req.op) {
      case 'ping': return ping_();
      case 'calendars': return calendars_();
      case 'events': return events_(req);
      case 'create': return create_(req);
      case 'cal_put': return calPut_(req);
      case 'cal_del': return calDel_(req);
      case 'load': return load_();
      case 'save': return save_(req);
      case 'vision': return vision_(req);
      case 'transcribe': return transcribe_(req);
      case 'summarize': return summarize_(req);
      case 'pushkey': return pushKey_();
      case 'pushsub': return pushSub_(req, me);
      case 'pushplan': return pushPlan_(req, me);
      case 'pushbeat': return pushBeat_(req, me);
      case 'pushunsub': return pushUnsub_(req, me);
      case 'pushtest': return pushTest_(req, me);
      default: throw new Error('unknown_op');
    }
  }
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function ping_() {
  return { ok: true, email: Session.getEffectiveUser().getEmail(), calendars: CalendarApp.getAllCalendars().length, timeZone: Session.getScriptTimeZone() };
}

// ---------- Calendar ----------
function calendars_() {
  return {
    calendars: CalendarApp.getAllCalendars().map(function (c) {
      return { id: c.getId(), summary: c.getName(), primary: c.isMyPrimaryCalendar() };
    })
  };
}

function ymd_(d) { return Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd'); }

function events_(req) {
  const cal = req.calendarId ? CalendarApp.getCalendarById(req.calendarId) : CalendarApp.getDefaultCalendar();
  if (!cal) return { events: [] };
  const start = new Date(req.startTime), end = new Date(req.endTime);
  const opts = req.fullText ? { search: String(req.fullText) } : undefined;
  const list = opts ? cal.getEvents(start, end, opts) : cal.getEvents(start, end);
  const max = Math.min(Number(req.pageSize) || 250, 500);
  const events = [];
  for (let i = 0; i < list.length && events.length < max; i++) {
    const ev = list[i];
    let declined = false;
    try { declined = ev.getMyStatus() === CalendarApp.GuestStatus.NO; } catch (err) {}
    if (declined) continue;
    const all = ev.isAllDayEvent();
    events.push({
      id: ev.getId() + '_' + ev.getStartTime().getTime(),
      status: 'confirmed',
      summary: ev.getTitle(),
      start: all ? { date: ymd_(ev.getAllDayStartDate()) } : { dateTime: ev.getStartTime().toISOString() },
      end: all ? { date: ymd_(ev.getAllDayEndDate()) } : { dateTime: ev.getEndTime().toISOString() },
      location: ev.getLocation() || '',
      description: (ev.getDescription() || '').slice(0, 2000),
      attendees: []
    });
  }
  return { events: events };
}

function create_(req) {
  const cal = req.calendarId ? CalendarApp.getCalendarById(req.calendarId) : CalendarApp.getDefaultCalendar();
  if (!cal) return { error: 'no_calendar' };
  const opts = { description: req.description || '' };
  let ev;
  if (req.allDay) {
    const p = String(req.date || req.startTime).slice(0, 10).split('-').map(Number);
    ev = cal.createAllDayEvent(req.summary || 'Untitled', new Date(p[0], p[1] - 1, p[2]), opts);
    try { ev.setTransparency(CalendarApp.EventTransparency.TRANSPARENT); } catch (err) {}
  } else {
    ev = cal.createEvent(req.summary || 'Untitled', new Date(req.startTime), new Date(req.endTime), opts);
  }
  return { id: ev.getId() };
}

// ---------- Pioneer Planner: one Google Calendar event per approved session ----------
// Every event AXIS makes carries its own reference ("pp:<id>") in the description. Updates and deletes only ever touch
// events that carry that reference, so nothing else on the calendar can be changed, and a retry never makes a duplicate.
function calOf_(req) {
  const cal = req.calendarId ? CalendarApp.getCalendarById(String(req.calendarId)) : CalendarApp.getDefaultCalendar();
  if (!cal) throw new Error('no_calendar');
  return cal;
}
function calRef_(req) {
  const ref = String(req.ref || '');
  if (!/^pp:[a-z0-9]{4,40}$/i.test(ref)) throw new Error('bad_ref');
  return ref;
}
function calOwned_(ev, ref) {
  try { return !!ev && String(ev.getDescription() || '').indexOf(ref) >= 0; } catch (err) { return false; }
}
function calFind_(cal, req, ref, around) {
  if (req.gid) {
    let ev = null;
    try { ev = cal.getEventById(String(req.gid)); } catch (err) { ev = null; }
    if (calOwned_(ev, ref)) return ev;
  }
  const t = around && !isNaN(around.getTime()) ? around.getTime() : Date.now();
  const list = cal.getEvents(new Date(t - 62 * 86400000), new Date(t + 62 * 86400000), { search: ref });
  for (let i = 0; i < list.length; i++) if (calOwned_(list[i], ref)) return list[i];
  return null;
}
function calPut_(req) {
  const cal = calOf_(req), ref = calRef_(req);
  const start = new Date(req.startTime), end = new Date(req.endTime);
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || end <= start || end - start > 2 * 86400000) throw new Error('bad_time');
  const title = String(req.summary || 'Ministry').slice(0, 120);
  let desc = String(req.description || '').slice(0, 500);
  if (desc.indexOf(ref) < 0) desc = (desc + ' ' + ref).trim();
  const ev = calFind_(cal, req, ref, start);
  if (ev) {
    ev.setTitle(title); ev.setTime(start, end); ev.setDescription(desc);
    return { id: ev.getId(), updated: true };
  }
  const made = cal.createEvent(title, start, end, { description: desc });
  return { id: made.getId(), created: true };
}
function calDel_(req) {
  const cal = calOf_(req), ref = calRef_(req);
  const ev = calFind_(cal, req, ref, req.startTime ? new Date(req.startTime) : null);
  if (!ev) return { ok: true, gone: true };
  ev.deleteEvent();
  return { ok: true, deleted: true };
}

// ---------- Drive (journal copy) ----------
function dataFile_() {
  const folders = DriveApp.getFoldersByName(FOLDER_NAME);
  const folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(FOLDER_NAME);
  const files = folder.getFilesByName(FILE_NAME);
  return files.hasNext() ? files.next() : folder.createFile(FILE_NAME, '{"docs":{}}', 'application/json');
}

function readStore_(file) {
  try { const s = JSON.parse(file.getBlob().getDataAsString()); return s && s.docs ? s : { docs: {} }; }
  catch (err) { return { docs: {} }; }
}

function load_() {
  const s = readStore_(dataFile_());
  return { docs: s.docs, at: s.at || 0 };
}

// Merges changed documents: for each key the newer copy (by _u) wins.
function save_(req) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const file = dataFile_();
    const s = readStore_(file);
    const incoming = req.docs || {};
    let changed = 0;
    Object.keys(incoming).forEach(function (k) {
      const nd = incoming[k], od = s.docs[k];
      if (!nd) return;
      if (!od || (Number(nd._u) || 0) >= (Number(od._u) || 0)) { s.docs[k] = nd; changed++; }
    });
    s.at = Date.now();
    if (changed) file.setContent(JSON.stringify(s));
    return { ok: true, changed: changed, at: s.at };
  } finally {
    lock.releaseLock();
  }
}

// ---------- Optional: read a photo with Claude (only when you ask, only if you added a key) ----------
const VISION_MODEL = 'claude-sonnet-5-5';
const VISION_PROMPT = [
  'You read photos and screenshots for a personal journal app and turn them into records the person can approve.',
  'Rules: only report what is actually visible. Never invent dates, times, numbers, names or responsibilities.',
  'If something is unclear, put it in "unreadable" or leave the field empty. Completed workouts are "move"; plans or goals for the future are "task".',
  'Group related lines into one item when they belong together (one appointment, one workout, one body report). A personal photo with no actionable content gets a single "journal" item.',
  'Return ONLY JSON with this shape, no other text:',
  '{"type":"checklist|cleaning|list|appt|workout|body|bible|sms|book|quote|receipt|bill|brainstorm|photo|note|unclear",',
  ' "summary":"one sentence","text":"all readable text, line by line",',
  ' "items":[{"kind":"task|appt|move|body|snote|quote|question|journal|idea","title":"short","date":"YYYY-MM-DD or empty","time":"HH:MM 24h or empty",',
  '   "group":"Health & Wellness|Spiritual|Routine Development|Research|Family & Household|Fitness|Personal Development|Work|General","notes":["short"],"confidence":"high|medium|low",',
  '   "move":{"activity":"run|walk|cycle|workout|pushups|pullups|squats|plank|strength","distance_mi":0,"duration_sec":0,"sets":[0],"reps":0,"weight_lb":0,"exercise":"","kcal":0,"avg_hr":0},',
  '   "body":{"weight_lb":0,"body_fat_pct":0,"bmi":0,"muscle_lb":0,"skeletal_pct":0,"water_pct":0,"visceral":0,"bone_lb":0,"bmr":0,"metabolic_age":0,"protein_pct":0},',
  '   "study":{"ref":"Bible reference","type":"Bible reading|Personal study|Meeting prep|Research|Other"},"quote":{"text":"","by":""}}],',
  ' "unreadable":["anything you could not read reliably"]}',
  'Only include move/body/study/quote objects on items of that kind, and only with fields that are visible. Never include card or account numbers.'
].join('\n');

function vision_(req) {
  const apiKey = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!apiKey) return { error: 'no_ai_key' };
  const imgs = (req.images || []).slice(0, 4).filter(function (i) {
    return i && /^image\/(jpeg|png|webp)$/.test(i.mime) && typeof i.data === 'string' && i.data.length < 7000000;
  });
  if (!imgs.length) return { error: 'no_image' };
  const content = imgs.map(function (i) { return { type: 'image', source: { type: 'base64', media_type: i.mime, data: i.data } }; });
  const note = String(req.note || '').slice(0, 2000);
  content.push({ type: 'text', text: VISION_PROMPT + '\nToday is ' + String(req.today || '') + ' (' + String(req.tz || '') + ').' + (note ? '\nThe person also wrote: ' + note : '') });
  const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify({ model: VISION_MODEL, max_tokens: 2500, messages: [{ role: 'user', content: content }] })
  });
  const code = res.getResponseCode();
  if (code !== 200) return { error: 'ai_http_' + code };
  const body = JSON.parse(res.getContentText());
  const text = (body.content || []).map(function (c) { return c.text || ''; }).join('');
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return { error: 'ai_no_json' };
  try { return { result: JSON.parse(text.slice(a, b + 1)) }; } catch (err) { return { error: 'ai_bad_json' }; }
}

// =====================================================================================
// Mindful Reset: Web Push reminders while the app is closed
// The app uploads only the times of upcoming check-ins. A 5-minute timer sends any that are due.
// Pushes carry no content; the app's service worker shows a gentle Mindful Reset notification.
// =====================================================================================
const PUSH_SUBJECT = 'https://kd2littlejohn.github.io/kl-journal/';
const PUSH_GRACE_MS = 10 * 60 * 1000;   // a reminder more than 10 min late is skipped, never piled up
const PUSH_SEEN_MS = 6 * 60 * 1000;     // app open on that device in the last 6 min -> it shows check-ins itself

function setupPush() {
  const k = pushKeys_();
  pushEnsureTrigger_();
  Logger.log('Push reminders ready. Public key: ' + k.pub);
}
function pushEnsureTrigger_() {
  const has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'pushTick'; });
  if (!has) ScriptApp.newTrigger('pushTick').timeBased().everyMinutes(5).create();
}
// Devices live in the AXIS Store's "pdevices" tab (a script property holds only 9 KB, too little for a family).
function pushStore_() {
  const out = {};
  axRows_('pdevices').forEach(function (r) { let x = {}; try { x = JSON.parse(String(r.o.data || '{}')); } catch (e) {} x.ep = String(r.o.ep); x.name = String(r.o.name || ''); x.sub = r.o.sub === '' ? '' : axK_(r.o.sub); x.sid = String(r.o.sid || ''); out[String(r.o.id)] = x; });
  const props = PropertiesService.getScriptProperties(), old = props.getProperty('PUSH_DEVICES');
  if (old) { try { const o = JSON.parse(old); Object.keys(o).forEach(function (id) { if (!out[id]) out[id] = o[id]; }); pushSave_(out); } catch (e) {} props.deleteProperty('PUSH_DEVICES'); }
  return out;
}
function pushSave_(d) {
  const sh = axSheet_('pdevices'), n = sh.getLastRow() - 1, h = AX_TABS.pdevices;
  if (n > 0) sh.getRange(2, 1, n, h.length).clearContent();
  const rows = Object.keys(d).map(function (id) { const v = d[id], x = {}; Object.keys(v).forEach(function (k) { if (['ep', 'name', 'sub', 'sid'].indexOf(k) < 0) x[k] = v[k]; });
    if (x.times && x.times.length > 400) x.times = x.times.slice(0, 400); if (x.hist) x.hist = x.hist.slice(-30);
    return [id, v.sub || '', v.sid || '', v.ep, v.name || '', JSON.stringify(x), Date.now()]; });
  if (rows.length) sh.getRange(2, 1, rows.length, h.length).setValues(rows);
  if (n > rows.length) { try { sh.deleteRows(rows.length + 2, n - rows.length); } catch (e) {} }
}
function pushLocked_(fn) { const lock = LockService.getScriptLock(); lock.waitLock(20000); try { return fn(); } finally { lock.releaseLock(); } }
function pushDev_(req) { const id = String(req.device || '').replace(/[^\w-]/g, '').slice(0, 40); if (!id) throw new Error('no_device'); return id; }
// a device belongs to the account that registered it; old-key requests may only touch old, unowned devices
function pushMine_(dev, me) { const owner = dev && dev.sub ? dev.sub : 'legacy'; if (dev && axK_(owner) !== axK_((me && me.sub) || 'legacy')) throw new Error('not_your_device'); }

function pushKey_() { return { key: pushKeys_().pub }; }
function pushSub_(req, me) {
  const id = pushDev_(req), s = req.sub || {};
  if (!/^https:\/\/[^\s/]+\/\S+$/.test(String(s.endpoint || '')) || String(s.endpoint).length > 1000) return { error: 'bad_sub' };
  try { pushEnsureTrigger_(); } catch (err) { return { error: 'needs_setup' }; }
  return pushLocked_(function () {
    const d = pushStore_(); pushMine_(d[id], me);
    d[id] = { ep: String(s.endpoint), times: (d[id] && d[id].times) || [], seen: 0, sent: 0, at: Date.now(), name: String(req.name || '').slice(0, 40), sub: me && !me.legacy ? me.sub : '', sid: me && me.sid ? String(me.sid) : '' };
    pushSave_(d); return { ok: true, devices: Object.keys(d).length };
  });
}
function pushPlan_(req, me) {
  const id = pushDev_(req), now = Date.now();
  const times = (Array.isArray(req.times) ? req.times : []).map(Number)
    .filter(function (t) { return isFinite(t) && t > now - 60000 && t < now + 8 * 864e5; })
    .sort(function (a, b) { return a - b; }).slice(0, 400).map(function (t) { return Math.round(t / 60000); });
  return pushLocked_(function () {
    const d = pushStore_(); if (!d[id]) return { error: 'not_subscribed' }; pushMine_(d[id], me);
    d[id].times = times; d[id].seen = req.seen ? now : 0; d[id].at = now; pushSave_(d); return { ok: true, n: times.length };
  });
}
function pushBeat_(req, me) {
  const id = pushDev_(req);
  return pushLocked_(function () { const d = pushStore_(); if (!d[id]) return { error: 'not_subscribed' }; pushMine_(d[id], me); d[id].seen = Date.now(); pushSave_(d); return { ok: true }; });
}
function pushUnsub_(req, me) {
  const id = pushDev_(req);
  return pushLocked_(function () { const d = pushStore_(); if (d[id]) pushMine_(d[id], me); delete d[id]; pushSave_(d); return { ok: true }; });
}
function pushTest_(req, me) {
  const id = pushDev_(req), d = pushStore_();
  if (!d[id]) return { error: 'not_subscribed' }; pushMine_(d[id], me);
  const code = pushSend_(d[id].ep);
  if (code === 404 || code === 410) { pushUnsub_(req, me); return { error: 'expired' }; }
  return code >= 200 && code < 300 ? { ok: true } : { error: 'push_http_' + code };
}
// runs every 5 minutes
function pushTick() {
  try { axMigrate_(); } catch (err) { console.error('migrations: ' + err); }
  pushLocked_(function () {
    const d = pushStore_(), now = Date.now(); let changed = false;
    Object.keys(d).forEach(function (id) {
      const v = d[id], before = (v.times || []).length;
      const due = (v.times || []).filter(function (m) { const t = m * 60000; return t <= now && t > now - PUSH_GRACE_MS; });
      v.times = (v.times || []).filter(function (m) { return m * 60000 > now; });
      if (v.times.length !== before) changed = true;
      if (!due.length) return;
      if (v.seen && now - v.seen < PUSH_SEEN_MS) return;          // the app is open there and handles it
      if (v.sent && now - v.sent < 3 * 60000) return;              // never two in a row
      v.queue = (v.queue || []).filter(function (x) { return x !== 'mr'; }).concat('mr');
      const code = pushSend_(v.ep); v.sent = now; changed = true;
      if (code === 404 || code === 410) delete d[id];              // subscription ended on that device
    });
    if (changed) pushSave_(d);
  });
  ntTick_();   // family reminders and held notifications
}
function pushSend_(endpoint) {
  const aud = endpoint.match(/^https:\/\/[^/]+/)[0], k = pushKeys_();
  const res = UrlFetchApp.fetch(endpoint, {
    method: 'post', payload: '', muteHttpExceptions: true,
    headers: { Authorization: 'vapid t=' + pushJwt_(aud, k) + ', k=' + k.pub, TTL: '600', Urgency: 'normal' }
  });
  return res.getResponseCode();
}
// ---------- VAPID keys + ES256 (P-256 ECDSA), plain JavaScript ----------
function pushKeys_() {
  const props = PropertiesService.getScriptProperties();
  let d = props.getProperty('PUSH_VAPID_D');
  if (!d) {
    let seed = []; for (let i = 0; i < 4; i++) seed = seed.concat(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Date.now() + Math.random()));
    const x = P256.mod(P256.toInt(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed)), P256.n - BigInt(1)) + BigInt(1);
    d = x.toString(16); props.setProperty('PUSH_VAPID_D', d);
  }
  const di = BigInt('0x' + d), Q = P256.mul(di, P256.G);
  return { d: di, pub: P256.b64url([4].concat(P256.toBytes(Q[0]), P256.toBytes(Q[1]))) };
}
function pushJwt_(aud, k) {
  const cache = CacheService.getScriptCache(), ck = 'vapid_' + Utilities.base64EncodeWebSafe(aud).slice(0, 200);
  const hit = cache.get(ck); if (hit) return hit;
  const enc = function (o) { return P256.b64url(Utilities.newBlob(JSON.stringify(o)).getBytes()); };
  const body = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud: aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: PUSH_SUBJECT });
  const jwt = body + '.' + P256.b64url(P256.sign(Utilities.newBlob(body).getBytes(), k.d));
  cache.put(ck, jwt, 6 * 3600); return jwt;
}
const P256 = (function () {
  const Z = BigInt(0), ONE = BigInt(1), TWO = BigInt(2), THREE = BigInt(3), B8 = BigInt(8), FF = BigInt(255);
  const p = BigInt('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff');
  const n = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
  const a = p - THREE;
  const G = [BigInt('0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'), BigInt('0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5')];
  function mod(x, m) { const r = x % m; return r < Z ? r + m : r; }
  function inv(x, m) { let a0 = mod(x, m), b0 = m, x0 = ONE, x1 = Z; while (a0 > ONE) { const q = a0 / b0; let t = b0; b0 = a0 % b0; a0 = t; t = x1; x1 = x0 - q * x1; x0 = t; } return mod(x0, m); }
  function add(P, Q) {
    if (!P) return Q; if (!Q) return P;
    if (P[0] === Q[0]) { if (mod(P[1] + Q[1], p) === Z) return null; const l = mod((THREE * P[0] * P[0] + a) * inv(TWO * P[1], p), p); const x = mod(l * l - TWO * P[0], p); return [x, mod(l * (P[0] - x) - P[1], p)]; }
    const l = mod((Q[1] - P[1]) * inv(Q[0] - P[0], p), p), x = mod(l * l - P[0] - Q[0], p); return [x, mod(l * (P[0] - x) - P[1], p)];
  }
  function mul(k, P) { let R = null, A = P; while (k > Z) { if (k & ONE) R = add(R, A); A = add(A, A); k >>= ONE; } return R; }
  function toInt(bytes) { let x = Z; for (let i = 0; i < bytes.length; i++) x = (x << B8) | BigInt(bytes[i] & 255); return x; }
  function toBytes(x) { const out = []; for (let i = 0; i < 32; i++) { out.unshift(Number(x & FF)); x >>= B8; } return out; }
  function sb(arr) { return arr.map(function (v) { return v > 127 ? v - 256 : v; }); }   // Apps Script uses signed bytes
  function hmac(key, msg) { return Utilities.computeHmacSha256Signature(sb(msg), sb(key)).map(function (v) { return v & 255; }); }
  function sign(msgBytes, d) {
    const h1 = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, msgBytes).map(function (v) { return v & 255; });
    const z = mod(toInt(h1), n), x = toBytes(d), hb = toBytes(z);
    // RFC 6979 deterministic nonce (no random number needed for signing)
    let V = [], K = []; for (let i = 0; i < 32; i++) { V.push(1); K.push(0); }
    K = hmac(K, V.concat([0], x, hb)); V = hmac(K, V); K = hmac(K, V.concat([1], x, hb)); V = hmac(K, V);
    for (;;) {
      V = hmac(K, V); const k = toInt(V);
      if (k > Z && k < n) {
        const R = mul(k, G), r = mod(R[0], n);
        if (r !== Z) { const s = mod(inv(k, n) * (z + r * d), n); if (s !== Z) return toBytes(r).concat(toBytes(s)); }
      }
      K = hmac(K, V.concat([0])); V = hmac(K, V);
    }
  }
  function b64url(bytes) { return Utilities.base64EncodeWebSafe(sb(bytes.map(function (v) { return v & 255; }))).replace(/=+$/, ''); }
  return { n: n, G: G, mod: mod, mul: mul, toInt: toInt, toBytes: toBytes, sign: sign, b64url: b64url };
})();

// =====================================================================================
// Voice Capture: transcribe one audio part (the app splits long recordings into parts)
// =====================================================================================
// First that works is used. OpenAI has announced the gpt-4o transcribe models will shut down on 2027-02-26;
// gpt-transcribe is next in line, then whisper-1, so this keeps working after that date without edits.
const TRANSCRIBE_MODELS = ['gpt-4o-mini-transcribe', 'gpt-transcribe', 'whisper-1'];
function transcribe_(req) {
  const key = PropertiesService.getScriptProperties().getProperty('OPENAI_API_KEY');
  if (!key) return { error: 'no_transcribe_key' };
  const data = String(req.data || '');
  if (!data) return { error: 'no_audio' };
  if (data.length > 27000000) return { error: 'too_big' };
  const mime = /^(audio|video)\/[\w.+-]+$/.test(String(req.mime || '')) ? req.mime : 'audio/mp4';
  const name = (String(req.name || 'audio.m4a').replace(/[^\w.\- ]/g, '').slice(-60)) || 'audio.m4a';
  let bytes;
  try { bytes = Utilities.base64Decode(data); } catch (err) { return { error: 'bad_audio' }; }
  let last = 0;
  // detail: 'time' = timestamps + confidence (whisper-1 verbose_json); 'speakers' = speaker labels (diarize model)
  if (req.detail === 'time' || req.detail === 'speakers') {
    const sp = req.detail === 'speakers';
    const payload = { file: Utilities.newBlob(bytes, mime, name), model: sp ? 'gpt-4o-transcribe-diarize' : 'whisper-1', response_format: sp ? 'diarized_json' : 'verbose_json' };
    if (sp) payload.chunking_strategy = 'auto'; else if (req.prompt) payload.prompt = String(req.prompt).slice(-800);
    const res = UrlFetchApp.fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'post', headers: { Authorization: 'Bearer ' + key }, payload: payload, muteHttpExceptions: true });
    last = res.getResponseCode();
    if (last === 200) {
      const j = JSON.parse(res.getContentText());
      const segs = (j.segments || []).slice(0, 2000).map(function (x) {
        return { s: Number(x.start) || 0, e: Number(x.end) || 0, t: String(x.text || ''), sp: sp ? String(x.speaker || '') : '',
          u: !sp && ((x.avg_logprob != null && x.avg_logprob < -1) || (x.no_speech_prob != null && x.no_speech_prob > 0.6) || (x.compression_ratio != null && x.compression_ratio > 2.4)) };
      });
      return { text: String(j.text || segs.map(function (x) { return x.t; }).join(' ')), segs: segs, model: payload.model };
    }
    // fall through to plain transcription if the detailed model isn't available
  }
  for (let i = 0; i < TRANSCRIBE_MODELS.length; i++) {
    const payload = { file: Utilities.newBlob(bytes, mime, name), model: TRANSCRIBE_MODELS[i], response_format: 'json' };
    if (req.prompt) payload.prompt = String(req.prompt).slice(-800);
    const res = UrlFetchApp.fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'post', headers: { Authorization: 'Bearer ' + key }, payload: payload, muteHttpExceptions: true
    });
    last = res.getResponseCode();
    if (last === 200) { const j = JSON.parse(res.getContentText()); return { text: String(j.text || ''), model: TRANSCRIBE_MODELS[i] }; }
    if (last !== 400 && last !== 404) break;   // only try the next model if this one isn't available
  }
  return { error: 'stt_http_' + last };
}

// ---------- AI summaries (only when the app's "Allow AI summaries" is on) ----------
const SUMMARY_MODELS = ['gpt-4o-mini', 'gpt-4.1-mini'];
function summarize_(req) {
  const key = PropertiesService.getScriptProperties().getProperty('OPENAI_API_KEY');
  if (!key) return { error: 'no_transcribe_key' };
  const text = String(req.text || '').slice(0, 30000);
  if (!text.trim()) return { error: 'no_text' };
  const sys = 'Summarize the user\'s note faithfully in 2 to 5 short sentences, then list any action items as lines starting with "• ". ' +
    'Use only what is in the note. Do not add facts, names, dates, scripture text or publication quotations that are not in it. ' +
    'If part of the note is unclear, write "(unclear)" rather than guessing. Plain text only.';
  let last = 0;
  for (let i = 0; i < SUMMARY_MODELS.length; i++) {
    const res = UrlFetchApp.fetch('https://api.openai.com/v1/chat/completions', {
      method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true,
      payload: JSON.stringify({ model: SUMMARY_MODELS[i], temperature: 0.2, messages: [{ role: 'system', content: sys }, { role: 'user', content: text }] })
    });
    last = res.getResponseCode();
    if (last === 200) { const j = JSON.parse(res.getContentText()); return { summary: String(((j.choices || [])[0] || {}).message ? j.choices[0].message.content : '').trim(), model: SUMMARY_MODELS[i] }; }
    if (last !== 400 && last !== 404) break;
  }
  return { error: 'sum_http_' + last };
}

// =====================================================================================
// AXIS accounts (family) — Google sign-in, sessions, encrypted private storage, family
// =====================================================================================
// Security model
//  * Every request (except sign-in and pairing) must carry an AXIS session token `s`. The token is
//    HMAC-signed with a secret kept in Script Properties and is checked against the sessions sheet,
//    so signing out or revoking a device works immediately. Nothing the app says about who it is
//    (email, user id) is trusted on its own.
//  * Sign-in uses a Google ID token, verified here: RS256 signature against Google's published keys,
//    audience = this project's client ID, issuer, expiry, and a verified email.
//  * Private data (journal, tasks, recordings, photos…) arrives already encrypted on the person's own
//    device with a key only they can unlock. This script — and the Google account that owns it —
//    stores scrambled text it cannot read.
//  * Calendar / Drive backup operations act on the owner's Google account, so only the owner may use them.
const AXIS_APP_URL = 'https://kd2littlejohn.github.io/kl-journal/';
const AX_SESSION_DAYS = 60;
const AX_PROPS = PropertiesService.getScriptProperties();

// Run once after pasting (pick "setupAxis" and click Run). Safe to run again.
function setupAxis() {
  if (!AX_PROPS.getProperty('SESSION_SECRET')) AX_PROPS.setProperty('SESSION_SECRET', Utilities.getUuid() + Utilities.getUuid());
  if (!AX_PROPS.getProperty('OWNER_EMAIL')) AX_PROPS.setProperty('OWNER_EMAIL', String(Session.getEffectiveUser().getEmail()).toLowerCase());
  if (KEY && AX_PROPS.getProperty('LEGACY_KEY') === null && AX_PROPS.getProperty('LEGACY_OFF') !== 'true') AX_PROPS.setProperty('LEGACY_KEY', KEY);
  axStore_(); axFolder_();
  if (String(axModPow_(BigInt(4), BigInt(13), BigInt(497))) !== '445') throw new Error('Sign-in check math failed in this Apps Script runtime. Make sure the project uses the V8 runtime (Project Settings).');
  Logger.log('AXIS accounts ready. Owner: ' + AX_PROPS.getProperty('OWNER_EMAIL') +
    (axClientId_() ? '\nGoogle client ID: ' + axClientId_() : (/GOCSPX/i.test(AX_PROPS.getProperty('GOOGLE_CLIENT_ID') || '') ? '\nGOOGLE_CLIENT_ID holds the client SECRET (GOCSPX-…). Replace it with the client ID, which ends in .apps.googleusercontent.com.' : AX_PROPS.getProperty('GOOGLE_CLIENT_ID') ? '\nGOOGLE_CLIENT_ID doesn’t contain a client ID (it should end in .apps.googleusercontent.com).' : '\nNext: add the GOOGLE_CLIENT_ID script property (see SETUP).')));
}

// ---------- storage: one private spreadsheet + one private Drive folder (never shared) ----------
const AX_TABS = { members: ['sub', 'email', 'name', 'color', 'role', 'admin', 'minor', 'status', 'joined'],
  invites: ['email', 'role', 'admin', 'invited_by', 'created', 'expires', 'accepted_by', 'accepted_at'],
  sessions: ['sid', 'sub', 'created', 'last', 'label', 'revoked'],
  keys: ['sub', 'bundle', 'updated', 'previous'],
  settings: ['key', 'value'],
  fam_events: ['id', 'owner', 'updated', 'deleted', 'data'],
  fam_items: ['id', 'type', 'owner', 'updated', 'deleted', 'data'],
  notifs: ['id', 'to', 'cat', 'type', 'ref', 'title', 'body', 'by', 'created', 'read', 'dismissed', 'key', 'push', 'snooze'],
  nprefs: ['sub', 'data', 'updated'],
  pdevices: ['id', 'sub', 'sid', 'ep', 'name', 'data', 'updated'],
  pp_widget: ['sub', 'id', 'hash', 'snapshot', 'inbox', 'updated'] };
function axStore_() {
  let id = AX_PROPS.getProperty('AXIS_STORE_ID'), ss = null;
  if (id) try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; }
  if (!ss) { ss = SpreadsheetApp.create('AXIS Store (private — do not share)'); AX_PROPS.setProperty('AXIS_STORE_ID', ss.getId()); }
  Object.keys(AX_TABS).forEach(function (t) { if (!ss.getSheetByName(t)) { const sh = ss.insertSheet(t); sh.appendRow(AX_TABS[t]); } });
  return ss;
}
function axFolder_() {
  let id = AX_PROPS.getProperty('AXIS_FOLDER_ID'), f = null;
  if (id) try { f = DriveApp.getFolderById(id); } catch (e) { f = null; }
  if (!f) { f = DriveApp.createFolder('AXIS Data (private — do not share)'); AX_PROPS.setProperty('AXIS_FOLDER_ID', f.getId()); }
  return f;
}
function axSheet_(name, header) {
  const ss = axStore_();
  let sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.appendRow(header || AX_TABS[name]); }
  return sh;
}
function axRows_(name) {   // [{row, obj}]
  const sh = axSheet_(name), v = sh.getDataRange().getValues(), h = v[0], out = [];
  for (let i = 1; i < v.length; i++) { const o = {}; h.forEach(function (k, j) { o[k] = v[i][j]; }); out.push({ row: i + 1, o: o }); }
  return out;
}
function axSet_(name, row, obj) {
  const sh = axSheet_(name), h = AX_TABS[name] || sh.getDataRange().getValues()[0];
  sh.getRange(row, 1, 1, h.length).setValues([h.map(function (k) { return obj[k] === undefined ? '' : obj[k]; })]);
}
function axAdd_(name, obj) { const h = AX_TABS[name] || axSheet_(name).getDataRange().getValues()[0]; axSheet_(name).appendRow(h.map(function (k) { return obj[k] === undefined ? '' : obj[k]; })); }
function axLocked_(fn) { const l = LockService.getScriptLock(); l.waitLock(25000); try { return fn(); } finally { l.releaseLock(); } }
const axB = function (v) { return v === true || v === 'TRUE' || v === 'true'; };

// ---------- base64url / bytes ----------
function axB64u_(bytes) { return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, ''); }
function axFromB64u_(s) { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Utilities.base64Decode(s); }
function axStr_(bytes) { return Utilities.newBlob(bytes).getDataAsString(); }
function axEq_(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }

// ---------- Google ID token verification (RS256) ----------
function axGoogleKeys_(force) {
  const c = CacheService.getScriptCache(), hit = !force && c.get('ax_gkeys');
  if (hit) return JSON.parse(hit);
  const res = UrlFetchApp.fetch('https://www.googleapis.com/oauth2/v3/certs', { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('google_keys_unavailable');
  const keys = JSON.parse(res.getContentText()).keys || [];
  c.put('ax_gkeys', JSON.stringify(keys), 21600);
  return keys;
}
function axBig_(bytes) { let h = ''; for (let i = 0; i < bytes.length; i++) h += ('0' + (bytes[i] & 255).toString(16)).slice(-2); return BigInt('0x' + (h || '0')); }
// BigInt() calls instead of 1n-style literals: the Apps Script editor's checker rejects those literals.
const AX_B0 = BigInt(0), AX_B1 = BigInt(1);
function axModPow_(b, e, m) { let r = AX_B1; b %= m; while (e > AX_B0) { if ((e & AX_B1) === AX_B1) r = r * b % m; b = b * b % m; e >>= AX_B1; } return r; }
function axRsaVerify_(signingInput, sigBytes, jwk) {
  const n = axBig_(axFromB64u_(jwk.n)), e = axBig_(axFromB64u_(jwk.e)), k = axFromB64u_(jwk.n).length;
  const m = axModPow_(axBig_(sigBytes), e, n);
  let em = m.toString(16); while (em.length < k * 2) em = '0' + em;
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, signingInput);
  let dh = ''; for (let i = 0; i < digest.length; i++) dh += ('0' + (digest[i] & 255).toString(16)).slice(-2);
  const T = '3031300d060960864801650304020105000420' + dh;               // DigestInfo(SHA-256) || hash
  let ps = ''; for (let i = 0; i < k * 2 - 6 - T.length; i += 2) ps += 'ff';
  return em === '0001' + ps + '00' + T;
}
// Accepts the client ID however it was pasted (spaces, quotes, a whole line from Cloud Console).
function axClientId_() { const m = String(AX_PROPS.getProperty('GOOGLE_CLIENT_ID') || '').match(/[\w-]+\.apps\.googleusercontent\.com/); return m ? m[0] : ''; }
function axVerifyGoogle_(jwt) {
  const clientId = axClientId_();
  if (!clientId) throw new Error('not_configured');
  const p = String(jwt || '').split('.');
  if (p.length !== 3) throw new Error('bad_token');
  let head, body;
  try { head = JSON.parse(axStr_(axFromB64u_(p[0]))); body = JSON.parse(axStr_(axFromB64u_(p[1]))); } catch (e) { throw new Error('bad_token'); }
  if (head.alg !== 'RS256') throw new Error('bad_token');
  let key = axGoogleKeys_(false).filter(function (k) { return k.kid === head.kid; })[0];
  if (!key) key = axGoogleKeys_(true).filter(function (k) { return k.kid === head.kid; })[0];
  if (!key || !axRsaVerify_(p[0] + '.' + p[1], axFromB64u_(p[2]), key)) throw new Error('bad_signature');
  const now = Math.floor(Date.now() / 1000);
  if (body.iss !== 'accounts.google.com' && body.iss !== 'https://accounts.google.com') throw new Error('bad_issuer');
  if (body.aud !== clientId) throw new Error('bad_audience');
  if (!(Number(body.exp) > now - 30)) throw new Error('token_expired');
  if (Number(body.iat) > now + 300) throw new Error('bad_token');
  if (!(body.email_verified === true || body.email_verified === 'true')) throw new Error('email_not_verified');
  return { sub: String(body.sub), email: String(body.email).toLowerCase(), name: String(body.given_name || body.name || '').slice(0, 60), nonce: body.nonce ? String(body.nonce) : '' };
}

// ---------- members ----------
// Google account ids are 21-digit numbers. Google Sheets stores them as rounded numbers, so every comparison
// and every per-person tab/folder name uses the same rounded form (axK_), whichever form a value arrives in.
function axK_(sub) { const t = String(sub == null ? '' : sub); return /^\d{16,}$/.test(t) ? String(Number(t)) : (typeof sub === 'number' ? String(sub) : t); }
function axSubEq_(a, b) { return a !== '' && a != null && b != null && axK_(a) === axK_(b); }
function axMember_(sub, email) {
  const rows = axRows_('members');
  return rows.filter(function (r) { return axSubEq_(r.o.sub, sub) && r.o.status !== 'removed'; })[0] ||
         (email ? rows.filter(function (r) { return !r.o.sub && String(r.o.email).toLowerCase() === email && r.o.status === 'invited'; })[0] : null) || null;
}
function axOwnerEmail_() { return String(AX_PROPS.getProperty('OWNER_EMAIL') || '').toLowerCase(); }
// Admit a verified Google identity: the owner, an existing member, or someone with a pending invite.
function axAdmit_(id) {
  return axLocked_(function () {
    let m = axMember_(id.sub, id.email);
    if (m && m.o.sub) { if (String(m.o.email).toLowerCase() !== id.email) { m.o.email = id.email; axSet_('members', m.row, m.o); } return m.o; }
    const inv = axRows_('invites').filter(function (r) { return String(r.o.email).toLowerCase() === id.email && !r.o.accepted_by && Number(r.o.expires) > Date.now(); })[0];
    const isOwner = id.email === axOwnerEmail_();
    if (!isOwner && !inv) throw new Error('not_invited');
    const o = { sub: id.sub, email: id.email, name: id.name, color: '#bda16b', role: isOwner ? 'adult' : inv.o.role, admin: isOwner ? true : (axB(inv.o.admin) && inv.o.role === 'adult'),
      minor: !isOwner && inv.o.role !== 'adult', status: 'active', joined: Date.now() };
    if (m) axSet_('members', m.row, o); else axAdd_('members', o);
    if (inv) { inv.o.accepted_by = id.sub; inv.o.accepted_at = Date.now(); axSet_('invites', inv.row, inv.o); }
    return o;
  });
}

// ---------- sessions ----------
function axSign_(payload) {
  const body = axB64u_(Utilities.newBlob(JSON.stringify(payload)).getBytes());
  const mac = axB64u_(Utilities.computeHmacSha256Signature(body, AX_PROPS.getProperty('SESSION_SECRET')));
  return body + '.' + mac;
}
function axNewSession_(sub, label) {
  sub = axK_(sub);
  const sid = Utilities.getUuid(), exp = Date.now() + AX_SESSION_DAYS * 864e5;
  axLocked_(function () { axAdd_('sessions', { sid: sid, sub: sub, created: Date.now(), last: Date.now(), label: String(label || 'Device').slice(0, 60), revoked: false }); });
  return axSign_({ sid: sid, sub: sub, exp: exp });
}
function axCheckSession_(tok) {
  const p = String(tok || '').split('.');
  if (p.length !== 2) throw new Error('signed_out');
  const mac = axB64u_(Utilities.computeHmacSha256Signature(p[0], AX_PROPS.getProperty('SESSION_SECRET')));
  if (!axEq_(mac, p[1])) throw new Error('signed_out');
  let s; try { s = JSON.parse(axStr_(axFromB64u_(p[0]))); } catch (e) { throw new Error('signed_out'); }
  if (!(s.exp > Date.now()) || s.kind === 'display' || s.sub === AX_DISPLAY_SUB) throw new Error('signed_out');
  const c = CacheService.getScriptCache(), ck = 'ax_s_' + s.sid;
  let ok = c.get(ck);
  if (!ok) {
    const r = axRows_('sessions').filter(function (x) { return String(x.o.sid) === s.sid; })[0];
    if (!r || axB(r.o.revoked) || !axSubEq_(r.o.sub, s.sub)) throw new Error('signed_out');
    const m = axRows_('members').filter(function (x) { return axSubEq_(x.o.sub, s.sub) && x.o.status === 'active'; })[0];
    if (!m) throw new Error('signed_out');
    ok = JSON.stringify(m.o); c.put(ck, ok, 300);
    if (Date.now() - Number(r.o.last) > 6 * 3600e3) { r.o.last = Date.now(); axSet_('sessions', r.row, r.o); }
  }
  const me = JSON.parse(ok); me.sub = axK_(me.sub); me.sid = s.sid; me.exp = s.exp;
  me.owner = String(me.email).toLowerCase() === axOwnerEmail_();
  return me;
}
function axForget_(sid) { CacheService.getScriptCache().remove('ax_s_' + sid); }
function axRevoke_(filter) {
  axLocked_(function () { axRows_('sessions').forEach(function (r) { if (!axB(r.o.revoked) && filter(r.o)) { r.o.revoked = true; axSet_('sessions', r.row, r.o); axForget_(String(r.o.sid)); } }); });
}

// ---------- sign-in endpoints (no session yet) ----------
function axAuthGoogle_(req) {
  const id = axVerifyGoogle_(req.credential);
  if (req.nonce && id.nonce !== String(req.nonce)) throw new Error('bad_nonce');
  const m = axAdmit_(id);
  return { s: axNewSession_(m.sub, req.label), me: axPublicMe_(m) };
}
// Redirect sign-in (iPhone/iPad): Google posts the ID token here; we hand back a one-time code.
function axLoginForm_(e) {
  let html;
  try {
    const id = axVerifyGoogle_(e.parameter.credential);
    axAdmit_(id);
    const code = Utilities.getUuid().replace(/-/g, '');
    CacheService.getScriptCache().put('ax_code_' + code, JSON.stringify({ sub: id.sub, nonce: id.nonce }), 180);
    const to = AXIS_APP_URL + '#axcode=' + code;
    html = '<p style="font:16px -apple-system,sans-serif;text-align:center;margin-top:30vh">Signed in. <a target="_top" href="' + to + '">Return to AXIS</a></p><script>try{window.top.location.href=' + JSON.stringify(to) + '}catch(e){}</script>';
  } catch (err) {
    const why = String(err && err.message || err);
    html = '<p style="font:16px -apple-system,sans-serif;text-align:center;margin-top:30vh">' + (why === 'not_invited' ? 'This Google account isn’t part of the family yet. Ask a family administrator to add it.' : 'Sign-in didn’t work (' + why.replace(/[<>&]/g, '') + ').') + ' <a target="_top" href="' + AXIS_APP_URL + '">Back to AXIS</a></p>';
  }
  return HtmlService.createHtmlOutput(html).setTitle('AXIS');
}
function axAuthCode_(req) {
  const c = CacheService.getScriptCache(), k = 'ax_code_' + String(req.code || '').replace(/[^a-f0-9]/g, '');
  const v = c.get(k); c.remove(k);
  if (!v) throw new Error('code_expired');
  const d = JSON.parse(v);
  if (!d.nonce || d.nonce !== String(req.nonce || '')) throw new Error('bad_nonce');
  const m = axRows_('members').filter(function (x) { return axSubEq_(x.o.sub, d.sub) && x.o.status === 'active'; })[0];
  if (!m) throw new Error('not_invited');
  return { s: axNewSession_(d.sub, req.label), me: axPublicMe_(m.o) };
}
// Pairing: a signed-in device shows a 6-digit code; another device (e.g. the Home Screen app) types it.
function axPairCreate_(me) {
  const code = String(100000 + Math.floor(Math.random() * 900000));
  CacheService.getScriptCache().put('ax_pair_' + code, me.sub, 300);
  return { code: code, seconds: 300 };
}
function axPairClaim_(req) {
  const c = CacheService.getScriptCache(), fails = Number(c.get('ax_pair_fails') || 0);
  if (fails >= 10) throw new Error('too_many_tries');
  const code = String(req.code || '').replace(/\D/g, ''), k = 'ax_pair_' + code, sub = code.length === 6 ? c.get(k) : null;
  if (!sub) { c.put('ax_pair_fails', String(fails + 1), 600); throw new Error('code_expired'); }
  c.remove(k);
  const m = axRows_('members').filter(function (x) { return axSubEq_(x.o.sub, sub) && x.o.status === 'active'; })[0];
  if (!m) throw new Error('not_invited');
  return { s: axNewSession_(sub, req.label || 'Paired device'), me: axPublicMe_(m.o) };
}
function axPublicMe_(m) {
  const k = axRows_('keys').filter(function (r) { return axSubEq_(r.o.sub, m.sub); })[0];
  return { sub: axK_(m.sub), email: m.email, name: m.name, color: m.color, role: m.role, admin: axB(m.admin), minor: axB(m.minor),
    owner: String(m.email).toLowerCase() === axOwnerEmail_(), keys: k ? String(k.o.bundle) : null };
}

// ---------- private encrypted documents ----------
// Rows: id (keyed hash chosen by the device), updated (server ms), deleted, data (ciphertext) or file:<driveId> when large.
const AX_DOC_HEAD = ['id', 'updated', 'deleted', 'data'];
const AX_CELL_MAX = 45000;
function axDocTab_(me) { return 'u_' + axK_(me.sub).replace(/[^\w]/g, '').slice(0, 60); }
function axUserFolder_(me) {
  const root = axFolder_(), name = axDocTab_(me), it = root.getFoldersByName(name);
  return it.hasNext() ? it.next() : root.createFolder(name);
}
const axId_ = function (s) { s = String(s || ''); if (!/^[A-Za-z0-9_-]{8,64}$/.test(s)) throw new Error('bad_id'); return s; };
function axDocsPut_(me, req) {
  const items = Array.isArray(req.items) ? req.items.slice(0, 60) : [];
  return axLocked_(function () {
    const tab = axDocTab_(me), sh = axSheet_(tab, AX_DOC_HEAD), v = sh.getDataRange().getValues(), at = {};
    for (let i = 1; i < v.length; i++) at[String(v[i][0])] = i + 1;
    let now = Date.now(); const out = [];
    items.forEach(function (it) {
      const id = axId_(it.id), del = !!it.deleted, data = del ? '' : String(it.data || '');
      if (!del && !/^v1\.[A-Za-z0-9_-]+$/.test(data)) throw new Error('not_encrypted');     // only ciphertext is accepted
      if (data.length > 30e6) throw new Error('too_big');
      let cell = data;
      const row = at[id];
      const prev = row ? String(v[row - 1][3]) : '';
      if (prev.indexOf('file:') === 0) try { DriveApp.getFileById(prev.slice(5)).setTrashed(true); } catch (e) {}
      if (cell.length > AX_CELL_MAX) cell = 'file:' + axUserFolder_(me).createFile(Utilities.newBlob(cell, 'text/plain', id + '.axis')).getId();
      now++;
      const rowVals = [[id, now, del, cell]];
      if (row) sh.getRange(row, 1, 1, 4).setValues(rowVals); else { sh.appendRow(rowVals[0]); at[id] = sh.getLastRow(); }
      out.push({ id: id, updated: now });
    });
    return { ok: true, saved: out, at: now };
  });
}
function axDocsSince_(me, req) {
  const since = Number(req.since) || 0, lim = Math.min(Number(req.limit) || 200, 400);
  const sh = axSheet_(axDocTab_(me), AX_DOC_HEAD), v = sh.getDataRange().getValues();
  const rows = [];
  for (let i = 1; i < v.length; i++) if (Number(v[i][1]) > since) rows.push(v[i]);
  rows.sort(function (a, b) { return Number(a[1]) - Number(b[1]); });
  const page = rows.slice(0, lim).map(function (r) {
    let d = String(r[3]);
    if (d.indexOf('file:') === 0) try { d = DriveApp.getFileById(d.slice(5)).getBlob().getDataAsString(); } catch (e) { d = ''; }
    return { id: String(r[0]), updated: Number(r[1]), deleted: axB(r[2]), data: d };
  });
  return { items: page, more: rows.length > lim };
}
// encrypted files (recordings, photos): stored as Drive files inside the person's own subfolder
function axBlobFile_(me, id) { const it = axUserFolder_(me).getFilesByName('b_' + id); return it.hasNext() ? it.next() : null; }
function axBlobPut_(me, req) {
  const id = axId_(req.id), data = String(req.data || '');
  if (!/^v1\.[A-Za-z0-9_-]+$/.test(data)) throw new Error('not_encrypted');
  if (data.length > 45e6) throw new Error('too_big');
  return axLocked_(function () { const old = axBlobFile_(me, id); if (old) old.setTrashed(true); axUserFolder_(me).createFile(Utilities.newBlob(data, 'text/plain', 'b_' + id)); return { ok: true }; });
}
function axBlobGet_(me, req) { const f = axBlobFile_(me, axId_(req.id)); return f ? { data: f.getBlob().getDataAsString() } : { error: 'not_found' }; }
function axBlobDel_(me, req) { const f = axBlobFile_(me, axId_(req.id)); if (f) f.setTrashed(true); return { ok: true }; }

// ---------- the person's encrypted key bundle (wrapped with their passcode and recovery code) ----------
function axKeysPut_(me, req) {
  const b = String(req.bundle || '');
  let o; try { o = JSON.parse(b); } catch (e) { throw new Error('bad_bundle'); }
  // a recovery code is required, plus a passcode and/or at least one Face ID passkey
  const hasPk = Array.isArray(o && o.pk) && o.pk.length > 0 && !!o.pksalt;
  if (!o || o.v !== 1 || !o.rec || !(o.pass || hasPk) || b.length > 20000) throw new Error('bad_bundle');
  return axLocked_(function () {
    const r = axRows_('keys').filter(function (x) { return axSubEq_(x.o.sub, me.sub); })[0];
    if (r) { r.o.previous = r.o.bundle; r.o.bundle = b; r.o.updated = Date.now(); axSet_('keys', r.row, r.o); }
    else axAdd_('keys', { sub: me.sub, bundle: b, updated: Date.now(), previous: '' });
    return { ok: true };
  });
}

// ---------- family administration ----------
function axFamily_(me) {
  const members = axRows_('members').filter(function (r) { return r.o.status !== 'removed'; }).map(function (r) {
    const o = { sub: r.o.sub === '' || r.o.sub == null ? '' : axK_(r.o.sub), name: r.o.name || '', color: r.o.color || '#bda16b', role: r.o.role, admin: axB(r.o.admin), minor: axB(r.o.minor), status: r.o.status };
    if (me.admin || axSubEq_(r.o.sub, me.sub)) o.email = r.o.email;
    return o;
  });
  const invites = me.admin ? axRows_('invites').filter(function (r) { return !r.o.accepted_by && Number(r.o.expires) > Date.now(); })
    .map(function (r) { return { email: r.o.email, role: r.o.role, admin: axB(r.o.admin), expires: Number(r.o.expires) }; }) : [];
  return { members: members, invites: invites, settings: axSettings_(), me: axPublicMe_(me) };
}
function axSettings_() { const s = {}; axRows_('settings').forEach(function (r) { try { s[r.o.key] = JSON.parse(r.o.value); } catch (e) {} }); if (s.allow_minor_ai === undefined) s.allow_minor_ai = false; return s; }
function axNeedAdmin_(me) { if (!me.admin) throw new Error('not_admin'); }
function axInvite_(me, req) {
  axNeedAdmin_(me);
  const email = String(req.email || '').trim().toLowerCase(), role = String(req.role || 'adult');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('bad_email');
  if (['adult', 'teen', 'child'].indexOf(role) < 0) throw new Error('bad_role');
  if (req.admin && role !== 'adult') throw new Error('minor_cannot_be_admin');
  return axLocked_(function () {
    if (axRows_('members').some(function (r) { return String(r.o.email).toLowerCase() === email && r.o.status === 'active'; })) throw new Error('already_member');
    axRows_('invites').forEach(function (r) { if (String(r.o.email).toLowerCase() === email && !r.o.accepted_by) { r.o.expires = 0; axSet_('invites', r.row, r.o); } });
    axAdd_('invites', { email: email, role: role, admin: !!req.admin && role === 'adult', invited_by: me.sub, created: Date.now(), expires: Date.now() + 30 * 864e5, accepted_by: '', accepted_at: '' });
    return { ok: true };
  });
}
function axCancelInvite_(me, req) {
  axNeedAdmin_(me); const email = String(req.email || '').toLowerCase();
  return axLocked_(function () { axRows_('invites').forEach(function (r) { if (String(r.o.email).toLowerCase() === email && !r.o.accepted_by) { r.o.expires = 0; axSet_('invites', r.row, r.o); } }); return { ok: true }; });
}
function axSetMember_(me, req) {
  axNeedAdmin_(me);
  return axLocked_(function () {
    const rows = axRows_('members'), t = rows.filter(function (r) { return axSubEq_(r.o.sub, req.sub) && r.o.status === 'active'; })[0];
    if (!t) throw new Error('not_found');
    const role = req.role ? String(req.role) : t.o.role, admin = req.admin === undefined ? axB(t.o.admin) : !!req.admin;
    if (['adult', 'teen', 'child'].indexOf(role) < 0) throw new Error('bad_role');
    if (admin && (role !== 'adult' || (axB(t.o.minor) && req.minor !== false))) throw new Error('minor_cannot_be_admin');
    const admins = rows.filter(function (r) { return r.o.status === 'active' && axB(r.o.admin) && !axSubEq_(r.o.sub, req.sub); }).length;
    if (!admin && admins === 0) throw new Error('last_admin');
    t.o.role = role; t.o.admin = admin; if (req.minor !== undefined) t.o.minor = !!req.minor || role !== 'adult'; else t.o.minor = axB(t.o.minor) || role !== 'adult';
    if (t.o.minor) t.o.admin = false;
    axSet_('members', t.row, t.o);
    axForgetMember_(String(req.sub));
    return { ok: true };
  });
}
function axForgetMember_(sub) { axRows_('sessions').forEach(function (r) { if (axSubEq_(r.o.sub, sub)) axForget_(String(r.o.sid)); }); }
function axRemoveMember_(me, req) {
  const sub = String(req.sub || '');
  if (!(me.admin || axSubEq_(sub, me.sub))) throw new Error('not_admin');
  const t = axLocked_(function () {
    const rows = axRows_('members'), t = rows.filter(function (r) { return axSubEq_(r.o.sub, sub) && r.o.status === 'active'; })[0];
    if (!t) throw new Error('not_found');
    if (axB(t.o.admin) && rows.filter(function (r) { return r.o.status === 'active' && axB(r.o.admin); }).length === 1) throw new Error('last_admin');
    if (String(t.o.email).toLowerCase() === axOwnerEmail_()) throw new Error('owner_cannot_leave');
    t.o.status = 'removed'; t.o.admin = false; axSet_('members', t.row, t.o); return t;
  });
  axRevoke_(function (s) { return axSubEq_(s.sub, sub); });       // signed out everywhere; their encrypted data stays until deleted
  ntDropDevices_(function (v) { return v.sub && axSubEq_(v.sub, sub); });   // and no more notifications to their devices
  return { ok: true };
}
function axProfile_(me, req) {
  return axLocked_(function () {
    const t = axRows_('members').filter(function (r) { return axSubEq_(r.o.sub, me.sub) && r.o.status === 'active'; })[0];
    if (req.name !== undefined) t.o.name = String(req.name).trim().slice(0, 60);
    if (req.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(req.color))) t.o.color = String(req.color);
    axSet_('members', t.row, t.o); axForgetMember_(me.sub); return { ok: true };
  });
}
function axSettingsPut_(me, req) {
  axNeedAdmin_(me);
  return axLocked_(function () {
    const rows = axRows_('settings'), set = function (k, v) { const r = rows.filter(function (x) { return x.o.key === k; })[0]; if (r) axSet_('settings', r.row, { key: k, value: JSON.stringify(v) }); else axAdd_('settings', { key: k, value: JSON.stringify(v) }); };
    if (req.allow_minor_ai !== undefined) set('allow_minor_ai', !!req.allow_minor_ai);
    return { ok: true, settings: axSettings_() };
  });
}
function axSessions_(me) {
  return { sessions: axRows_('sessions').filter(function (r) { return axSubEq_(r.o.sub, me.sub) && !axB(r.o.revoked); })
    .map(function (r) { return { sid: String(r.o.sid), label: r.o.label, created: Number(r.o.created), last: Number(r.o.last), current: String(r.o.sid) === me.sid }; }) };
}
function axRevokeOne_(me, req) { const sid = String(req.sid || ''); axRevoke_(function (s) { return String(s.sid) === sid && axSubEq_(s.sub, me.sub); }); if (sid) ntDropDevices_(function (v) { return v.sid === sid && axSubEq_(v.sub, me.sub); }); return { ok: true }; }


// ---------- household displays (API 6) ----------
// A shared screen (e.g. the AXIS Home iPad on the kitchen wall) gets its own kind of session. It is not a member:
// it can call only the display operations below, every member operation refuses it, and what it receives is filtered
// here on the server: first names and colours, shared events (Busy events stay Busy), today's chores without
// allowance amounts, shopping lists and general announcements. No emails, pay, goals, assignments or private data.
// An administrator pairs it with a 6-digit code and can revoke it at any time from AXIS.
const AX_DISPLAY_SUB = 'display';
const AX_DISPLAY_DAYS = 365;
const AX_DISPLAY_OPS = { display_feed: 1 };
function axDisplayPairCreate_(me, req) {
  axNeedAdmin_(me);
  const code = String(100000 + Math.floor(Math.random() * 900000));
  const name = axStr2_(req.name, 40) || 'Household display';
  CacheService.getScriptCache().put('ax_dpair_' + code, JSON.stringify({ by: axK_(me.sub), name: name }), 300);
  return { code: code, seconds: 300, name: name };
}
function axDisplayClaim_(req) {
  const c = CacheService.getScriptCache(), fails = Number(c.get('ax_dpair_fails') || 0);
  if (fails >= 10) throw new Error('too_many_tries');
  const code = String(req.code || '').replace(/\D/g, ''), k = 'ax_dpair_' + code, v = code.length === 6 ? c.get(k) : null;
  if (!v) { c.put('ax_dpair_fails', String(fails + 1), 600); throw new Error('code_expired'); }
  c.remove(k);
  const p = JSON.parse(v);
  const creator = axRows_('members').filter(function (x) { return axSubEq_(x.o.sub, p.by) && x.o.status === 'active' && axB(x.o.admin); })[0];
  if (!creator) throw new Error('not_admin');
  const sid = Utilities.getUuid(), exp = Date.now() + AX_DISPLAY_DAYS * 864e5;
  axLocked_(function () { axAdd_('sessions', { sid: sid, sub: AX_DISPLAY_SUB, created: Date.now(), last: Date.now(), label: p.name, revoked: false }); });
  return { d: axSign_({ sid: sid, sub: AX_DISPLAY_SUB, kind: 'display', exp: exp }), name: p.name, api: AX_BUILD.api };
}
function axCheckDisplay_(tok) {
  const p = String(tok || '').split('.');
  if (p.length !== 2) throw new Error('display_signed_out');
  const mac = axB64u_(Utilities.computeHmacSha256Signature(p[0], AX_PROPS.getProperty('SESSION_SECRET')));
  if (!axEq_(mac, p[1])) throw new Error('display_signed_out');
  let s; try { s = JSON.parse(axStr_(axFromB64u_(p[0]))); } catch (e) { throw new Error('display_signed_out'); }
  if (s.kind !== 'display' || s.sub !== AX_DISPLAY_SUB || !(s.exp > Date.now())) throw new Error('display_signed_out');
  const c = CacheService.getScriptCache(), ck = 'ax_d_' + s.sid;
  let label = c.get(ck);
  if (!label) {
    const r = axRows_('sessions').filter(function (x) { return String(x.o.sid) === s.sid; })[0];
    if (!r || axB(r.o.revoked) || String(r.o.sub) !== AX_DISPLAY_SUB) throw new Error('display_signed_out');
    label = String(r.o.label || 'Household display'); c.put(ck, label, 300);
    if (Date.now() - Number(r.o.last) > 6 * 3600e3) { r.o.last = Date.now(); axSet_('sessions', r.row, r.o); }
  }
  return { sid: s.sid, label: label, display: true };
}
function axDisplayRows_() { return axRows_('sessions').filter(function (r) { return String(r.o.sub) === AX_DISPLAY_SUB && !axB(r.o.revoked); }); }
function axDisplayList_(me) {
  axNeedAdmin_(me);
  return { displays: axDisplayRows_().map(function (r) { return { sid: String(r.o.sid), name: String(r.o.label), created: Number(r.o.created), last: Number(r.o.last) }; }) };
}
function axDisplayRevoke_(me, req) {
  axNeedAdmin_(me);
  const sid = String(req.sid || '');
  axRevoke_(function (s) { return String(s.sid) === sid && String(s.sub) === AX_DISPLAY_SUB; });
  CacheService.getScriptCache().remove('ax_d_' + sid);
  return { ok: true };
}
// Days on which an event (or its repeats) covers a day in [from, to].
function axDisplayDays_(ev, from, to) {
  const s0 = String(ev.start).slice(0, 10), e0 = String(ev.end || ev.start).slice(0, 10);
  const span = Math.max(0, Math.min(13, ntDiff_(s0, e0))), out = [];
  for (let day = ntDayAdd_(from, -span); day <= to; day = ntDayAdd_(day, 1)) {
    if (!ntRepeatsOn_(s0, ev.recur, day)) continue;
    for (let i = 0; i <= span; i++) { const d = ntDayAdd_(day, i); if (d >= from && d <= to) out.push({ day: d, first: i === 0, last: i === span }); }
  }
  return out;
}
function axDisplayFeed_(dev, req) {
  const today = ntNowParts_(Date.now()).day;
  const back = Math.max(0, Math.min(7, Number(req.back) || 1)), ahead = Math.max(1, Math.min(62, Number(req.days) || 42));
  const from = ntDayAdd_(today, -back), to = ntDayAdd_(today, ahead);
  const people = axRows_('members').filter(function (r) { return r.o.status === 'active' && r.o.sub !== ''; }).map(function (r) {
    return { id: axK_(r.o.sub), name: String(r.o.name || 'Someone').split(/\s+/)[0], color: String(r.o.color || '#bda16b'), role: ({ adult: 1, teen: 1, child: 1 })[r.o.role] ? String(r.o.role) : 'adult' };
  });
  const ids = {}; people.forEach(function (p) { ids[p.id] = 1; });
  const fam = function (a) { return (Array.isArray(a) ? a : []).map(axK_).filter(function (x) { return ids[x]; }); };

  const events = [];
  axEvRows_().forEach(function (r) {
    const ev = axEvParse_(r); if (!ev || !AX_EV_DT.test(String(ev.start || ''))) return;
    const busy = ev.vis === 'busy', shift = ev.auto === 'shift';
    const t0 = String(ev.start).slice(11, 16), t1 = String(ev.end || '').slice(11, 16);
    axDisplayDays_(ev, from, to).forEach(function (x) {
      const o = { id: ev.id + '@' + x.day, date: x.day, allday: !!ev.allday || !t0 || !x.first, who: busy ? fam([ev.owner]) : fam(ev.who), busy: busy };
      if (!o.allday) { o.time = t0; if (t1 && x.last) o.end = t1; }
      if (shift) o.shift = true;
      if (!busy) { o.title = String(ev.title || 'Untitled'); o.kind = String(ev.kind || 'family'); if (ev.location) o.where = String(ev.location); if (ev.driver && ids[axK_(ev.driver)]) o.driver = axK_(ev.driver); }
      events.push(o);
    });
  });
  events.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.allday === b.allday ? String(a.time || '').localeCompare(String(b.time || '')) : a.allday ? -1 : 1); });

  const items = []; axItRows_().forEach(function (r) { const d = axItParse_(r); if (d) items.push(d); });
  const doneToday = {}; items.forEach(function (d) { if (d.type === 'done' && d.day === today) doneToday[d.chore] = { by: axK_(d.by), ok: !!d.ok }; });
  const chores = items.filter(function (c) { return c.type === 'chore' && !c.paused && ntRepeatsOn_(c.start, c.recur, today); }).map(function (c) {
    let who = fam(c.who);
    if (c.mode === 'rotate' && who.length) { let k = 0; for (let d = c.start; d < today && k < 2000; d = ntDayAdd_(d, 1)) if (ntRepeatsOn_(c.start, c.recur, d)) k++; who = [axK_(c.who[k % c.who.length])].filter(function (x) { return ids[x]; }); }
    const o = { id: c.id, title: String(c.title || 'Chore'), mode: String(c.mode || 'fixed'), who: c.mode === 'anyone' ? [] : who, win: String(c.win || 'any'), check: !!c.check };
    if (doneToday[c.id]) o.done = doneToday[c.id];
    return o;
  });
  const lists = items.filter(function (d) { return d.type === 'shoplist'; }).map(function (l) {
    return { id: l.id, name: String(l.name || 'Shopping'), items: items.filter(function (x) { return x.type === 'shop' && x.list === l.id; }).map(function (x) { const o = { id: x.id, text: String(x.text || ''), done: !!x.done }; if (x.qty) o.qty = String(x.qty); return o; }) };
  });
  const notes = items.filter(function (n) { return n.type === 'note' && n.text && !(n.to && n.to.length) && !(n.until && n.until < today); })
    .map(function (n) { return { id: n.id, text: String(n.text), pinned: !!n.pinned, by: ids[n.owner] ? n.owner : '', at: n.updated }; })
    .sort(function (a, b) { return (b.pinned - a.pinned) || (b.at - a.at); }).slice(0, 20);
  return { api: AX_BUILD.api, display: dev.label, tz: ntTz_(), today: today, from: from, to: to, at: Date.now(), people: people, events: events, chores: chores, lists: lists, notes: notes };
}

// ---------- Pioneer widget: encrypted, purpose-limited companion mailbox ----------
// Only the owner's signed-in AXIS app can publish a snapshot or acknowledge commands.
// A separate random capability permits precisely read/submit, not journal, family or calendar access.
// The AES-GCM key is shared locally by the owner, never sent to or stored by this server.
function ppwId_(id) {
  if (!/^w_[A-Za-z0-9_-]{22,43}$/.test(String(id || ''))) throw new Error('bad_widget_id');
  return String(id);
}
function ppwCipher_(value, max) {
  const s = String(value || '');
  if (s.length > max || !/^v1\.[A-Za-z0-9_-]{38,}$/.test(s)) throw new Error('not_encrypted');
  return s;
}
function ppwHash_(token) {
  if (!/^t_[A-Za-z0-9_-]{43}$/.test(String(token || ''))) throw new Error('widget_denied');
  return 'h_' + axB64u_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(token)));
}
function ppwOwner_(me) {
  if (!me.owner) throw new Error('owner_only');
  return axRows_('pp_widget').find(r => axSubEq_(r.o.sub, me.sub));
}
function ppwInbox_(o) { const a = JSON.parse(String(o.inbox || '[]')); if (!Array.isArray(a)) throw new Error('widget_inbox_invalid'); return a; }
function ppwSetup_(me, req) {
  const id = ppwId_(req.id), hash = String(req.hash || '');
  if (!/^h_[A-Za-z0-9_-]{43}$/.test(hash)) throw new Error('bad_widget_hash');
  return axLocked_(function () {
    const r = ppwOwner_(me);
    if (r && r.o.id && (r.o.id !== id || !axEq_(String(r.o.hash), hash))) throw new Error('widget_already_paired');
    if (!r || !r.o.id) {
      const o = { sub: me.sub, id, hash, snapshot: '', inbox: '[]', updated: Date.now() };
      if (r) axSet_('pp_widget', r.row, o); else axAdd_('pp_widget', o);
    }
    return { ok: true };
  });
}
function ppwExchange_(me, req) {
  return axLocked_(function () {
    const r = ppwOwner_(me);
    if (!r || !r.o.id || r.o.id !== ppwId_(req.id)) throw new Error('widget_not_paired');
    let inbox = ppwInbox_(r.o);
    if (req.snapshot !== undefined) {
      const snapshot = ppwCipher_(req.snapshot, 40000);
      const acks = Array.isArray(req.acks) ? req.acks.slice(0, 100).map(ppwId_) : [];
      const set = new Set(acks);
      inbox = inbox.filter(i => !set.has(i.id));
      r.o.snapshot = snapshot; r.o.inbox = JSON.stringify(inbox); r.o.updated = Date.now();
      axSet_('pp_widget', r.row, r.o);
    } else if (req.acks !== undefined) throw new Error('widget_snapshot_required');
    return { items: inbox, updated: Number(r.o.updated) };
  });
}
function ppwRevoke_(me) {
  return axLocked_(function () {
    const r = ppwOwner_(me);
    if (r) {
      if (ppwInbox_(r.o).length) throw new Error('widget_pending');
      axSet_('pp_widget', r.row, { sub: me.sub, updated: Date.now() });
    }
    return { ok: true };
  });
}
function ppwDevice_(req) {
  const hash = ppwHash_(req.token), id = ppwId_(req.id);
  return axLocked_(function () {
    const r = axRows_('pp_widget').find(x => x.o.id === id && axEq_(String(x.o.hash), hash));
    if (!r) throw new Error('widget_denied');
    const inbox = ppwInbox_(r.o);
    if (req.op === 'ppw_submit') {
      const cid = ppwId_(req.commandId), data = ppwCipher_(req.data, 2048);
      const prev = inbox.find(x => x.id === cid);
      if (prev && prev.data !== data) throw new Error('widget_id_conflict');
      if (!prev) {
        const next = inbox.concat({ id: cid, data });
        if (next.length > 100 || JSON.stringify(next).length > 40000) throw new Error('widget_inbox_full');
        r.o.inbox = JSON.stringify(next); axSet_('pp_widget', r.row, r.o);
      }
      return { ok: true };
    }
    return { snapshot: String(r.o.snapshot || ''), updated: Number(r.o.updated), pending: inbox.map(x => x.id) };
  });
}

// ---------- routing ----------
const AX_OPEN = { auth_google: 1, auth_code: 1, pair_claim: 1, hello: 1, display_claim: 1, display_feed: 1 };
const AX_OWNER_ONLY = { ping: 1, calendars: 1, events: 1, create: 1, cal_put: 1, cal_del: 1, load: 1, save: 1, legacy_off: 1, sys_status: 1 };
function axRoute_(req, e) {
  if (req.op === 'hello') return { ok: true, configured: !!axClientId_(), clientId: axClientId_(), legacy: axLegacyOpen_(), build: AX_BUILD, schema: axSchemaNow_(), schemaLatest: axSchemaLatest_(), migrationError: AX_PROPS.getProperty('MIGRATION_ERROR') ? true : false };   // the client ID is public by design
  if (req.op === 'auth_google') return axAuthGoogle_(req);
  if (req.op === 'auth_code') return axAuthCode_(req);
  if (req.op === 'pair_claim') return axPairClaim_(req);
  if (req.op === 'display_claim') return axDisplayClaim_(req);
  if (AX_DISPLAY_OPS[req.op]) { const dev = axCheckDisplay_(req.d); if (req.op === 'display_feed') return axDisplayFeed_(dev, req); }
  const me = axCheckSession_(req.s);
  if (AX_OWNER_ONLY[req.op] && !me.owner) throw new Error('owner_only');
  if ((req.op === 'transcribe' || req.op === 'summarize' || req.op === 'vision') && me.minor && !axSettings_().allow_minor_ai) throw new Error('minor_ai_off');
  switch (req.op) {
    case 'me': return { me: axPublicMe_(me) };
    case 'ppw_setup': return ppwSetup_(me, req);
    case 'ppw_exchange': return ppwExchange_(me, req);
    case 'ppw_revoke': return ppwRevoke_(me);
    case 'keys_put': return axKeysPut_(me, req);
    case 'docs_put': return axDocsPut_(me, req);
    case 'docs_since': return axDocsSince_(me, req);
    case 'blob_put': return axBlobPut_(me, req);
    case 'blob_get': return axBlobGet_(me, req);
    case 'blob_del': return axBlobDel_(me, req);
    case 'pair_create': return axPairCreate_(me);
    case 'sessions': return axSessions_(me);
    case 'display_pair': return axDisplayPairCreate_(me, req);
    case 'display_list': return axDisplayList_(me);
    case 'display_revoke': return axDisplayRevoke_(me, req);
    case 'session_revoke': return axRevokeOne_(me, req);
    case 'signout': {
      axRevoke_(function (s) { return String(s.sid) === me.sid; });
      const dev = String(req.device || '');
      ntDropDevices_(function (v, id) { return v.sid === me.sid || (dev && id === dev && axSubEq_(v.sub, me.sub)); });
      return { ok: true };
    }
    case 'family': return axFamily_(me);
    case 'invite': return axInvite_(me, req);
    case 'invite_cancel': return axCancelInvite_(me, req);
    case 'member_set': return axSetMember_(me, req);
    case 'member_remove': return axRemoveMember_(me, req);
    case 'profile': return axProfile_(me, req);
    case 'family_settings': return axSettingsPut_(me, req);
    case 'fam_events': return axFamEvents_(me);
    case 'fam_event_put': return axFamEventPut_(me, req);
    case 'fam_event_del': return axFamEventDel_(me, req);
    case 'fam_rsvp': return axFamRsvp_(me, req);
    case 'fam_items': return axFamItems_(me);
    case 'fam_item_put': return axFamItemPut_(me, req);
    case 'fam_item_del': return axFamItemDel_(me, req);
    case 'fam_chore_done': return axChoreDone_(me, req);
    case 'fam_chore_ok': return axChoreOk_(me, req);
    case 'fam_pay': return axPay_(me, req);
    case 'fam_ack': return axAck_(me, req);
    case 'fam_step': return axStep_(me, req);
    case 'fam_assign': return ntAssignStatus_(me, req);
    case 'notif_list': return ntList_(me);
    case 'notif_read': return ntRead_(me, req);
    case 'notif_dismiss': return ntDismiss_(me, req);
    case 'notif_clear': return ntClear_(me);
    case 'notif_snooze': return ntSnooze_(me, req);
    case 'notif_pull': return ntPull_(me, req);
    case 'nprefs_get': return ntPrefsGet_(me);
    case 'nprefs_put': return ntPrefsPut_(me, req);
    case 'sys_status': return axSysStatus_();
    case 'legacy_off': AX_PROPS.deleteProperty('LEGACY_KEY'); AX_PROPS.setProperty('LEGACY_OFF', 'true'); return { ok: true };
    default: return axLegacyOps_(req, me);
  }
}
// The old key keeps working (even before setupAxis has run) until the owner turns it off.
function axLegacyKey_() { return AX_PROPS.getProperty('LEGACY_OFF') === 'true' ? null : (AX_PROPS.getProperty('LEGACY_KEY') || KEY || null); }
function axLegacyOpen_() { return !!axLegacyKey_(); }

// ---------- AXIS Family: the joint calendar ----------
// Shared events are visible to every active family member (that's their purpose), so they are stored readable in
// the AXIS Store. Private events stay in each person's own encrypted space and never come here.
// "Busy only" events store just the time: no title, place or notes ever reach the server.
// Each event is one JSON cell, so Google Sheets can't turn dates or ids into something else.
const AX_EV_KINDS = { family: 1, worship: 1, meeting: 1, ministry: 1, appointment: 1, school: 1, work: 1, transport: 1, other: 1 };
const AX_EV_DT = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;
function axActiveSubs_() { return axRows_('members').filter(function (r) { return r.o.status === 'active' && r.o.sub !== ''; }).map(function (r) { return axK_(r.o.sub); }); }
function axEvRows_() { return axRows_('fam_events').filter(function (r) { return !axB(r.o.deleted); }); }
function axEvParse_(r) { try { const d = JSON.parse(String(r.o.data)); d.id = String(r.o.id); d.owner = axK_(r.o.owner); d.updated = Number(r.o.updated) || 0; return d; } catch (e) { return null; } }
function axEvForViewer_(d, me) {
  if (d.vis === 'busy' && !axSubEq_(d.owner, me.sub))
    return { id: d.id, owner: d.owner, vis: 'busy', title: '', start: d.start, end: d.end, allday: !!d.allday, recur: d.recur || null, who: [d.owner], updated: d.updated, auto: d.auto || '', lock: !!d.lock };
  return d;
}
function axFamEvents_(me) {
  const out = []; axEvRows_().forEach(function (r) { const d = axEvParse_(r); if (d) out.push(axEvForViewer_(d, me)); });
  return { events: out, at: Date.now() };
}
function axEvClean_(me, e) {
  const str = function (v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n); };
  const vis = e.vis === 'busy' ? 'busy' : 'shared';
  const start = String(e.start || ''), end = String(e.end || e.start || '');
  if (!AX_EV_DT.test(start) || !AX_EV_DT.test(end) || end < start) throw new Error('bad_time');
  const subs = axActiveSubs_(), inFam = function (x) { return subs.indexOf(axK_(x)) >= 0; };
  let who = (Array.isArray(e.who) ? e.who : []).map(axK_).filter(inFam);
  who = who.filter(function (x, i) { return who.indexOf(x) === i; }).slice(0, 12);
  if (vis === 'busy') who = [axK_(me.sub)];
  if (!who.length) who = [axK_(me.sub)];
  let recur = null;
  if (e.recur && e.recur.f) {
    const f = String(e.recur.f);
    if (!({ daily: 1, weekly: 1, days: 1, monthly: 1, yearly: 1 })[f]) throw new Error('bad_repeat');
    recur = { f: f, n: Math.max(1, Math.min(60, Number(e.recur.n) || 1)) };
    if (f === 'weekly') recur.by = (Array.isArray(e.recur.by) ? e.recur.by : []).map(Number).filter(function (x) { return x >= 0 && x <= 6; }).slice(0, 7);
    if (e.recur.until) { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(e.recur.until))) throw new Error('bad_repeat'); recur.until = String(e.recur.until); }
    if (Array.isArray(e.recur.skip)) recur.skip = e.recur.skip.map(String).filter(function (x) { return /^\d{4}-\d{2}-\d{2}$/.test(x); }).slice(0, 200);
  }
  const d = { vis: vis, title: vis === 'busy' ? '' : (str(e.title, 120) || 'Untitled'), start: start, end: end, allday: !!e.allday, who: who, recur: recur };
  // shared automatically from the owner's own schedule (e.g. shift days): only that person can change them
  if (String(e.auto || '') === 'shift') { d.auto = 'shift'; d.akey = str(e.akey, 40); d.lock = true; }
  if (vis === 'shared') {
    d.kind = AX_EV_KINDS[e.kind] ? String(e.kind) : 'family';
    d.location = str(e.location, 200); d.notes = str(e.notes, 2000);
    d.driver = e.driver && inFam(e.driver) ? axK_(e.driver) : '';
    d.remind = [0, 5, 10, 15, 30, 60, 120, 1440].indexOf(Number(e.remind)) >= 0 ? Number(e.remind) : 0;
  }
  // approved Pioneer Planner times, shared as busy only: no titles, places or ministry records
  if (String(e.auto || '') === 'pioneer') {
    d.auto = 'pioneer'; d.akey = str(e.akey, 40); d.lock = true; d.vis = 'busy'; d.title = ''; delete d.kind; delete d.location; delete d.notes; delete d.driver; delete d.remind;
  }
  return d;
}
function axFamEventPut_(me, req) {
  const e = req.event || {};
  return axLocked_(function () {
    const now = Date.now();
    if (e.id) {
      const r = axEvRows_().filter(function (x) { return String(x.o.id) === String(e.id); })[0];
      if (!r) throw new Error('not_found');
      const old = axEvParse_(r);
      const mine = axSubEq_(old.owner, me.sub);
      if (!mine && (old.lock || !(me.admin && old.vis === 'shared'))) throw new Error('not_allowed');
      const d = axEvClean_(me, e);
      if (!mine && d.vis === 'busy') throw new Error('not_allowed');
      if (old.vis === 'shared' && d.vis === 'shared') {
        // keep answers from people who are still invited and the time didn't move
        const keep = old.start === d.start && old.end === d.end;
        d.rsvp = {}; Object.keys(old.rsvp || {}).forEach(function (k) { if (keep && d.who.indexOf(k) >= 0) d.rsvp[k] = old.rsvp[k]; });
      }
      d.created = old.created || now; d.by = old.by || old.owner;
      r.o.data = JSON.stringify(d); r.o.updated = now; axSet_('fam_events', r.row, r.o);
      d.id = String(r.o.id); d.owner = old.owner; d.updated = now; ntEventSaved_(me, old, d); return { ok: true, event: d };
    }
    const d = axEvClean_(me, e); d.created = now; d.by = axK_(me.sub);
    if (d.vis === 'shared') { d.rsvp = {}; d.rsvp[axK_(me.sub)] = 'yes'; }
    const id = 'ev_' + Utilities.getUuid().replace(/-/g, '').slice(0, 20);
    axAdd_('fam_events', { id: id, owner: axK_(me.sub), updated: now, deleted: false, data: JSON.stringify(d) });
    d.id = id; d.owner = axK_(me.sub); d.updated = now; ntEventSaved_(me, null, d); return { ok: true, event: d };
  });
}
function axFamEventDel_(me, req) {
  return axLocked_(function () {
    const r = axEvRows_().filter(function (x) { return String(x.o.id) === String(req.id || ''); })[0];
    if (!r) return { ok: true };
    const old = axEvParse_(r);
    if (!axSubEq_(old.owner, me.sub) && (old.lock || !(me.admin && old.vis === 'shared'))) throw new Error('not_allowed');
    r.o.deleted = true; r.o.updated = Date.now(); r.o.data = '{}'; axSet_('fam_events', r.row, r.o); ntEventDeleted_(me, old); return { ok: true };
  });
}
function axFamRsvp_(me, req) {
  const v = String(req.answer || '');
  if (!({ yes: 1, no: 1, maybe: 1 })[v]) throw new Error('bad_answer');
  return axLocked_(function () {
    const r = axEvRows_().filter(function (x) { return String(x.o.id) === String(req.id || ''); })[0];
    if (!r) throw new Error('not_found');
    const d = axEvParse_(r);
    if (d.vis !== 'shared' || d.who.indexOf(axK_(me.sub)) < 0) throw new Error('not_invited_to_event');
    const id = d.id, owner = d.owner; delete d.id; delete d.owner; delete d.updated;
    d.rsvp = d.rsvp || {}; d.rsvp[axK_(me.sub)] = v;
    r.o.data = JSON.stringify(d); r.o.updated = Date.now(); axSet_('fam_events', r.row, r.o);
    d.id = id; d.owner = owner; d.updated = Number(r.o.updated); return { ok: true, event: d };
  });
}

// ---------- AXIS Family: household (chores, allowance, shopping lists, board, goals & projects) ----------
// Everything here is shared family information, visible to active members, with these limits enforced here:
//  * chores, reassignments and payouts: family administrators only (assigning work to someone needs a parent)
//  * allowance money (completions' amounts and payouts) is shown only to that person and to administrators
//  * people edit what they created; administrators can tidy anything shared; nobody edits a locked item
const AX_IT_TYPES = { chore: 1, done: 1, pay: 1, shoplist: 1, shop: 1, note: 1, goal: 1, assign: 1 };
const AX_DAY = /^\d{4}-\d{2}-\d{2}$/;
function axItRows_() { return axRows_('fam_items').filter(function (r) { return !axB(r.o.deleted); }); }
function axItParse_(r) { try { const d = JSON.parse(String(r.o.data)); d.id = String(r.o.id); d.type = String(r.o.type); d.owner = axK_(r.o.owner); d.updated = Number(r.o.updated) || 0; return d; } catch (e) { return null; } }
function axItFind_(id, type) { return axItRows_().filter(function (r) { return String(r.o.id) === String(id || '') && (!type || String(r.o.type) === type); })[0]; }
function axItSave_(r, d) { const keep = { id: d.id, type: d.type, owner: d.owner, updated: d.updated }; delete d.id; delete d.type; delete d.owner; delete d.updated; r.o.data = JSON.stringify(d); r.o.updated = Date.now(); axSet_('fam_items', r.row, r.o); Object.assign(d, keep, { updated: Number(r.o.updated) }); return d; }
function axItAdd_(type, me, d) { const id = type.slice(0, 2) + '_' + Utilities.getUuid().replace(/-/g, '').slice(0, 18), now = Date.now(); axAdd_('fam_items', { id: id, type: type, owner: axK_(me.sub), updated: now, deleted: false, data: JSON.stringify(d) }); d.id = id; d.type = type; d.owner = axK_(me.sub); d.updated = now; return d; }
function axFamItems_(me) {
  const out = [], mine = axK_(me.sub), chores = {};
  axItRows_().forEach(function (r) { const d = axItParse_(r); if (!d) return; if (d.type === 'chore') chores[d.id] = d; });
  axItRows_().forEach(function (r) {
    const d = axItParse_(r); if (!d) return;
    if (d.type === 'pay' && !me.admin && d.sub !== mine) return;                       // allowance is private to the person and parents
    if (d.type === 'done' && !me.admin && d.by !== mine) delete d.amount;
    if (d.type === 'assign' && !me.admin && !axSubEq_(d.to, mine) && !axSubEq_(d.owner, mine)) return;
    out.push(d);
  });
  return { items: out, at: Date.now() };
}
function axStr2_(v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n); }
function axItClean_(me, type, e, old) {
  const subs = axActiveSubs_(), inFam = function (x) { return subs.indexOf(axK_(x)) >= 0; };
  const people = function (a, n) { let w = (Array.isArray(a) ? a : []).map(axK_).filter(inFam); return w.filter(function (x, i) { return w.indexOf(x) === i; }).slice(0, n || 12); };
  if (type === 'chore') {
    const mode = ({ fixed: 1, rotate: 1, anyone: 1 })[e.mode] ? String(e.mode) : 'fixed';
    const who = people(e.who, 8); if (mode !== 'anyone' && !who.length) throw new Error('no_one_assigned');
    let recur = null;
    if (e.recur && e.recur.f) {
      const f = String(e.recur.f); if (!({ daily: 1, weekly: 1, days: 1, monthly: 1 })[f]) throw new Error('bad_repeat');
      recur = { f: f, n: Math.max(1, Math.min(60, Number(e.recur.n) || 1)) };
      if (f === 'weekly') recur.by = (Array.isArray(e.recur.by) ? e.recur.by : []).map(Number).filter(function (x) { return x >= 0 && x <= 6; }).slice(0, 7);
    }
    const start = String(e.start || ''); if (!AX_DAY.test(start)) throw new Error('bad_time');
    return { title: axStr2_(e.title, 120) || 'Chore', details: axStr2_(e.details, 500), mode: mode, who: who, recur: recur, start: start,
      win: ({ any: 1, morning: 1, afternoon: 1, evening: 1 })[e.win] ? String(e.win) : 'any', amount: Math.max(0, Math.min(10000, Math.round(Number(e.amount) || 0))),
      check: !!e.check, paused: !!e.paused, remind: !!e.remind };
  }
  if (type === 'shoplist') return { name: axStr2_(e.name, 60) || 'Shopping' };
  if (type === 'shop') {
    const list = axItFind_(e.list, 'shoplist'); if (!list) throw new Error('not_found');
    return { list: String(e.list), text: axStr2_(e.text, 120) || 'Item', qty: axStr2_(e.qty, 20), note: axStr2_(e.note, 200), done: !!e.done, doneBy: e.done ? (old && old.done ? old.doneBy : axK_(me.sub)) : '' };
  }
  if (type === 'note') {
    const until = AX_DAY.test(String(e.until || '')) ? String(e.until) : '';
    return { text: axStr2_(e.text, 1000), pinned: !!e.pinned && !!me.admin, until: until, seen: (old && old.seen) || [], to: old ? (old.to || []) : people(e.to, 12) };
  }
  if (type === 'goal') {
    const kind = ({ goal: 1, project: 1, trip: 1 })[e.kind] ? String(e.kind) : 'goal';
    const steps = (Array.isArray(e.steps) ? e.steps : []).slice(0, 100).map(function (x) { return { id: axStr2_(x.id, 24) || Utilities.getUuid().slice(0, 8), t: axStr2_(x.t, 200), done: !!x.done, who: x.who && inFam(x.who) ? axK_(x.who) : '' }; }).filter(function (x) { return x.t; });
    return { title: axStr2_(e.title, 120) || 'Untitled', kind: kind, who: people(e.who, 12), start: AX_DAY.test(String(e.start || '')) ? String(e.start) : '', end: AX_DAY.test(String(e.end || '')) ? String(e.end) : '', notes: axStr2_(e.notes, 2000), steps: steps };
  }
  if (type === 'assign') return ntAssignClean_(me, e, old);
  throw new Error('bad_type');
}
function axFamItemPut_(me, req) {
  const e = req.item || {}, type = String(e.type || '');
  if (!({ chore: 1, shoplist: 1, shop: 1, note: 1, goal: 1, assign: 1 })[type]) throw new Error('bad_type');
  if (type === 'chore' && !me.admin) throw new Error('not_admin');
  if (type === 'note' && !axStr2_(e.text, 10)) throw new Error('empty');
  return axLocked_(function () {
    if (e.id) {
      const r = axItFind_(e.id, type); if (!r) throw new Error('not_found');
      const old = axItParse_(r), mine = axSubEq_(old.owner, me.sub);
      if (type !== 'shop' && !mine && !me.admin) throw new Error('not_allowed');        // anyone may tick or edit a shopping item
      const d = axItClean_(me, type, e, old); d.id = old.id; d.type = type; d.owner = old.owner; d.created = old.created; d.by = old.by;
      const saved = axItSave_(r, d); ntItemSaved_(me, type, old, saved);
      return { ok: true, item: saved };
    }
    const d = axItClean_(me, type, e, null); d.created = Date.now(); d.by = axK_(me.sub);
    const added = axItAdd_(type, me, d); ntItemSaved_(me, type, null, added);
    return { ok: true, item: added };
  });
}
function axFamItemDel_(me, req) {
  return axLocked_(function () {
    const r = axItFind_(req.id); if (!r) return { ok: true };
    const d = axItParse_(r);
    if (d.type === 'pay' || d.type === 'done') throw new Error('not_allowed');
    if (d.type === 'chore' && !me.admin) throw new Error('not_admin');
    if (d.type !== 'shop' && !axSubEq_(d.owner, me.sub) && !me.admin) throw new Error('not_allowed');
    r.o.deleted = true; r.o.updated = Date.now(); r.o.data = '{}'; axSet_('fam_items', r.row, r.o);
    ntItemDeleted_(me, d);
    if (d.type === 'shoplist') axItRows_().forEach(function (x) { const y = axItParse_(x); if (y && y.type === 'shop' && y.list === d.id) { x.o.deleted = true; x.o.data = '{}'; axSet_('fam_items', x.row, x.o); } });
    return { ok: true };
  });
}
// a chore occurrence is done by someone it's assigned to (any member for "anyone"), or recorded by a parent
function axChoreDone_(me, req) {
  const day = String(req.day || ''); if (!AX_DAY.test(day)) throw new Error('bad_time');
  return axLocked_(function () {
    const cr = axItFind_(req.chore, 'chore'); if (!cr) throw new Error('not_found');
    const c = axItParse_(cr), mine = axK_(me.sub);
    const by = req.for && me.admin ? axK_(req.for) : mine;
    if (!me.admin && c.mode !== 'anyone' && c.who.indexOf(mine) < 0) throw new Error('not_assigned');
    const ex = axItRows_().filter(function (r) { if (String(r.o.type) !== 'done') return false; const d = axItParse_(r); return d && d.chore === c.id && d.day === day; })[0];
    if (req.undo) {
      if (!ex) return { ok: true };
      const d = axItParse_(ex); if (!me.admin && (d.by !== mine || d.ok && c.check)) throw new Error('not_allowed');
      ex.o.deleted = true; ex.o.data = '{}'; axSet_('fam_items', ex.row, ex.o); return { ok: true, removed: true };
    }
    const d = { chore: c.id, day: day, by: by, at: Date.now(), ok: !c.check || !!me.admin, amount: c.amount || 0, note: axStr2_(req.note, 200) };
    if (ex) { const old = axItParse_(ex); d.created = old.created; d.id = old.id; d.type = 'done'; d.owner = old.owner; return { ok: true, item: axItSave_(ex, d) }; }
    d.created = Date.now(); const added = axItAdd_('done', me, d); ntChoreDone_(me, c, d); return { ok: true, item: added };
  });
}
function axChoreOk_(me, req) {
  if (!me.admin) throw new Error('not_admin');
  return axLocked_(function () {
    const r = axItFind_(req.id, 'done'); if (!r) throw new Error('not_found');
    const d = axItParse_(r);
    if (req.ok === false) { r.o.deleted = true; r.o.data = '{}'; axSet_('fam_items', r.row, r.o); return { ok: true, removed: true }; }
    d.ok = true; d.okBy = axK_(me.sub); return { ok: true, item: axItSave_(r, d) };
  });
}
function axPay_(me, req) {
  if (!me.admin) throw new Error('not_admin');
  const amount = Math.round(Number(req.amount) || 0); if (!(amount > 0 && amount <= 100000)) throw new Error('bad_amount');
  if (axActiveSubs_().indexOf(axK_(req.sub)) < 0) throw new Error('not_found');
  return axLocked_(function () { return { ok: true, item: axItAdd_('pay', me, { sub: axK_(req.sub), amount: amount, note: axStr2_(req.note, 120), created: Date.now() }) }; });
}
function axAck_(me, req) {
  return axLocked_(function () {
    const r = axItFind_(req.id, 'note'); if (!r) throw new Error('not_found');
    const d = axItParse_(r), k = axK_(me.sub); d.seen = d.seen || []; if (d.seen.indexOf(k) < 0) d.seen.push(k);
    return { ok: true, item: axItSave_(r, d) };
  });
}
// people involved in a goal or project can tick and add steps without editing the rest
function axStep_(me, req) {
  return axLocked_(function () {
    const r = axItFind_(req.id, 'goal'); if (!r) throw new Error('not_found');
    const d = axItParse_(r), k = axK_(me.sub);
    if (!(axSubEq_(d.owner, k) || me.admin || d.who.indexOf(k) >= 0)) throw new Error('not_allowed');
    d.steps = d.steps || [];
    if (req.add) { if (d.steps.length >= 100) throw new Error('too_many'); d.steps.push({ id: Utilities.getUuid().slice(0, 8), t: axStr2_(req.add, 200), done: false, who: '' }); }
    else { const st = d.steps.filter(function (x) { return x.id === String(req.step || ''); })[0]; if (!st) throw new Error('not_found'); st.done = !!req.done; st.doneBy = st.done ? k : ''; }
    return { ok: true, item: axItSave_(r, d) };
  });
}

// =====================================================================================
// AXIS Notifications: assignments, reminders, the notification center and family alerts
// -------------------------------------------------------------------------------------
// * Notifications are rows in the "notifs" tab, one per recipient. Only shared family information is used
//   (household items, shared events, assignments); private, encrypted journal data is never read or sent.
// * Each person's settings live in "nprefs". Devices that can receive pushes live in "pdevices" (they used to
//   live in one script property, which Google caps at 9 KB; they're moved over automatically).
// * Pushes carry no content. The phone asks for its new notifications (notif_pull) and shows them, so nothing
//   readable passes through the push services. A push reaching a phone never counts as "viewed".
// * Reminders are worked out every 5 minutes (pushTick) from the current state, so a task that is completed,
//   deleted or moved simply stops producing its old reminders.
// =====================================================================================
const NT_CATS = ['assignments', 'household', 'spiritual', 'calendar', 'reminders', 'completions', 'announcements', 'goals', 'shopping'];
const NT_DEF = { push: true, inapp: true, email: false,
  cats: { assignments: 'now', household: 'now', spiritual: 'now', calendar: 'now', reminders: 'now', completions: 'now', announcements: 'now', goals: 'digest', shopping: 'off' },
  quiet: [{ days: [0, 1, 2, 3, 4, 5, 6], from: '21:30', to: '07:00' }],
  morning: '07:00', digestAt: '18:00', soon: 24, eventBefore: 60, overdue: true, overdueAdmins: false, completions: true, maxHour: 6 };
const NT_ASSIGN_CATS = { household: 'Household', spiritual: 'Spiritual activity', bible: 'Bible reading', meeting: 'Meeting preparation', ministry: 'Ministry preparation', school: 'School', personal: 'Personal', other: 'Other' };
const NT_ASSIGN_STATUS = { assigned: 1, viewed: 2, ack: 3, progress: 4, done: 5 };
let NT_Q = [];          // pushes to send once the current request has finished
let NT_MEMO = null;     // per-run cache used by the 5-minute reminder pass
let NT_EMAIL = [];

function ntTz_() { return Session.getScriptTimeZone() || 'America/New_York'; }
function ntNowParts_(t) { const s = Utilities.formatDate(new Date(t), ntTz_(), 'yyyy-MM-dd HH:mm u'); const p = s.split(' '); return { day: p[0], hm: p[1], dow: Number(p[2]) % 7 }; }
function ntAt_(day, hm) { return Utilities.parseDate(day + ' ' + (hm || '00:00'), ntTz_(), 'yyyy-MM-dd HH:mm').getTime(); }
function ntDayAdd_(day, n) { const d = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10) + n)); return d.toISOString().slice(0, 10); }
function ntDiff_(a, b) { return Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 864e5); }
function ntDow_(day) { return new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10))).getUTCDay(); }
const NT_HM = /^\d{2}:\d{2}$/;
// same rule as the app's famRepeatsOn, so server reminders and the app always agree on the day
function ntRepeatsOn_(start, r, day) {
  const b = String(start).slice(0, 10); if (day < b) return false; if (!r) return day === b;
  if (r.until && day > r.until) return false; if (r.skip && r.skip.indexOf(day) >= 0) return false;
  const n = r.n || 1, diff = ntDiff_(b, day), dw = ntDow_(day), bw = ntDow_(b);
  if (r.f === 'daily' || r.f === 'days') return diff % n === 0;
  if (r.f === 'weekly') { const by = r.by && r.by.length ? r.by : [bw]; if (by.indexOf(dw) < 0) return false; return Math.floor((diff + bw) / 7) % n === 0; }
  if (r.f === 'monthly') { const md = (+day.slice(0, 4) - +b.slice(0, 4)) * 12 + (+day.slice(5, 7) - +b.slice(5, 7)); return day.slice(8, 10) === b.slice(8, 10) && md % n === 0; }
  if (r.f === 'yearly') return day.slice(5, 10) === b.slice(5, 10) && (+day.slice(0, 4) - +b.slice(0, 4)) % n === 0;
  return false;
}
function ntShortDay_(day) { if (!day) return ''; const t = ntNowParts_(Date.now()).day; if (day === t) return 'today'; if (day === ntDayAdd_(t, 1)) return 'tomorrow'; return Utilities.formatDate(new Date(ntAt_(day, '12:00')), ntTz_(), 'EEE, MMM d'); }
function ntTime_(hm) { if (!NT_HM.test(String(hm || ''))) return ''; let h = +hm.slice(0, 2); const m = hm.slice(3), ap = h < 12 ? 'AM' : 'PM'; h = h % 12 || 12; return h + (m === '00' ? '' : ':' + m) + ' ' + ap; }

// ---------- members and settings ----------
function ntMembers_() { if (NT_MEMO && NT_MEMO.mem) return NT_MEMO.mem; const out = {}; axRows_('members').forEach(function (r) { if (r.o.status === 'active' && r.o.sub !== '') out[axK_(r.o.sub)] = { sub: axK_(r.o.sub), name: String(r.o.name || String(r.o.email).split('@')[0] || 'Someone'), email: String(r.o.email || ''), admin: axB(r.o.admin) }; }); if (NT_MEMO) NT_MEMO.mem = out; return out; }
function ntFirst_(m) { return m ? String(m.name).split(/\s+/)[0] : 'Someone'; }
function ntPrefsAll_() { if (NT_MEMO && NT_MEMO.prefs) return NT_MEMO.prefs; const out = {}; axRows_('nprefs').forEach(function (r) { try { out[axK_(r.o.sub)] = { row: r.row, o: r.o, p: JSON.parse(String(r.o.data || '{}')) }; } catch (e) {} }); if (NT_MEMO) NT_MEMO.prefs = out; return out; }
function ntMerge_(p) {
  const d = JSON.parse(JSON.stringify(NT_DEF)); p = p || {};
  Object.keys(d).forEach(function (k) { if (p[k] === undefined) return; if (k === 'cats') NT_CATS.forEach(function (c) { if (({ now: 1, digest: 1, off: 1 })[p.cats && p.cats[c]]) d.cats[c] = p.cats[c]; }); else d[k] = p[k]; });
  ['lastDigest', 'lastOver'].forEach(function (k) { if (p[k]) d[k] = p[k]; });
  return d;
}
function ntPrefsOf_(all, sub) { const x = all[axK_(sub)]; return ntMerge_(x && x.p); }
function ntClean_(p) {
  const d = ntMerge_({}), hm = function (v, def) { return NT_HM.test(String(v || '')) ? String(v) : def; };
  p = p || {};
  d.push = p.push !== false; d.inapp = p.inapp !== false; d.email = !!p.email;
  NT_CATS.forEach(function (c) { const v = p.cats && p.cats[c]; if (({ now: 1, digest: 1, off: 1 })[v]) d.cats[c] = v; });
  if (Array.isArray(p.quiet)) d.quiet = p.quiet.slice(0, 6).map(function (q) { return { days: (Array.isArray(q.days) ? q.days : []).map(Number).filter(function (x) { return x >= 0 && x <= 6; }).slice(0, 7), from: hm(q.from, '21:30'), to: hm(q.to, '07:00'), label: axStr2_(q.label, 30) }; }).filter(function (q) { return q.days.length; });
  d.morning = hm(p.morning, NT_DEF.morning); d.digestAt = hm(p.digestAt, NT_DEF.digestAt);
  d.soon = [0, 2, 12, 24, 48].indexOf(Number(p.soon)) >= 0 ? Number(p.soon) : NT_DEF.soon;
  d.eventBefore = [0, 15, 30, 60, 120, 1440].indexOf(Number(p.eventBefore)) >= 0 ? Number(p.eventBefore) : NT_DEF.eventBefore;
  d.overdue = p.overdue !== false; d.overdueAdmins = !!p.overdueAdmins; d.completions = p.completions !== false;
  d.maxHour = Math.max(1, Math.min(20, Number(p.maxHour) || NT_DEF.maxHour));
  return d;
}
function ntPrefsGet_(me) { const all = ntPrefsAll_(); return { prefs: ntPrefsOf_(all, me.sub), email: me.email, cats: NT_CATS, emailReady: axEmailReady_() }; }
// Email needs a Google permission the owner grants once (see DEPLOYMENT.md); until then it's simply unavailable.
function axEmailReady_() { try { MailApp.getRemainingDailyQuota(); return true; } catch (e) { return false; } }
function ntPrefsPut_(me, req) {
  const d = ntClean_(req.prefs);
  return axLocked_(function () {
    const all = ntPrefsAll_(), x = all[axK_(me.sub)];
    if (x) { d.lastDigest = x.p.lastDigest; d.lastOver = x.p.lastOver; x.o.data = JSON.stringify(d); x.o.updated = Date.now(); axSet_('nprefs', x.row, x.o); }
    else axAdd_('nprefs', { sub: axK_(me.sub), data: JSON.stringify(d), updated: Date.now() });
    return { ok: true, prefs: ntMerge_(d) };
  });
}
// is this moment inside one of the person's quiet times (night, school, work)?
function ntQuiet_(p, t) {
  const n = ntNowParts_(t), hm = n.hm;
  return (p.quiet || []).some(function (q) {
    if (q.from === q.to) return false;
    if (q.from < q.to) return q.days.indexOf(n.dow) >= 0 && hm >= q.from && hm < q.to;
    // crosses midnight: the evening part belongs to today, the morning part to yesterday's window
    return (q.days.indexOf(n.dow) >= 0 && hm >= q.from) || (q.days.indexOf((n.dow + 6) % 7) >= 0 && hm < q.to);
  });
}

// ---------- recording notifications ----------
// n: {cat, type, ref, kind, title, body, by, key, acts}
function ntNotify_(subs, n) {
  const mem = ntMembers_(), prefs = ntPrefsAll_(), now = Date.now(), seen = {};
  let keys = NT_MEMO && NT_MEMO.keys; if (!keys) { keys = {}; axRows_('notifs').forEach(function (r) { if (r.o.key) keys[axK_(r.o.to) + '|' + r.o.key] = 1; }); if (NT_MEMO) NT_MEMO.keys = keys; }
  (subs || []).map(axK_).forEach(function (to) {
    if (seen[to] || !mem[to] || (n.by && axSubEq_(n.by, to) && !n.self)) return; seen[to] = 1;
    const p = ntPrefsOf_(prefs, to), mode = p.cats[n.cat] || 'now';
    if (mode === 'off') return;
    if (n.key && keys[to + '|' + n.key]) return;                     // never the same notification twice
    if (n.key) keys[to + '|' + n.key] = 1;
    const id = 'n_' + Utilities.getUuid().replace(/-/g, '').slice(0, 18);
    const push = p.push && mode === 'now' ? 'pending' : '';
    axAdd_('notifs', { id: id, to: to, cat: n.cat, type: n.type, ref: JSON.stringify(n.ref || {}), title: axStr2_(n.title, 80), body: axStr2_(n.body, 180),
      by: n.by ? axK_(n.by) : '', created: now, read: false, dismissed: false, key: n.key || '', push: push, snooze: '' });
    if (push) NT_Q.push(to);
    if (p.email && mode === 'now' && ({ assignments: 1, spiritual: 1, announcements: 1, calendar: 1, reminders: 1 })[n.cat]) NT_EMAIL.push({ to: mem[to].email, subject: 'AXIS: ' + n.title, body: n.body });
  });
}
function ntName_(sub) { const m = ntMembers_()[axK_(sub)]; return ntFirst_(m); }
// Runs after every request: sends the pushes and emails queued while handling it.
function ntFlush_() {
  if (!NT_Q.length && !NT_EMAIL.length) return;
  const q = NT_Q.slice(), em = NT_EMAIL.slice(); NT_Q = []; NT_EMAIL = [];
  try { if (q.length) ntSendPending_(q); } catch (e) { console.error('notify push: ' + e); }
  if (!axEmailReady_()) em.length = 0;
  em.forEach(function (m) { try { if (m.to && MailApp.getRemainingDailyQuota() > 5) MailApp.sendEmail(m.to, m.subject, m.body + '\n\nOpen AXIS: ' + AXIS_APP_URL + '\n\n(You can turn these emails off in AXIS › Notifications › Settings.)'); } catch (e) { console.error('notify email: ' + e); } });
}
// Push to everyone with pending notifications (or just `only`), respecting quiet times and the hourly cap.
function ntSendPending_(only) {
  const now = Date.now(), prefs = ntPrefsAll_(), want = only ? only.map(axK_) : null;
  const rows = axRows_('notifs').filter(function (r) {
    if (axB(r.o.read) || axB(r.o.dismissed)) return false;
    if (String(r.o.push) === 'pending') return true;
    return String(r.o.push) === 'snoozed' && Number(r.o.snooze) && Number(r.o.snooze) <= now;
  });
  const bySub = {};
  rows.forEach(function (r) { const k = axK_(r.o.to); if (want && want.indexOf(k) < 0) return; (bySub[k] = bySub[k] || []).push(r); });
  const subs = Object.keys(bySub); if (!subs.length) return 0;
  let sent = 0;
  pushLocked_(function () {
    const d = pushStore_(); let changed = false;
    subs.forEach(function (sub) {
      const p = ntPrefsOf_(prefs, sub), list = bySub[sub];
      list.forEach(function (r) { if (now - Number(r.o.created) > 24 * 3600e3 && String(r.o.push) === 'pending') { r.o.push = 'skipped'; axSet_('notifs', r.row, r.o); } });
      const live = list.filter(function (r) { return String(r.o.push) !== 'skipped'; }); if (!live.length) return;
      if (!p.push || ntQuiet_(p, now)) return;                             // held until the quiet time ends
      const devs = Object.keys(d).filter(function (id) { return d[id].sub && axSubEq_(d[id].sub, sub); });
      if (!devs.length) { live.forEach(function (r) { r.o.push = 'nodevice'; axSet_('notifs', r.row, r.o); }); return; }
      // at most maxHour pushes an hour; the rest wait in the notification center and the next push brings them
      const hourAgo = now - 3600e3; let recent = 0; devs.forEach(function (id) { recent = Math.max(recent, (d[id].hist || []).filter(function (t) { return t > hourAgo; }).length); });
      if (recent >= p.maxHour) return;
      devs.forEach(function (id) {
        const v = d[id]; if (v.seen && now - v.seen < 90 * 1000) return;   // AXIS is open on that device right now
        v.queue = (v.queue || []).filter(function (x) { return x !== 'n'; }).concat('n');
        const code = pushSend_(v.ep); v.sent = now; v.hist = (v.hist || []).filter(function (t) { return t > hourAgo; }).concat(now); changed = true; sent++;
        if (code === 404 || code === 410) delete d[id];
      });
      live.forEach(function (r) { if (String(r.o.push) === 'snoozed') devs.forEach(function (id) { if (d[id] && d[id].shown) d[id].shown = d[id].shown.filter(function (x) { return x !== String(r.o.id); }); }); r.o.push = 'sent'; r.o.snooze = ''; axSet_('notifs', r.row, r.o); });
    });
    if (changed) pushSave_(d);
  });
  return sent;
}

// ---------- the notification center ----------
function ntRefOut_(r) { let ref = {}; try { ref = JSON.parse(String(r.o.ref || '{}')); } catch (e) {} return ref; }
function ntOut_(r) { return { id: String(r.o.id), cat: String(r.o.cat), type: String(r.o.type), ref: ntRefOut_(r), title: String(r.o.title), body: String(r.o.body), by: r.o.by ? axK_(r.o.by) : '', created: Number(r.o.created), read: axB(r.o.read) }; }
function ntMine_(me) { return axRows_('notifs').filter(function (r) { return axSubEq_(r.o.to, me.sub) && !axB(r.o.dismissed); }); }
function ntList_(me) {
  const rows = ntMine_(me).sort(function (a, b) { return (Number(b.o.created) - Number(a.o.created)) || (b.row - a.row); });
  return { items: rows.slice(0, 200).map(ntOut_), unread: rows.filter(function (r) { return !axB(r.o.read); }).length, at: Date.now() };
}
function ntIds_(req) { return (Array.isArray(req.ids) ? req.ids : []).map(String).slice(0, 500); }
function ntUpdate_(me, req, fn) {
  return axLocked_(function () {
    const ids = ntIds_(req), all = !!req.all;
    ntMine_(me).forEach(function (r) { if (all || ids.indexOf(String(r.o.id)) >= 0) { if (fn(r.o) !== false) axSet_('notifs', r.row, r.o); } });
    return ntList_(me);
  });
}
function ntRead_(me, req) { return ntUpdate_(me, req, function (o) { if (axB(o.read)) return false; o.read = true; if (o.push === 'pending' || o.push === 'snoozed') o.push = 'read'; }); }
function ntDismiss_(me, req) { return ntUpdate_(me, req, function (o) { o.dismissed = true; o.read = true; if (o.push === 'pending' || o.push === 'snoozed') o.push = 'read'; }); }
// clearing history removes the rows for good (old ones are also pruned after 60 days)
function ntClear_(me) {
  return axLocked_(function () {
    const sh = axSheet_('notifs'); axRows_('notifs').filter(function (r) { return axSubEq_(r.o.to, me.sub); }).map(function (r) { return r.row; }).sort(function (a, b) { return b - a; }).forEach(function (row) { sh.deleteRow(row); });
    return ntList_(me);
  });
}
function ntSnooze_(me, req) {
  const mins = Math.max(10, Math.min(24 * 60, Number(req.minutes) || 60));
  return ntUpdate_(me, { ids: [req.id] }, function (o) { o.read = false; o.push = 'snoozed'; o.snooze = Date.now() + mins * 60000; });
}
// What a phone shows when a push arrives (asked for by the app's service worker with this device's session).
function ntPull_(me, req) {
  const id = String(req.device || '').replace(/[^\w-]/g, '').slice(0, 40);
  let mr = false, shown = null;
  const mine = ntMine_(me), sent = mine.filter(function (r) { return !axB(r.o.read) && String(r.o.push) === 'sent' && Date.now() - Number(r.o.created) < 48 * 3600e3; })
    .sort(function (a, b) { return (Number(b.o.created) - Number(a.o.created)) || (b.row - a.row); });
  let fresh = [];
  pushLocked_(function () {
    const d = pushStore_(), v = d[id];
    if (!v || !axSubEq_(v.sub, me.sub)) return;                        // only this account's own device
    mr = (v.queue || []).indexOf('mr') >= 0; shown = v.shown || [];
    fresh = sent.filter(function (r) { return shown.indexOf(String(r.o.id)) < 0; });   // each notification shows once per device
    v.shown = shown.concat(fresh.map(function (r) { return String(r.o.id); })).slice(-80); v.queue = []; v.pulled = Date.now(); pushSave_(d);
  });
  const unread = mine.filter(function (r) { return !axB(r.o.read); }).length;
  return { items: fresh.slice(0, 4).map(function (r) { const o = ntOut_(r); o.acts = ntActs_(o); return o; }), more: Math.max(0, fresh.length - 4), unread: unread, mr: mr };
}
function ntActs_(o) {
  if (o.ref && o.ref.kind === 'assign' && (o.type === 'new' || o.type === 'reassigned')) return ['ack', 'done'];
  if (o.ref && o.ref.kind === 'assign' && /due|overdue/.test(o.type)) return ['done', 'snooze'];
  if (o.ref && o.ref.kind === 'event' && o.type === 'new') return ['yes', 'no'];
  if (o.cat === 'reminders') return ['snooze'];
  return [];
}

// ---------- assignments ("Assign a responsibility") ----------
function ntAssignClean_(me, e, old) {
  const subs = axActiveSubs_(), to = axK_(e.to || me.sub);
  if (subs.indexOf(to) < 0) throw new Error('not_found');
  if (!axSubEq_(to, me.sub) && !me.admin) throw new Error('not_admin');
  const due = AX_DAY.test(String(e.due || '')) ? String(e.due) : '', time = due && NT_HM.test(String(e.time || '')) ? String(e.time) : '';
  const d = { title: axStr2_(e.title, 120) || 'Responsibility', details: axStr2_(e.details, 1000), cat: NT_ASSIGN_CATS[e.cat] ? String(e.cat) : 'household',
    to: to, due: due, time: time, status: old ? old.status : 'assigned', at: old ? (old.at || {}) : {} };
  if (!old) d.at.assigned = Date.now();
  if (old && !axSubEq_(old.to, to)) { d.status = 'assigned'; d.at = { assigned: Date.now() }; }   // reassigned: starts over for the new person
  return d;
}
function ntAssignStatus_(me, req) {
  const st = String(req.status || '');
  if (!NT_ASSIGN_STATUS[st] && st !== 'reopen') throw new Error('bad_status');
  return axLocked_(function () {
    const r = axItFind_(req.id, 'assign'); if (!r) throw new Error('not_found');
    const d = axItParse_(r), mine = axSubEq_(d.to, me.sub);
    if (!mine && !me.admin) throw new Error('not_allowed');
    if (st === 'viewed' && !mine) return { ok: true, item: d };          // only the person themself can "view" it
    const cur = NT_ASSIGN_STATUS[d.status] || 1;
    if (st === 'viewed' && cur >= 2) return { ok: true, item: d };
    d.at = d.at || {};
    if (st === 'reopen') { d.status = d.at.ack ? 'ack' : 'assigned'; delete d.at.done; }
    else { d.status = st; d.at[st] = Date.now(); if (st === 'done') d.doneBy = axK_(me.sub); }
    const out = axItSave_(r, d);
    if (st === 'done' && !axSubEq_(d.owner, me.sub)) ntCompleted_(d.owner, me, d.title, { kind: 'assign', id: d.id });
    return { ok: true, item: out };
  });
}
function ntCompleted_(assigner, me, title, ref) {
  const p = ntPrefsOf_(ntPrefsAll_(), assigner); if (!p.completions) return;
  ntNotify_([assigner], { cat: 'completions', type: 'completed', ref: ref, title: 'Completed', body: ntFirst_(ntMembers_()[axK_(me.sub)]) + ' finished: ' + title, by: me.sub, key: 'done:' + ref.id + ':' + (ref.day || '') });
}

// ---------- hooks: called by the existing family operations ----------
function ntCatOfAssign_(c) { return ({ spiritual: 1, bible: 1, meeting: 1, ministry: 1 })[c] ? 'spiritual' : 'assignments'; }
function ntItemSaved_(me, type, old, d) {
  try {
    const who = ntFirst_(ntMembers_()[axK_(me.sub)]);
    if (type === 'assign') {
      const ref = { kind: 'assign', id: d.id }, cat = ntCatOfAssign_(d.cat), what = (NT_ASSIGN_CATS[d.cat] || 'Responsibility');
      const label = cat === 'spiritual' ? what + ' assigned' : 'New responsibility', due = d.due ? ' · due ' + ntShortDay_(d.due) + (d.time ? ' ' + ntTime_(d.time) : '') : '';
      if (!old || !axSubEq_(old.to, d.to)) {
        ntNotify_([d.to], { cat: cat, type: old ? 'reassigned' : 'new', ref: ref, title: label, body: who + ' assigned you: ' + d.title + due, by: me.sub, key: 'asg:' + d.id + ':' + d.to });
        if (old) ntNotify_([old.to], { cat: cat, type: 'cancelled', ref: ref, title: 'Responsibility reassigned', body: who + ' gave “' + d.title + '” to ' + ntName_(d.to), by: me.sub, key: 'asgx:' + d.id + ':' + old.to + ':' + Date.now() });
      } else if (old.due !== d.due || old.time !== d.time) {
        ntNotify_([d.to], { cat: cat, type: 'changed', ref: ref, title: 'Date changed', body: d.title + (d.due ? ' is now due ' + ntShortDay_(d.due) + (d.time ? ' ' + ntTime_(d.time) : '') : ' no longer has a due date'), by: me.sub, key: 'asgc:' + d.id + ':' + d.due + d.time });
      }
      return;
    }
    if (type === 'chore') {
      const ref = { kind: 'chore', id: d.id }, when = d.recur ? ' (' + ntRecurText_(d.recur) + ')' : ' · ' + ntShortDay_(d.start);
      const before = old ? (old.who || []) : [], now = d.who || [];
      const added = now.filter(function (x) { return before.indexOf(x) < 0; }), removed = before.filter(function (x) { return now.indexOf(x) < 0; });
      if (added.length) ntNotify_(added, { cat: 'household', type: old ? 'reassigned' : 'new', ref: ref, title: 'New household chore', body: who + ' assigned you: ' + d.title + when, by: me.sub, key: 'ch:' + d.id + ':' + (old ? Date.now() : 'new') });
      if (removed.length) ntNotify_(removed, { cat: 'household', type: 'cancelled', ref: ref, title: 'Chore changed', body: who + ' took you off: ' + d.title, by: me.sub, key: 'chx:' + d.id + ':' + Date.now() });
      if (old && (old.start !== d.start || JSON.stringify(old.recur) !== JSON.stringify(d.recur))) {
        const stay = now.filter(function (x) { return added.indexOf(x) < 0; });
        if (stay.length) ntNotify_(stay, { cat: 'household', type: 'changed', ref: ref, title: 'Chore schedule changed', body: d.title + ' is now' + (d.recur ? ' ' + ntRecurText_(d.recur) : ' on ' + ntShortDay_(d.start)), by: me.sub, key: 'chc:' + d.id + ':' + Date.now() });
      }
      return;
    }
    if (type === 'goal') {
      const before = old ? (old.who || []) : [], added = (d.who || []).filter(function (x) { return before.indexOf(x) < 0; });
      if (added.length) ntNotify_(added, { cat: 'goals', type: 'new', ref: { kind: 'goal', id: d.id }, title: 'Shared ' + (d.kind || 'goal'), body: who + ' added you to: ' + d.title, by: me.sub, key: 'goal:' + d.id + ':' + added.join(',') });
      return;
    }
    if (type === 'note' && !old) {
      const all = axActiveSubs_(), to = Array.isArray(d.to) && d.to.length ? d.to : all;
      ntNotify_(to, { cat: 'announcements', type: 'posted', ref: { kind: 'note', id: d.id }, title: 'Family announcement', body: who + ': ' + String(d.text).slice(0, 140), by: me.sub, key: 'note:' + d.id });
      return;
    }
    if (type === 'shop' && !old) ntNotify_(axActiveSubs_(), { cat: 'shopping', type: 'new', ref: { kind: 'shop', id: d.list }, title: 'Shopping list', body: who + ' added: ' + d.text, by: me.sub, key: 'shop:' + d.id });
  } catch (e) { console.error('notify item: ' + e); }
}
function ntItemDeleted_(me, d) {
  try {
    const who = ntFirst_(ntMembers_()[axK_(me.sub)]);
    if (d.type === 'assign' && !(d.status === 'done')) ntNotify_([d.to], { cat: ntCatOfAssign_(d.cat), type: 'cancelled', ref: { kind: 'assign', id: d.id }, title: 'Responsibility cancelled', body: who + ' cancelled: ' + d.title, by: me.sub, key: 'asgdel:' + d.id });
    if (d.type === 'chore' && (d.who || []).length) ntNotify_(d.who, { cat: 'household', type: 'cancelled', ref: { kind: 'chore', id: d.id }, title: 'Chore removed', body: who + ' removed: ' + d.title, by: me.sub, key: 'chdel:' + d.id });
  } catch (e) { console.error('notify delete: ' + e); }
}
function ntChoreDone_(me, c, done) {
  try { if (c.by && !axSubEq_(c.by, done.by)) ntCompleted_(c.by, { sub: done.by }, c.title, { kind: 'chore', id: c.id, day: done.day }); } catch (e) { console.error('notify chore: ' + e); }
}
function ntEventSaved_(me, old, d) {
  try {
    if (d.vis !== 'shared') return;
    const who = ntFirst_(ntMembers_()[axK_(me.sub)]), ref = { kind: 'event', id: d.id, day: String(d.start).slice(0, 10) };
    const when = ntShortDay_(String(d.start).slice(0, 10)) + (d.allday ? '' : ' at ' + ntTime_(String(d.start).slice(11, 16)));
    const before = old && old.vis === 'shared' ? (old.who || []) : [], now = d.who || [];
    const added = now.filter(function (x) { return before.indexOf(x) < 0; }), removed = before.filter(function (x) { return now.indexOf(x) < 0; });
    if (added.length) ntNotify_(added, { cat: 'calendar', type: 'new', ref: ref, title: 'Family calendar', body: d.title + ' — ' + when + ' (from ' + who + ')', by: me.sub, key: 'ev:' + d.id + ':' + added.join(',') + ':' + d.start });
    if (removed.length) ntNotify_(removed, { cat: 'calendar', type: 'cancelled', ref: ref, title: 'Calendar change', body: 'You’re no longer on: ' + d.title, by: me.sub, key: 'evx:' + d.id + ':' + Date.now() });
    if (old && (old.start !== d.start || old.end !== d.end)) {
      const stay = now.filter(function (x) { return added.indexOf(x) < 0; });
      if (stay.length) ntNotify_(stay, { cat: 'calendar', type: 'changed', ref: ref, title: 'Time changed', body: d.title + ' is now ' + when, by: me.sub, key: 'evc:' + d.id + ':' + d.start + d.end });
    }
  } catch (e) { console.error('notify event: ' + e); }
}
function ntEventDeleted_(me, old) {
  try { if (old && old.vis === 'shared' && (old.who || []).length) ntNotify_(old.who, { cat: 'calendar', type: 'cancelled', ref: { kind: 'event', id: old.id }, title: 'Event cancelled', body: ntFirst_(ntMembers_()[axK_(me.sub)]) + ' cancelled: ' + old.title, by: me.sub, key: 'evdel:' + old.id }); } catch (e) { console.error('notify event delete: ' + e); }
}
function ntRecurText_(r) {
  const D = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], n = r.n || 1;
  if (r.f === 'daily' || r.f === 'days') return n === 1 ? 'every day' : 'every ' + n + ' days';
  if (r.f === 'weekly') return (n === 1 ? 'every ' : 'every ' + n + ' weeks on ') + (r.by && r.by.length ? r.by.map(function (x) { return D[x]; }).join(', ') : 'week');
  if (r.f === 'monthly') return n === 1 ? 'every month' : 'every ' + n + ' months';
  return 'repeating';
}

// ---------- reminders (every 5 minutes, from pushTick) ----------
function ntReminders_(now) { NT_MEMO = {}; try { return ntReminders0_(now); } finally { NT_MEMO = null; } }
function ntReminders0_(now) {
  now = now || Date.now();
  const mem = ntMembers_(), subs = Object.keys(mem); if (!subs.length) return 0;
  const prefsAll = ntPrefsAll_(), P = {}; subs.forEach(function (s) { P[s] = ntPrefsOf_(prefsAll, s); });
  const n = ntNowParts_(now), td = n.day, out = [];
  const items = []; axItRows_().forEach(function (r) { const d = axItParse_(r); if (d) items.push(d); });
  const done = {}; items.forEach(function (d) { if (d.type === 'done') done[d.chore + '|' + d.day] = 1; });
  const morningAt = function (s, day) { return ntAt_(day, P[s].morning); };
  const fire = function (at, grace) { return now >= at && now < at + (grace || 2 * 3600e3); };
  // assignments: due soon, due today, overdue
  items.filter(function (d) { return d.type === 'assign' && d.status !== 'done' && d.due && mem[axK_(d.to)]; }).forEach(function (d) {
    const s = axK_(d.to), p = P[s], ref = { kind: 'assign', id: d.id }, dueAt = ntAt_(d.due, d.time || '23:59');
    if (p.soon > 0) {
      const at = d.time ? dueAt - p.soon * 3600e3 : (p.soon >= 24 ? morningAt(s, ntDayAdd_(d.due, -Math.round(p.soon / 24))) : ntAt_(d.due, '12:00') - p.soon * 3600e3);
      if (fire(at) && now < dueAt) out.push([[s], { cat: 'reminders', type: 'due_soon', ref: ref, title: d.time ? 'Coming up' : 'Due ' + ntShortDay_(d.due), body: d.title + (d.time ? ' — due ' + ntShortDay_(d.due) + ' at ' + ntTime_(d.time) : ''), key: 'soon:' + d.id + ':' + d.due + d.time + ':' + p.soon }]);
    }
    if (d.due === td && fire(morningAt(s, td), 10 * 3600e3) && now < dueAt) out.push([[s], { cat: 'reminders', type: 'due_today', ref: ref, title: 'Due today', body: d.title + (d.time ? ' — by ' + ntTime_(d.time) : ''), key: 'today:' + d.id + ':' + d.due }]);
    if (now > dueAt && p.overdue && ntDiff_(d.due, td) <= 14 && fire(Math.max(morningAt(s, td), dueAt + 60000), 12 * 3600e3)) {
      out.push([[s], { cat: 'reminders', type: 'overdue', ref: ref, title: 'Overdue', body: d.title + ' was due ' + ntShortDay_(d.due), key: 'over:' + d.id + ':' + td }]);
      subs.filter(function (a) { return mem[a].admin && P[a].overdueAdmins && a !== s && !axSubEq_(a, d.owner); }).concat(d.owner && P[axK_(d.owner)] && P[axK_(d.owner)].overdueAdmins && axK_(d.owner) !== s ? [axK_(d.owner)] : [])
        .forEach(function (a) { out.push([[a], { cat: 'reminders', type: 'overdue_other', ref: ref, title: 'Overdue', body: ntFirst_(mem[s]) + '’s “' + d.title + '” was due ' + ntShortDay_(d.due), key: 'overa:' + d.id + ':' + td }]); });
    }
  });
  // chores today: one morning summary per person, plus the chore's own reminder time when it asks for one
  const H = { morning: '08:00', afternoon: '15:30', evening: '19:00', any: '17:00' };
  subs.forEach(function (s) {
    const mine = items.filter(function (c) {
      if (c.type !== 'chore' || c.paused || !ntRepeatsOn_(c.start, c.recur, td) || done[c.id + '|' + td]) return false;
      if (c.mode === 'anyone') return false;
      if (c.mode === 'rotate' && c.who.length) { let k = 0; for (let d = c.start; d < td && k < 2000; d = ntDayAdd_(d, 1)) if (ntRepeatsOn_(c.start, c.recur, d)) k++; return axSubEq_(c.who[k % c.who.length], s); }
      return (c.who || []).some(function (w) { return axSubEq_(w, s); });
    });
    if (mine.length && fire(morningAt(s, td), 8 * 3600e3)) out.push([[s], { cat: 'household', type: 'due_today', ref: { kind: 'chore', id: mine[0].id }, title: mine.length === 1 ? 'Chore today' : mine.length + ' chores today', body: mine.map(function (c) { return c.title; }).join(', ').slice(0, 170), key: 'chday:' + s + ':' + td }]);
    mine.filter(function (c) { return c.remind; }).forEach(function (c) { if (fire(ntAt_(td, H[c.win || 'any']))) out.push([[s], { cat: 'reminders', type: 'due_today', ref: { kind: 'chore', id: c.id }, title: 'Chore reminder', body: c.title, key: 'chrem:' + c.id + ':' + td }]); });
  });
  // shared family events: before they start (the event's own reminder, or the person's default)
  axEvRows_().forEach(function (r) {
    const ev = axEvParse_(r); if (!ev || ev.vis !== 'shared' || ev.allday) return;
    [td, ntDayAdd_(td, 1), ntDayAdd_(td, 2)].forEach(function (day) {
      if (!ntRepeatsOn_(ev.start, ev.recur, day)) return;
      const startAt = ntAt_(day, String(ev.start).slice(11, 16));
      (ev.who || []).forEach(function (w) {
        const s = axK_(w); if (!mem[s] || (ev.rsvp || {})[s] === 'no') return;
        const before = Number(ev.remind) || P[s].eventBefore; if (!before) return;
        if (fire(startAt - before * 60000, Math.min(before * 60000, 2 * 3600e3)) && now < startAt)
          out.push([[s], { cat: 'reminders', type: 'event_soon', ref: { kind: 'event', id: ev.id, day: day }, title: before >= 1440 ? 'Tomorrow' : 'Starting soon', body: ev.title + ' at ' + ntTime_(String(ev.start).slice(11, 16)) + (ev.location ? ' · ' + ev.location : ''), key: 'evs:' + ev.id + ':' + day + ':' + s }]);
      });
    });
  });
  out.forEach(function (x) { ntNotify_(x[0], x[1]); });
  ntDigest_(now, subs, P);
  return out.length;
}
// One push a day listing the updates a person chose to get as a summary.
function ntDigest_(now, subs, P) {
  const n = ntNowParts_(now), rows = axRows_('notifs');
  subs.forEach(function (s) {
    const p = P[s]; if (p.lastDigest === n.day || n.hm < p.digestAt) return;
    const digestCats = NT_CATS.filter(function (c) { return p.cats[c] === 'digest'; }); if (!digestCats.length) return;
    const since = now - 24 * 3600e3, list = rows.filter(function (r) { return axSubEq_(r.o.to, s) && !axB(r.o.read) && digestCats.indexOf(String(r.o.cat)) >= 0 && Number(r.o.created) > since; });
    axLocked_(function () {
      if (NT_MEMO) NT_MEMO.prefs = null;
      const all = ntPrefsAll_(), x = all[s], d = ntMerge_(x && x.p); d.lastDigest = n.day;
      if (x) { x.o.data = JSON.stringify(Object.assign(x.p, { lastDigest: n.day })); axSet_('nprefs', x.row, x.o); } else axAdd_('nprefs', { sub: s, data: JSON.stringify({ lastDigest: n.day }), updated: now });
    });
    if (!list.length) return;
    ntNotify_([s], { cat: 'reminders', type: 'digest', self: true, ref: { kind: 'center' }, title: 'Daily summary', body: list.length + ' update' + (list.length > 1 ? 's' : '') + ': ' + list.slice(0, 3).map(function (r) { return r.o.title; }).join(', '), key: 'digest:' + s + ':' + n.day });
  });
}
// Old notifications are pruned so the sheet stays small.
function ntPrune_() {
  const cut = Date.now() - 60 * 864e5, sh = axSheet_('notifs');
  axRows_('notifs').filter(function (r) { return Number(r.o.created) < cut; }).map(function (r) { return r.row; }).sort(function (a, b) { return b - a; }).forEach(function (row) { sh.deleteRow(row); });
}
// Runs inside pushTick (every 5 minutes).
function ntTick_() {
  const t0 = Date.now();
  try { ntReminders_(t0); } catch (e) { console.error('reminders: ' + e); }
  try { ntSendPending_(null); } catch (e) { console.error('pending pushes: ' + e); }
  try { if (ntNowParts_(t0).hm < '00:05') ntPrune_(); } catch (e) {}
  NT_Q = []; ntFlushEmailOnly_();
}
function ntFlushEmailOnly_() { const em = NT_EMAIL.slice(); NT_EMAIL = []; em.forEach(function (m) { try { if (m.to && MailApp.getRemainingDailyQuota() > 5) MailApp.sendEmail(m.to, m.subject, m.body + '\n\nOpen AXIS: ' + AXIS_APP_URL); } catch (e) {} }); }
// Run once from the editor after pasting this version, to allow email (optional) and check the timer.
function setupNotifications() {
  axStore_(); pushEnsureTrigger_(); pushStore_();
  try { MailApp.getRemainingDailyQuota(); } catch (e) {}
  Logger.log('AXIS notifications ready. Devices: ' + Object.keys(pushStore_()).length + '. Push key: ' + pushKeys_().pub);
}
// Removes push devices for a signed-out session or a removed person.
function ntDropDevices_(test) { try { pushLocked_(function () { const d = pushStore_(); let ch = false; Object.keys(d).forEach(function (id) { if (test(d[id], id)) { delete d[id]; ch = true; } }); if (ch) pushSave_(d); }); } catch (e) { console.error('drop devices: ' + e); } }

// =====================================================================================
// Versioned migrations (replace manual setup functions for routine updates)
// -------------------------------------------------------------------------------------
// Each step runs once, in order, the first time a request or the 5-minute timer finds the store behind.
// Every step is idempotent (safe to run twice), runs under the script lock, and records its result.
// Steps marked backup:true make a dated copy of the AXIS Store (and old properties) in Drive first.
// Steps are never removed or reordered. To add a column: append it to the END of its AX_TABS list and add a
// step that calls axEnsureColumnsAll_. Steps that would need a new Google permission don't belong here
// (see DEPLOYMENT.md › "Changes that need the owner").
// =====================================================================================
const AX_SCHEMA = [
  { id: 1, name: 'AXIS Store tabs and Drive folder', run: function () { axStore_(); axFolder_(); } },
  { id: 2, name: 'Columns up to date in every tab', run: function () { axEnsureColumnsAll_(); } },
  { id: 3, name: 'Push devices moved into the AXIS Store', backup: true, run: function () { pushStore_(); } },
  { id: 4, name: 'Reminder timer (every 5 minutes)', run: function () { pushEnsureTrigger_(); } },
  { id: 5, name: 'Old shared key kept in Script Properties', run: function () {
      if (KEY && AX_PROPS.getProperty('LEGACY_KEY') === null && AX_PROPS.getProperty('LEGACY_OFF') !== 'true') AX_PROPS.setProperty('LEGACY_KEY', KEY); } },
  { id: 6, name: 'Encrypted Pioneer widget mailbox', run: function () { axStore_(); } }
];
function axSchemaNow_() { return Number(AX_PROPS.getProperty('SCHEMA_VERSION') || 0); }
function axSchemaLatest_() { return AX_SCHEMA[AX_SCHEMA.length - 1].id; }
function axMigrate_() {
  if (axSchemaNow_() >= axSchemaLatest_()) return { schema: axSchemaNow_(), ran: [] };
  const retry = Number(AX_PROPS.getProperty('MIGRATION_RETRY_AT') || 0);
  if (retry && Date.now() < retry) return { schema: axSchemaNow_(), waiting: true };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { schema: axSchemaNow_(), busy: true };   // another request is migrating
  const ran = [];
  try {
    let cur = axSchemaNow_();                                                 // re-read under the lock
    for (let i = 0; i < AX_SCHEMA.length; i++) {
      const m = AX_SCHEMA[i]; if (m.id <= cur) continue;
      const t0 = Date.now();
      try {
        if (m.backup) axBackup_('before migration ' + m.id);
        m.run();
        AX_PROPS.setProperty('SCHEMA_VERSION', String(m.id)); cur = m.id;
        axMigLog_({ id: m.id, name: m.name, ok: true, at: Date.now(), ms: Date.now() - t0, build: AX_BUILD.version });
        ran.push(m.id);
      } catch (err) {
        const msg = String(err && err.message || err).slice(0, 300);
        axMigLog_({ id: m.id, name: m.name, ok: false, at: Date.now(), err: msg, build: AX_BUILD.version });
        AX_PROPS.setProperty('MIGRATION_ERROR', 'Step ' + m.id + ' (' + m.name + '): ' + msg);
        AX_PROPS.setProperty('MIGRATION_RETRY_AT', String(Date.now() + 10 * 60000));   // try again in 10 minutes, not on every request
        return { schema: cur, ran: ran, error: msg };
      }
    }
    AX_PROPS.deleteProperty('MIGRATION_ERROR'); AX_PROPS.deleteProperty('MIGRATION_RETRY_AT');
    return { schema: cur, ran: ran };
  } finally { lock.releaseLock(); }
}
function axMigLog_(entry) {
  let log = []; try { log = JSON.parse(AX_PROPS.getProperty('MIGRATIONS_LOG') || '[]'); } catch (e) {}
  log.push(entry); AX_PROPS.setProperty('MIGRATIONS_LOG', JSON.stringify(log.slice(-25)));
}
// Adds any missing columns at the end of each tab. Refuses (rather than guessing) if a tab's columns are out of order.
function axEnsureColumnsAll_() {
  Object.keys(AX_TABS).forEach(function (t) {
    const sh = axSheet_(t), want = AX_TABS[t], last = Math.max(1, sh.getLastRow() ? sh.getRange(1, 1, 1, want.length + 10).getValues()[0].filter(function (x) { return x !== ''; }).length : 0);
    const have = sh.getRange(1, 1, 1, last).getValues()[0].filter(function (x) { return x !== ''; }).map(String);
    for (let i = 0; i < have.length && i < want.length; i++) if (have[i] !== want[i]) throw new Error('Columns in "' + t + '" are out of order (found ' + have[i] + ' where ' + want[i] + ' belongs). Nothing was changed.');
    if (have.length < want.length) sh.getRange(1, have.length + 1, 1, want.length - have.length).setValues([want.slice(have.length)]);
  });
}
// A dated copy of the AXIS Store spreadsheet (and old device list) in the AXIS Data folder; the newest 5 are kept.
function axBackup_(why) {
  const folder = axFolder_(), stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'America/New_York', 'yyyy-MM-dd HH:mm'), name = 'AXIS backup ' + stamp + ' (' + why + ')';
  DriveApp.getFileById(axStore_().getId()).makeCopy(name, folder);
  const old = PropertiesService.getScriptProperties().getProperty('PUSH_DEVICES');
  if (old) folder.createFile(name + ' - push devices.json', old, 'application/json');
  const list = [], it = folder.getFiles();
  while (it.hasNext()) { const f = it.next(); if (/^AXIS backup /.test(f.getName())) list.push(f); }
  list.sort(function (a, b) { return a.getName() < b.getName() ? 1 : -1; });
  const keep = {}; let n = 0;
  list.forEach(function (f) { const key = f.getName().replace(/ - push devices\.json$/, ''); if (!(key in keep)) keep[key] = n++ < 5; if (!keep[key]) f.setTrashed(true); });
}
// Owner-only system status (More › System status).
function axSysStatus_() {
  const P = AX_PROPS, triggers = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  let log = []; try { log = JSON.parse(P.getProperty('MIGRATIONS_LOG') || '[]'); } catch (e) {}
  let devices = 0, pending = 0; try { devices = Object.keys(pushStore_()).length; pending = axRows_('notifs').filter(function (r) { return String(r.o.push) === 'pending'; }).length; } catch (e) {}
  const legacy = P.getProperty('LEGACY_OFF') === 'true' ? 'off' : (P.getProperty('LEGACY_KEY') ? 'on' : 'missing');
  const pendingCfg = [];
  if (!axClientId_()) pendingCfg.push('Google client ID (GOOGLE_CLIENT_ID) is not set: sign-in won’t work.');
  if (!P.getProperty('SESSION_SECRET')) pendingCfg.push('SESSION_SECRET is missing.');
  if (axSchemaNow_() < axSchemaLatest_()) pendingCfg.push('Database migrations are behind (' + axSchemaNow_() + ' of ' + axSchemaLatest_() + ').');
  if (P.getProperty('MIGRATION_ERROR')) pendingCfg.push('Migration problem: ' + P.getProperty('MIGRATION_ERROR'));
  if (triggers.indexOf('pushTick') < 0) pendingCfg.push('The 5-minute reminder timer isn’t installed yet (it installs itself on the next request).');
  if (!axEmailReady_()) pendingCfg.push('Optional: email notifications need a one-time Google permission (DEPLOYMENT.md › Email).');
  if (legacy === 'on') pendingCfg.push('Optional: the old shared key is still on. Turn it off in Account & family once every device uses Google sign-in.');
  if (legacy === 'missing') pendingCfg.push('The old shared key is not in Script Properties; devices still using it can’t connect (sign in with Google instead).');
  return { build: AX_BUILD, schema: axSchemaNow_(), schemaLatest: axSchemaLatest_(), migrations: log.slice(-10), migrationError: P.getProperty('MIGRATION_ERROR') || '',
    triggers: triggers, pushKey: !!P.getProperty('PUSH_VAPID_D'), devices: devices, pendingPushes: pending, emailReady: axEmailReady_(), legacy: legacy,
    members: axActiveSubs_().length, pending: pendingCfg, at: Date.now() };
}
