// In-memory stand-in for the Google Apps Script services AXIS's Code.gs uses, with a controllable clock.
// Sheets behaves like the real thing in the ways that matter: numeric-looking text turns into numbers,
// "TRUE"/"FALSE" into booleans, and cells are capped at 50,000 characters.
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');

function load(file, opts) {
  opts = opts || {};
  const clock = { now: opts.now || Date.UTC(2026, 11, 1, 14, 0) };   // 2026-12-01 09:00 New York
  const RealDate = Date;
  class FakeDate extends RealDate { constructor(...a) { if (a.length === 0) super(clock.now); else super(...a); } static now() { return clock.now; } }
  const TZ = 'America/New_York';
  const props = Object.assign({}, opts.props || {}), cache = {}, sheets = {}, folders = {}, triggers = [], mails = [], pushes = [], files = [];
  let mailOk = opts.mail !== false;
  let pushCode = 201;
  const coerce = v => { if (typeof v === 'string') { if (/^-?\d+(\.\d+)?$/.test(v) && v.length < 40) return Number(v); if (v === 'TRUE') return true; if (v === 'FALSE') return false; if (v.length > 50000) throw new Error('Cell too large'); } return v; };
  function sheet(name) {
    const data = [];
    const sh = { name, data,
      appendRow: row => { data.push(row.map(coerce)); },
      getDataRange: () => ({ getValues: () => data.map(r => r.slice()) }),
      getLastRow: () => data.length,
      getRange: (r, c, nr, nc) => ({
        setValues: vals => vals.forEach((row, i) => { data[r - 1 + i] = data[r - 1 + i] || []; row.forEach((v, j) => { data[r - 1 + i][c - 1 + j] = coerce(v); }); }),
        getValues: () => { const o = []; for (let i = 0; i < (nr || 1); i++) { const row = data[r - 1 + i] || []; const x = []; for (let j = 0; j < (nc || 1); j++) x.push(row[c - 1 + j] === undefined ? '' : row[c - 1 + j]); o.push(x); } return o; },
        clearContent: () => { for (let i = 0; i < nr; i++) { const row = data[r - 1 + i]; if (row) for (let j = 0; j < nc; j++) row[c - 1 + j] = ''; } }
      }),
      deleteRow: r => { data.splice(r - 1, 1); },
      deleteRows: (r, n) => { data.splice(r - 1, n); }
    };
    return sh;
  }
  const ss = { getId: () => 'SS', getUrl: () => 'sheet://SS', getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = sheet(n)) };
  // timezone helpers
  function parts(t) {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
    const o = {}; f.formatToParts(new RealDate(t)).forEach(p => { o[p.type] = p.value; }); return o;
  }
  const DOWS = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  function formatDate(d, tz, fmt) {
    const p = parts(d.getTime());
    if (fmt === 'yyyy-MM-dd HH:mm u') return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} ${DOWS[p.weekday]}`;
    if (fmt === 'yyyy-MM-dd') return `${p.year}-${p.month}-${p.day}`;
    if (fmt === 'yyyy-MM-dd HH:mm') return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
    if (fmt === 'EEE, MMM d') return new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' }).format(d);
    throw new Error('fmt ' + fmt);
  }
  function parseDate(str, tz, fmt) {
    const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(str); if (!m) throw new Error('parse ' + str);
    let guess = RealDate.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    for (let i = 0; i < 3; i++) { const p = parts(guess); const asUtc = RealDate.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute); guess += RealDate.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - asUtc; }
    return new FakeDate(guess);
  }
  const toBuf = v => Buffer.isBuffer(v) ? v : Array.isArray(v) ? Buffer.from(v.map(x => x & 255)) : Buffer.from(String(v), 'utf8');
  const signed = buf => Array.from(buf).map(b => b > 127 ? b - 256 : b);
  // Google Calendar stand-in: events with ids, titles, times and descriptions, searchable like CalendarApp
  const calEvents = []; let calSeq = 0;
  const evApi = e => ({ getId: () => e.id, getTitle: () => e.title, getDescription: () => e.desc, getStartTime: () => new FakeDate(e.start), getEndTime: () => new FakeDate(e.end),
    setTitle: t => { e.title = t; }, setDescription: d => { e.desc = d; }, setTime: (a, b) => { e.start = a.getTime(); e.end = b.getTime(); }, deleteEvent: () => { e.deleted = true; },
    isAllDayEvent: () => false, getLocation: () => '', getMyStatus: () => null, getGuestList: () => [], setTransparency: () => {} });
  const calObj = id => ({ getId: () => id, getName: () => id,
    createEvent: (title, a, b, o) => { const e = { id: 'gev' + (++calSeq), cal: id, title, start: a.getTime(), end: b.getTime(), desc: (o && o.description) || '' }; calEvents.push(e); return evApi(e); },
    createAllDayEvent: (title, d, o) => { const e = { id: 'gev' + (++calSeq), cal: id, title, start: d.getTime(), end: d.getTime() + 86400000, desc: (o && o.description) || '', all: true }; calEvents.push(e); return evApi(e); },
    getEventById: eid => { const e = calEvents.find(x => x.id === eid && x.cal === id && !x.deleted); return e ? evApi(e) : null; },
    getEvents: (a, b, o) => calEvents.filter(e => e.cal === id && !e.deleted && e.start < b.getTime() && e.end > a.getTime() && (!o || !o.search || (e.title + ' ' + e.desc).includes(o.search))).map(evApi) });
  const calApp = { getDefaultCalendar: () => calObj('primary'), getCalendarById: id => (id === 'primary' || /@/.test(id) ? calObj(id) : null), getAllCalendars: () => [calObj('primary')],
    EventTransparency: { TRANSPARENT: 't' }, GuestStatus: { NO: 'no' } };
  const ctx = {
    Date: FakeDate, Math, JSON, Number, String, Object, Array, RegExp, Error, BigInt, Boolean, isFinite, encodeURIComponent, decodeURIComponent, parseInt, isNaN,
    console: { log: () => {}, error: opts.verbose ? console.error : () => {} },
    Logger: { log: () => {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => k in props ? props[k] : null, setProperty: (k, v) => { if (String(v).length > 9216) throw new Error('Property value too large (9 KB limit)'); props[k] = String(v); }, deleteProperty: k => { delete props[k]; } }) },
    CacheService: { getScriptCache: () => ({ get: k => { const v = cache[k]; return v && v.exp > clock.now ? v.v : null; }, put: (k, v, s) => { cache[k] = { v: String(v), exp: clock.now + (s || 600) * 1000 }; }, remove: k => { delete cache[k]; } }) },
    LockService: { getScriptLock: () => ({ waitLock: () => {}, tryLock: () => true, releaseLock: () => {} }) },
    Session: { getScriptTimeZone: () => TZ, getEffectiveUser: () => ({ getEmail: () => opts.owner || 'kevin@example.com' }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(), DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, v) => signed(crypto.createHash('sha256').update(toBuf(v)).digest()),
      computeHmacSha256Signature: (v, k) => signed(crypto.createHmac('sha256', toBuf(k)).update(toBuf(v)).digest()),
      base64EncodeWebSafe: v => toBuf(v).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      base64Decode: s => signed(Buffer.from(s, 'base64')),
      newBlob: v => ({ getBytes: () => signed(toBuf(v)), getDataAsString: () => toBuf(v).toString('utf8') }),
      formatDate, parseDate, sleep: () => {}
    },
    SpreadsheetApp: { create: () => ss, openById: () => ss },
    DriveApp: {
      createFolder: n => { const id = 'F' + Object.keys(folders).length; const it = a => { let i = 0; return { hasNext: () => i < a.length, next: () => a[i++] }; };
        folders[id] = { getId: () => id, getFilesByName: n2 => it(files.filter(f => f.folder === id && !f.trashed && f.name === n2).map(fileApi)), getFiles: () => it(files.filter(f => f.folder === id && !f.trashed).map(fileApi)),
          createFile: (name, content) => { files.push({ name, content, folder: id, trashed: false }); return fileApi(files[files.length - 1]); } }; return folders[id]; },
      getFolderById: id => { if (!folders[id]) throw new Error('nf'); return folders[id]; },
      getFileById: id => ({ makeCopy: (name, folder) => { files.push({ name, content: 'copy of ' + id, folder: folder.getId(), trashed: false }); return fileApi(files[files.length - 1]); } })
    },
    UrlFetchApp: { fetch: (url, o) => { pushes.push({ url, o, at: clock.now }); return { getResponseCode: () => pushCode, getContentText: () => '' }; } },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ text: s, setMimeType() { return this; } }) },
    HtmlService: { createHtmlOutput: h => ({ html: h, setTitle() { return this; } }) },
    MailApp: { getRemainingDailyQuota: () => { if (!mailOk) throw new Error('You do not have permission to call MailApp.getRemainingDailyQuota'); return 100; }, sendEmail: (to, subject, body) => { if (!mailOk) throw new Error('no permission'); mails.push({ to, subject, body }); } },
    CalendarApp: calApp,
    ScriptApp: { getProjectTriggers: () => triggers, newTrigger: h => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => triggers.push({ getHandlerFunction: () => h }) }) }) }) }
  };
  function fileApi(f) { return { getName: () => f.name, setTrashed: v => { f.trashed = !!v; }, getId: () => 'D' + files.indexOf(f) }; }
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: path.basename(file) });
  const post = body => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body), type: 'text/plain' }, parameter: {} }).text);
  return { ctx, calEvents, props, cache, sheets, clock, mails, pushes, files, triggers, post, setPushCode: c => { pushCode = c; }, setMail: v => { mailOk = v; },
    rows: name => { const d = (sheets[name] || { data: [[]] }).data, h = d[0] || []; return d.slice(1).map(r => Object.fromEntries(h.map((k, i) => [k, r[i]]))); } };
}
module.exports = { load };
