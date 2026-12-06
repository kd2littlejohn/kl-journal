// Serves the real Code.gs (on the Apps Script stand-in) on :8788 for browser tests, plus test controls.
const http = require('http'), path = require('path'), { load } = require('../gas_mock');
const env = load(process.env.CODE || path.join(__dirname, '..', '..', 'backend', 'Code.gs'), { owner: 'kevin@example.com', now: Date.now(), props: { GOOGLE_CLIENT_ID: 'test.apps.googleusercontent.com' } });
env.ctx.setupAxis();
const M = { kevin: ['109876543210987654321', 'kevin@example.com', 'Kevin', true, false], dana: ['108765432109876543210', 'dana@example.com', 'Dana', true, false], mia: ['107654321098765432109', 'mia@example.com', 'Mia', false, true] };
Object.values(M).forEach(([sub, email, name, admin, minor]) => env.ctx.axAdd_('members', { sub, email, name, color: '#bda16b', role: minor ? 'child' : 'adult', admin, minor, status: 'active', joined: Date.now() }));
const send = (res, type, body) => { res.writeHead(200, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*' }); res.end(body); };
http.createServer((req, res) => {
  let body = ''; req.on('data', c => body += c); req.on('end', () => {
    try {
      const u = new URL(req.url, 'http://x');
      if (u.pathname === '/__pair') { const who = u.searchParams.get('who'), code = String(100000 + Math.floor(Math.random() * 900000)); env.cache['ax_pair_' + code] = { v: M[who][0], exp: env.clock.now + 3e5 }; return send(res, 'application/json', JSON.stringify({ code })); }
      if (u.pathname === '/__tick') { if (u.searchParams.get('adv')) env.clock.now += Number(u.searchParams.get('adv')); env.ctx.pushTick(); return send(res, 'application/json', '{"ok":true}'); }
      if (u.pathname === '/__state') return send(res, 'application/json', JSON.stringify({ notifs: env.rows('notifs'), devices: env.rows('pdevices'), items: env.rows('fam_items'), pushes: env.pushes.map(p => p.url), mails: env.mails, calendar: (env.calEvents || []).filter(e => !e.deleted), famEvents: env.rows('fam_events').map(r => Object.assign({}, r, JSON.parse(r.data || '{}'))), store: JSON.stringify(Object.keys(env.sheets).map(k => env.sheets[k].data)) }));
      if (u.pathname === '/__session') { const who = u.searchParams.get('who'); return send(res, 'application/json', JSON.stringify({ s: env.ctx.axNewSession_(M[who][0], 'test') })); }
      env.clock.now = Math.max(env.clock.now, Date.now());
      const out = env.ctx.doPost({ postData: { contents: body, type: 'text/plain' }, parameter: {} });
      send(res, 'application/json', out.text);
    } catch (e) { res.writeHead(500); res.end(String(e.stack || e)); }
  });
}).listen(8788, () => console.log('axis fake backend :8788'));
