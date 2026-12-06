// Runs deploy/deploy-backend.mjs against a stand-in for Google's token, Apps Script API and the live web app.
// The "live web app" runs whatever code the deployment points to, on the Apps Script stand-in.
const test = require('node:test'), assert = require('node:assert/strict'), http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
const { load } = require('../gas_mock');
const ROOT = path.join(__dirname, '..', '..');

function fakeGoogle(opts) {
  opts = opts || {};
  const v59 = fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'Code.v59.gs'), 'utf8');
  const st = { versions: { 7: [{ name: 'appsscript', type: 'JSON', source: JSON.stringify({ timeZone: 'America/New_York', runtimeVersion: 'V8', webapp: { executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' }, oauthScopes: opts.prevScopes }) }, { name: 'Code', type: 'SERVER_JS', source: v59 }] },
    head: null, deployed: 7, calls: [], envs: {} };
  st.head = st.versions[7];
  const live = () => { const v = st.deployed; if (!st.envs[v]) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gas-')), f = path.join(dir, 'Code.gs'); fs.writeFileSync(f, st.versions[v].find(x => x.name === 'Code').source); st.envs[v] = load(f, { props: opts.props || { GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com', SESSION_SECRET: 's', OWNER_EMAIL: 'k@x.com', LEGACY_KEY: 'k' } }); } return st.envs[v]; };
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      const u = new URL(req.url, 'http://x'), send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(typeof obj === 'string' ? obj : JSON.stringify(obj)); };
      st.calls.push(req.method + ' ' + u.pathname + u.search);
      if (u.pathname === '/token') { const p = new URLSearchParams(body); return p.get('refresh_token') === 'good-refresh' ? send(200, { access_token: 'ya29.AT', expires_in: 3599 }) : send(400, { error: 'invalid_grant' }); }
      if (u.pathname === '/exec') {
        if (opts.execBroken) return send(200, '<html>Authorization is required to perform that action.</html>');
        const out = live().ctx.doPost({ postData: { contents: body, type: 'text/plain' }, parameter: {} }); return send(200, out.text);
      }
      if (req.headers.authorization !== 'Bearer ya29.AT') return send(401, { error: { message: 'bad auth' } });
      if (opts.apiOff) return send(403, { error: { message: 'User has not enabled the Apps Script API. Enable it by visiting https://script.google.com/home/usersettings' } });
      const m = u.pathname.match(/^\/v1\/projects\/([^/]+)(\/.*)?$/); if (!m) return send(404, {});
      const rest = m[2] || '';
      if (rest === '/deployments/DEP123' && req.method === 'GET') return send(200, { deploymentId: 'DEP123', deploymentConfig: { versionNumber: st.deployed } });
      if (rest === '/deployments/DEP123' && req.method === 'PUT') { st.deployed = JSON.parse(body).deploymentConfig.versionNumber; return send(200, {}); }
      if (rest === '/content' && req.method === 'GET') { const v = Number(u.searchParams.get('versionNumber')); return send(200, { files: v ? st.versions[v] : st.head }); }
      if (rest === '/content' && req.method === 'PUT') { st.head = JSON.parse(body).files; return send(200, {}); }
      if (rest === '/versions' && req.method === 'POST') { const n = Math.max(...Object.keys(st.versions).map(Number)) + 1; st.versions[n] = st.head; return send(200, { versionNumber: n }); }
      if (rest.startsWith('/versions') && req.method === 'GET') return send(200, { versions: Object.keys(st.versions).map(n => ({ versionNumber: Number(n) })) });
      send(404, {});
    });
  });
  return new Promise(r => srv.listen(0, () => { st.port = srv.address().port; st.close = () => srv.close(); r(st); }));
}
function run(st, args, env) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(ROOT, 'deploy', 'deploy-backend.mjs')].concat(args), { env: Object.assign({ PATH: process.env.PATH,
      GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csec', GOOGLE_REFRESH_TOKEN: 'good-refresh', AXIS_DEPLOYMENT_ID: 'DEP123', GITHUB_SHA: 'abc1234def5678',
      GOOGLE_TOKEN_URL: 'http://127.0.0.1:' + st.port + '/token', SCRIPT_API: 'http://127.0.0.1:' + st.port + '/v1', AXIS_EXEC_URL: 'http://127.0.0.1:' + st.port + '/exec',
      VERIFY_WAIT_MS: '20', VERIFY_TRIES: '3' }, env || {}) });
    let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
    p.on('close', code => resolve({ code, out }));
  });
}

test('release: same deployment moved to a new version, live build verified, migrations done', async (t) => {
  const st = await fakeGoogle();
  t.after(() => { try { st.close(); } catch (e) {} });   // a failed assertion must fail the test, not leave the job hanging
  const r = await run(st, ['deploy']);
  assert.equal(r.code, 0, r.out);
  assert.equal(st.deployed, 8, 'existing deployment now on the new version');
  assert.ok(!st.calls.some(c => /POST .*\/deployments$/.test(c)), 'never creates a new deployment');
  const code = st.head.find(f => f.name === 'Code').source;
  const VER = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
  const API = (fs.readFileSync(path.join(ROOT, 'backend', 'Code.gs'), 'utf8').match(/const AX_BUILD = \{[^}]*api: (\d+) \};/) || [])[1];
  assert.match(code, new RegExp('const AX_BUILD = \\{ version: "' + VER + '", commit: "abc1234def5678", time: \\d+, api: ' + API + ' \\};'));
  const h = JSON.parse(st.envs[8].ctx.doPost({ postData: { contents: '{"op":"hello"}' }, parameter: {} }).text);
  assert.equal(h.schema, h.schemaLatest);
  assert.ok(!r.out.includes('ya29.AT') || r.out.includes('::add-mask::') === false, 'access token not printed');
  assert.ok(!r.out.includes('good-refresh') && !r.out.includes('csec'));
});

test('release that breaks the live web app: deployment AND project code put back', async () => {
  const st = await fakeGoogle({ execBroken: true });
  const before = st.head;
  const r = await run(st, ['deploy']);
  assert.equal(r.code, 1); assert.match(r.out, /Backend release stopped/); assert.match(r.out, /restored to version 7/);
  assert.equal(st.deployed, 7); assert.equal(st.head.find(f => f.name === 'Code').source, before.find(f => f.name === 'Code').source);
  st.close();
});

test('release needing a new Google permission stops before touching anything', async () => {
  const st = await fakeGoogle({ prevScopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  const r = await run(st, ['deploy']);
  assert.equal(r.code, 6); assert.match(r.out, /needs new Google permissions/);
  assert.equal(st.deployed, 7); assert.ok(!st.calls.some(c => c.startsWith('PUT')), 'nothing changed');
  const ok = await run(st, ['deploy'], { ALLOW_NEW_SCOPES: '1' }); assert.equal(ok.code, 0, ok.out);
  st.close();
});

test('missing credentials, revoked credential, API switched off: clear messages, nothing changed', async () => {
  const st = await fakeGoogle();
  assert.equal((await run(st, ['deploy'], { GOOGLE_REFRESH_TOKEN: '' })).code, 3);
  const bad = await run(st, ['deploy'], { GOOGLE_REFRESH_TOKEN: 'revoked' }); assert.equal(bad.code, 4); assert.match(bad.out, /refused the deployment credential/);
  st.close();
  const off = await fakeGoogle({ apiOff: true }); const r = await run(off, ['deploy']); assert.equal(r.code, 5); assert.match(r.out, /Apps Script API is off/); off.close();
});

test('rollback to the previous release (and to a chosen version)', async () => {
  const st = await fakeGoogle();
  await run(st, ['deploy']); await run(st, ['deploy'], { GITHUB_SHA: 'fff0000aaaa' });
  assert.equal(st.deployed, 9);
  const r = await run(st, ['rollback']); assert.equal(r.code, 0, r.out); assert.equal(st.deployed, 8);
  assert.match(st.head.find(f => f.name === 'Code').source, /abc1234def5678/, 'project code matches the restored version');
  await run(st, ['rollback', '7']); assert.equal(st.deployed, 7);
  st.close();
});

test('first automated release keeps the old shared key working (carried from Google, stored in Script Properties)', async () => {
  const st = await fakeGoogle({ props: { GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com', SESSION_SECRET: 's', OWNER_EMAIL: 'k@x.com' } });
  const r = await run(st, ['deploy']);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes('::add-mask::test-only-key'), 'masked in logs');
  assert.ok(!r.out.replace('::add-mask::test-only-key', '').includes('test-only-key'), 'never printed');
  assert.match(st.head.find(f => f.name === 'Code').source, /^const KEY = 'test-only-key';/m);
  assert.equal(st.envs[8].props.LEGACY_KEY, 'test-only-key', 'migration 5 stored it');
  const lk = JSON.parse(st.envs[8].ctx.doPost({ postData: { contents: JSON.stringify({ op: 'hello', key: 'test-only-key' }) }, parameter: {} }).text);
  assert.ok(lk && !lk.error, JSON.stringify(lk));
  // the next release was made by the pipeline, so nothing is carried any more
  const r2 = await run(st, ['deploy'], { GITHUB_SHA: 'fff9999aaa0000' });
  assert.equal(r2.code, 0, r2.out);
  assert.match(st.head.find(f => f.name === 'Code').source, /^const KEY = '';/m);
  st.close();
});
