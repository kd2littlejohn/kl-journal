/**
 * AXIS - Google bridge (formerly KL Journal)
 * Lets the home-screen AXIS read and add Google Calendar events,
 * and keeps a copy of your journal in Google Drive.
 *
 * Runs only under your own Google account. Nobody else can use it
 * without the secret key below.
 *
 * Setup (about 10 minutes):
 *  1. Go to script.google.com > New project. Delete what's there and paste this whole file.
 *  2. Click the floppy-disk icon to save. Name the project "AXIS bridge".
 *  3. Pick the "setup" function in the toolbar menu, click Run, and allow access when Google asks.
 *     (Google will warn the app isn't verified: click Advanced > Go to AXIS bridge.)
 *  4. Deploy > New deployment > gear icon > Web app.
 *       Execute as: Me
 *       Who has access: Anyone
 *     Click Deploy and copy the Web app URL.
 *  5. In AXIS: More > Google connection. Paste the URL and the key below, then tap Connect.
 *
 * You can change the key to any long random text. It must match what you type into the journal.
 *
 * OPTIONAL - Voice Capture transcription (imported Voice Memos and recordings).
 *  a. Get an API key at platform.openai.com (billed per minute of audio, to your account).
 *  b. Project Settings (gear) > Script properties > Add script property:  OPENAI_API_KEY = your key
 *  c. Deploy > Manage deployments > pencil > Version: New version > Deploy (same URL).
 *  d. AXIS: More > Voice Capture > "Allow cloud transcription".
 *  e. Optional: AXIS: More > Smart Capture > "Allow AI summaries (cloud)" uses the same key.
 *     Transcription styles (More > Voice Capture): Best accuracy, Timestamps + unclear flags (whisper-1),
 *     or Speakers (gpt-4o-transcribe-diarize, costs more per minute).
 *  Audio is sent to OpenAI only for transcription and isn't stored by this script.
 *
 * OPTIONAL - Mindful Reset reminders when AXIS is closed (Web Push).
 *  a. After pasting this code, pick "setupPush" in the function menu at the top, click Run, and allow
 *     the new permissions (it needs to run on a timer and contact Apple/Google's push service).
 *  b. Deploy > Manage deployments > pencil icon > Version: New version > Deploy (same URL).
 *  c. On your iPhone/iPad, open AXIS from the Home Screen icon > More > Mindful Reset >
 *     "Turn on reminders when the app is closed".
 *  Only reminder times are stored here (no journal text). Each device can turn this on separately.
 *
 * OPTIONAL - cloud reading for photos (Visual Capture). Skip this unless you want it.
 *  a. Get an API key at console.anthropic.com (it's billed to your Anthropic account, per photo read).
 *  b. Here in Apps Script: Project Settings (gear) > Script properties > Add script property.
 *       Property: ANTHROPIC_API_KEY    Value: your key
 *     The key stays in Google's script settings. It is never in this file, the app, or GitHub.
 *  c. Deploy > Manage deployments > pencil icon > Version: New version > Deploy (same URL).
 *  d. In AXIS: More > Photos & Visual Capture > "Allow cloud reading when I ask".
 *     A photo is only sent when you tap "Read with AI" twice on that photo.
 */
// Old shared key. setupAxis() copies it into Script Properties; turn it off from AXIS (More › Account) once
// everyone signs in with Google. After that this line does nothing and can be deleted.
const KEY = 'test-only-key';

const FOLDER_NAME = 'KL Journal'; // keep: your existing Drive backups live in this folder
const FILE_NAME = 'kl-journal-data.json';

function setup() {
  // Touches Calendar and Drive once so Google asks for permission.
  const n = CalendarApp.getAllCalendars().length;
  const f = dataFile_();
  Logger.log('Ready. Calendars found: ' + n + '. Journal file: ' + f.getUrl());
}

function doGet() {
  return ContentService.createTextOutput('AXIS bridge is running.');
}

function doPost(e) {
  // Google's redirect sign-in (iPhone/iPad) arrives as a form post with a "credential" field.
  if (e && e.parameter && e.parameter.credential && !(e.postData && /json|text\/plain/.test(String(e.postData.type || '')) && String(e.postData.contents || '').charAt(0) === '{')) return axLoginForm_(e);
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out_({ error: 'bad_request' }); }
  if (!req || typeof req.op !== 'string') return out_({ error: 'bad_request' });
  // New: every request is a signed-in family member (see "AXIS accounts" below).
  if (req.s || AX_OPEN[req.op]) {
    try { return out_(axRoute_(req, e)); }
    catch (err) { return out_({ error: String(err && err.message || err) }); }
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
function pushStore_() { const v = PropertiesService.getScriptProperties().getProperty('PUSH_DEVICES'); return v ? JSON.parse(v) : {}; }
function pushSave_(d) { PropertiesService.getScriptProperties().setProperty('PUSH_DEVICES', JSON.stringify(d)); }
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
    d[id] = { ep: String(s.endpoint), times: (d[id] && d[id].times) || [], seen: 0, sent: 0, at: Date.now(), name: String(req.name || '').slice(0, 40), sub: me && !me.legacy ? me.sub : '' };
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
      const code = pushSend_(v.ep); v.sent = now; changed = true;
      if (code === 404 || code === 410) delete d[id];              // subscription ended on that device
    });
    if (changed) pushSave_(d);
  });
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
  if (AX_PROPS.getProperty('LEGACY_KEY') === null && AX_PROPS.getProperty('LEGACY_OFF') !== 'true') AX_PROPS.setProperty('LEGACY_KEY', KEY);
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
  fam_items: ['id', 'type', 'owner', 'updated', 'deleted', 'data'] };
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
  if (!(s.exp > Date.now())) throw new Error('signed_out');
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
function axRevokeOne_(me, req) { const sid = String(req.sid || ''); axRevoke_(function (s) { return String(s.sid) === sid && axSubEq_(s.sub, me.sub); }); return { ok: true }; }

// ---------- routing ----------
const AX_OPEN = { auth_google: 1, auth_code: 1, pair_claim: 1, hello: 1 };
const AX_OWNER_ONLY = { ping: 1, calendars: 1, events: 1, create: 1, load: 1, save: 1, legacy_off: 1 };
function axRoute_(req, e) {
  if (req.op === 'hello') return { ok: true, configured: !!axClientId_(), clientId: axClientId_(), legacy: axLegacyOpen_() };   // the client ID is public by design
  if (req.op === 'auth_google') return axAuthGoogle_(req);
  if (req.op === 'auth_code') return axAuthCode_(req);
  if (req.op === 'pair_claim') return axPairClaim_(req);
  const me = axCheckSession_(req.s);
  if (AX_OWNER_ONLY[req.op] && !me.owner) throw new Error('owner_only');
  if ((req.op === 'transcribe' || req.op === 'summarize' || req.op === 'vision') && me.minor && !axSettings_().allow_minor_ai) throw new Error('minor_ai_off');
  switch (req.op) {
    case 'me': return { me: axPublicMe_(me) };
    case 'keys_put': return axKeysPut_(me, req);
    case 'docs_put': return axDocsPut_(me, req);
    case 'docs_since': return axDocsSince_(me, req);
    case 'blob_put': return axBlobPut_(me, req);
    case 'blob_get': return axBlobGet_(me, req);
    case 'blob_del': return axBlobDel_(me, req);
    case 'pair_create': return axPairCreate_(me);
    case 'sessions': return axSessions_(me);
    case 'session_revoke': return axRevokeOne_(me, req);
    case 'signout': axRevoke_(function (s) { return String(s.sid) === me.sid; }); return { ok: true };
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
    case 'legacy_off': AX_PROPS.deleteProperty('LEGACY_KEY'); AX_PROPS.setProperty('LEGACY_OFF', 'true'); return { ok: true };
    default: return axLegacyOps_(req, me);
  }
}
// The old key keeps working (even before setupAxis has run) until the owner turns it off.
function axLegacyKey_() { return AX_PROPS.getProperty('LEGACY_OFF') === 'true' ? null : (AX_PROPS.getProperty('LEGACY_KEY') || KEY); }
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
      d.id = String(r.o.id); d.owner = old.owner; d.updated = now; return { ok: true, event: d };
    }
    const d = axEvClean_(me, e); d.created = now; d.by = axK_(me.sub);
    if (d.vis === 'shared') { d.rsvp = {}; d.rsvp[axK_(me.sub)] = 'yes'; }
    const id = 'ev_' + Utilities.getUuid().replace(/-/g, '').slice(0, 20);
    axAdd_('fam_events', { id: id, owner: axK_(me.sub), updated: now, deleted: false, data: JSON.stringify(d) });
    d.id = id; d.owner = axK_(me.sub); d.updated = now; return { ok: true, event: d };
  });
}
function axFamEventDel_(me, req) {
  return axLocked_(function () {
    const r = axEvRows_().filter(function (x) { return String(x.o.id) === String(req.id || ''); })[0];
    if (!r) return { ok: true };
    const old = axEvParse_(r);
    if (!axSubEq_(old.owner, me.sub) && (old.lock || !(me.admin && old.vis === 'shared'))) throw new Error('not_allowed');
    r.o.deleted = true; r.o.updated = Date.now(); r.o.data = '{}'; axSet_('fam_events', r.row, r.o); return { ok: true };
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
const AX_IT_TYPES = { chore: 1, done: 1, pay: 1, shoplist: 1, shop: 1, note: 1, goal: 1 };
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
    return { text: axStr2_(e.text, 1000), pinned: !!e.pinned && !!me.admin, until: until, seen: (old && old.seen) || [] };
  }
  if (type === 'goal') {
    const kind = ({ goal: 1, project: 1, trip: 1 })[e.kind] ? String(e.kind) : 'goal';
    const steps = (Array.isArray(e.steps) ? e.steps : []).slice(0, 100).map(function (x) { return { id: axStr2_(x.id, 24) || Utilities.getUuid().slice(0, 8), t: axStr2_(x.t, 200), done: !!x.done, who: x.who && inFam(x.who) ? axK_(x.who) : '' }; }).filter(function (x) { return x.t; });
    return { title: axStr2_(e.title, 120) || 'Untitled', kind: kind, who: people(e.who, 12), start: AX_DAY.test(String(e.start || '')) ? String(e.start) : '', end: AX_DAY.test(String(e.end || '')) ? String(e.end) : '', notes: axStr2_(e.notes, 2000), steps: steps };
  }
  throw new Error('bad_type');
}
function axFamItemPut_(me, req) {
  const e = req.item || {}, type = String(e.type || '');
  if (!({ chore: 1, shoplist: 1, shop: 1, note: 1, goal: 1 })[type]) throw new Error('bad_type');
  if (type === 'chore' && !me.admin) throw new Error('not_admin');
  if (type === 'note' && !axStr2_(e.text, 10)) throw new Error('empty');
  return axLocked_(function () {
    if (e.id) {
      const r = axItFind_(e.id, type); if (!r) throw new Error('not_found');
      const old = axItParse_(r), mine = axSubEq_(old.owner, me.sub);
      if (type !== 'shop' && !mine && !me.admin) throw new Error('not_allowed');        // anyone may tick or edit a shopping item
      const d = axItClean_(me, type, e, old); d.id = old.id; d.type = type; d.owner = old.owner; d.created = old.created; d.by = old.by;
      return { ok: true, item: axItSave_(r, d) };
    }
    const d = axItClean_(me, type, e, null); d.created = Date.now(); d.by = axK_(me.sub);
    return { ok: true, item: axItAdd_(type, me, d) };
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
    d.created = Date.now(); return { ok: true, item: axItAdd_('done', me, d) };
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