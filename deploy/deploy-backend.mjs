#!/usr/bin/env node
// AXIS backend release: pushes backend/ to the EXISTING Apps Script project, creates a version, moves the EXISTING
// web-app deployment to it (same deployment ID, same URL), then checks the live web app reports this exact build
// with its database migrations complete. If that check fails, the deployment and the project's code are put back.
//
// Uses the Apps Script API directly (the same calls clasp makes), so the only dependency is Node 20+.
//
//   node deploy/deploy-backend.mjs deploy            release the current commit
//   node deploy/deploy-backend.mjs rollback [N]      move production back to version N (default: the previous release)
//   node deploy/deploy-backend.mjs status            show what production is running
//
// Environment (GitHub Actions secrets): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, AXIS_DEPLOYMENT_ID
// Optional: AXIS_SCRIPT_ID (defaults to deploy/axis.json), ALLOW_NEW_SCOPES=1, and endpoint overrides used by tests.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'deploy', 'axis.json'), 'utf8'));
const E = process.env;
const TOKEN_URL = E.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const API = (E.SCRIPT_API || 'https://script.googleapis.com/v1').replace(/\/$/, '');
const SCRIPT_ID = E.AXIS_SCRIPT_ID || CFG.scriptId;
const DEP_ID = E.AXIS_DEPLOYMENT_ID || '';
const EXEC_URL = E.AXIS_EXEC_URL || ('https://script.google.com/macros/s/' + DEP_ID + '/exec');
const SHA = (E.GITHUB_SHA || 'local').slice(0, 40);
const VERSION = (E.RELEASE_VERSION || fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8')).trim();
const WAIT = Number(E.VERIFY_WAIT_MS || 8000), TRIES = Number(E.VERIFY_TRIES || 10);

const log = m => console.log(m);
const fail = (m, code) => { console.error('::error::' + m); process.exit(code || 1); };
const out = (k, v) => { if (E.GITHUB_OUTPUT) fs.appendFileSync(E.GITHUB_OUTPUT, k + '=' + v + '\n'); };
const summary = m => { if (E.GITHUB_STEP_SUMMARY) fs.appendFileSync(E.GITHUB_STEP_SUMMARY, m + '\n'); log(m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function accessToken() {
  for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN', 'AXIS_DEPLOYMENT_ID'])
    if (!E[k]) fail('Missing ' + k + '. Backend deployment needs the one-time setup in DEPLOYMENT.md.', 3);
  const r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: E.GOOGLE_CLIENT_ID, client_secret: E.GOOGLE_CLIENT_SECRET, refresh_token: E.GOOGLE_REFRESH_TOKEN, grant_type: 'refresh_token' }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) fail('Google refused the deployment credential (' + (j.error || r.status) + '). If it was revoked or expired, redo step 4 of DEPLOYMENT.md.', 4);
  if (E.GITHUB_ACTIONS) log('::add-mask::' + j.access_token);
  return j.access_token;
}
async function api(tok, method, p, body) {
  const r = await fetch(API + p, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (j.error && j.error.message) || ('HTTP ' + r.status);
    if (/Apps Script API.*(not been used|disabled)|User has not enabled the Apps Script API/i.test(msg)) fail('The Apps Script API is off. Turn it on at script.google.com/home/usersettings (DEPLOYMENT.md, one-time setup step 2).', 5);
    throw new Error(method + ' ' + p + ': ' + msg);
  }
  return j;
}
function backendFiles() {
  const manifest = fs.readFileSync(path.join(ROOT, 'backend', 'appsscript.json'), 'utf8');
  let code = fs.readFileSync(path.join(ROOT, 'backend', 'Code.gs'), 'utf8');
  const stamp = "const AX_BUILD = { version: " + JSON.stringify(VERSION) + ", commit: " + JSON.stringify(SHA) + ", time: " + Date.now() + ", api: ";
  if (!/const AX_BUILD = \{ version: '[^']*', commit: '[^']*', time: \d+, api: /.test(code)) fail('backend/Code.gs is missing the AX_BUILD line the release stamps.');
  code = code.replace(/const AX_BUILD = \{ version: '[^']*', commit: '[^']*', time: \d+, api: /, stamp);
  return [{ name: 'appsscript', type: 'JSON', source: manifest }, { name: 'Code', type: 'SERVER_JS', source: code }];
}
const scopesOf = files => { const m = files.find(f => f.name === 'appsscript'); try { return JSON.parse(m.source).oauthScopes || null; } catch (e) { return null; } };
async function hello() {
  const r = await fetch(EXEC_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ op: 'hello' }), redirect: 'follow' });
  const t = await r.text();
  try { return JSON.parse(t); } catch (e) { return { error: 'not_json', status: r.status, body: t.slice(0, 160).replace(/\s+/g, ' ') }; }
}
async function verify(wantCommit) {
  let last = null;
  for (let i = 0; i < TRIES; i++) {
    last = await hello().catch(e => ({ error: String(e) }));
    const b = last && last.build;
    if (!wantCommit && last && !last.error) return { ok: true, h: last };   // any healthy answer (older releases have no build info)
    if (b && b.commit === wantCommit && last.schema === last.schemaLatest && !last.migrationError) return { ok: true, h: last };
    if (b && b.commit === wantCommit && last.migrationError) return { ok: false, h: last, why: 'database migration failed' };
    await sleep(WAIT);
  }
  if (last && /Authorization is required|needs your permission/i.test(last.body || '')) return { ok: false, h: last, why: 'the web app needs the owner to approve its Google permissions again (open the Apps Script editor, run setupAxis, approve; DEPLOYMENT.md › "Changes that need the owner")' };
  return { ok: false, h: last, why: last && last.error ? 'the web app did not answer correctly (' + last.error + (last.body ? ': ' + last.body : '') + ')' : 'the web app is not running this build yet' };
}
async function restore(tok, version, files, why) {
  log('Restoring production to version ' + version + ' (' + why + ')');
  await api(tok, 'PUT', '/projects/' + SCRIPT_ID + '/deployments/' + DEP_ID, { deploymentConfig: { scriptId: SCRIPT_ID, versionNumber: version, manifestFileName: 'appsscript', description: 'AXIS rollback to v' + version } });
  if (files) await api(tok, 'PUT', '/projects/' + SCRIPT_ID + '/content', { files });   // timers run the project's current code, so it goes back too
}

async function deploy() {
  const tok = await accessToken();
  const dep = await api(tok, 'GET', '/projects/' + SCRIPT_ID + '/deployments/' + DEP_ID);
  const prev = dep.deploymentConfig && dep.deploymentConfig.versionNumber;
  if (!prev) fail('Deployment ' + DEP_ID + ' is the editor test deployment (no version). Use the production web-app deployment ID.');
  const prevContent = await api(tok, 'GET', '/projects/' + SCRIPT_ID + '/content?versionNumber=' + prev);
  const prevFiles = (prevContent.files || []).map(f => ({ name: f.name, type: f.type, source: f.source }));
  const files = backendFiles();
  // The hand-pasted backend (before automation) kept the old shared key in its code. The repo copy has none, so the
  // first automated release carries that value over from Google's own copy (it never passes through GitHub), and
  // migration 5 then moves it into Script Properties. Releases made by this pipeline don't carry anything.
  const prevCode = (prevFiles.find(f => f.name === 'Code') || {}).source || '';
  const oldKey = (prevCode.match(/^const KEY = '([^']+)';/m) || [])[1];
  const handMade = !/const AX_BUILD = \{ version: "[^"]*", commit: "[0-9a-f]{7,}"/.test(prevCode);
  if (oldKey && handMade) {
    console.log('::add-mask::' + oldKey);
    const c = files.find(f => f.name === 'Code');
    if (/^const KEY = '';/m.test(c.source)) { c.source = c.source.replace(/^const KEY = '';/m, () => "const KEY = '" + oldKey + "';"); log('Carrying the old shared key over from the current Google copy (moved into Script Properties by migration 5).'); }
  }
  // A change that needs a new Google permission can't be granted by a robot: stop and say so.
  const was = scopesOf(prevFiles), now = scopesOf(files) || [];
  const added = was ? now.filter(s => was.indexOf(s) < 0) : [];
  if (added.length && E.ALLOW_NEW_SCOPES !== '1') fail('This release needs new Google permissions (' + added.join(', ') + '). The owner must approve them once in the Apps Script editor (DEPLOYMENT.md › "Changes that need the owner"), then re-run with "allow new permissions".', 6);
  log('Production is on version ' + prev + '. Releasing ' + VERSION + ' (' + SHA.slice(0, 7) + ')…');
  await api(tok, 'PUT', '/projects/' + SCRIPT_ID + '/content', { files });
  const ver = await api(tok, 'POST', '/projects/' + SCRIPT_ID + '/versions', { description: 'AXIS ' + VERSION + ' (' + SHA.slice(0, 7) + ')' });
  const vn = ver.versionNumber;
  await api(tok, 'PUT', '/projects/' + SCRIPT_ID + '/deployments/' + DEP_ID, { deploymentConfig: { scriptId: SCRIPT_ID, versionNumber: vn, manifestFileName: 'appsscript', description: 'AXIS ' + VERSION + ' (' + SHA.slice(0, 7) + ')' } });
  log('Deployment ' + DEP_ID.slice(0, 10) + '… now points to version ' + vn + '. Checking the live web app…');
  const v = await verify(SHA);
  out('previous', prev); out('version', vn);
  if (!v.ok) {
    await restore(tok, prev, prevFiles, v.why);
    const back = await verify(null);
    summary('### ❌ Backend release stopped\n' + v.why + '. Production was restored to version ' + prev + (back.ok ? ' and is answering normally.' : ' — but it is not answering normally; check the Apps Script project.'));
    process.exit(1);
  }
  summary('### ✅ Backend released\nVersion ' + vn + ' (was ' + prev + ') · build ' + VERSION + ' ' + SHA.slice(0, 7) + ' · database schema ' + v.h.schema + ' · same web-app URL');
}
async function rollback(target) {
  const tok = await accessToken();
  const dep = await api(tok, 'GET', '/projects/' + SCRIPT_ID + '/deployments/' + DEP_ID);
  const cur = dep.deploymentConfig && dep.deploymentConfig.versionNumber;
  let to = Number(target) || 0;
  if (!to) {   // the release before the current one
    const vs = await api(tok, 'GET', '/projects/' + SCRIPT_ID + '/versions?pageSize=50');
    const list = (vs.versions || []).map(v => v.versionNumber).filter(n => n < cur).sort((a, b) => b - a);
    to = list[0]; if (!to) fail('No earlier version to go back to.');
  }
  const content = await api(tok, 'GET', '/projects/' + SCRIPT_ID + '/content?versionNumber=' + to);
  await restore(tok, to, (content.files || []).map(f => ({ name: f.name, type: f.type, source: f.source })), 'requested rollback');
  const v = await verify(null);
  summary((v.ok ? '### ↩️ Backend rolled back' : '### ⚠️ Rolled back, but the web app is not answering normally') + '\nProduction now runs version ' + to + ' (was ' + cur + '). Database changes are never reversed automatically.');
  if (!v.ok) process.exit(1);
}
async function status() {
  const tok = await accessToken();
  const dep = await api(tok, 'GET', '/projects/' + SCRIPT_ID + '/deployments/' + DEP_ID);
  const h = await hello();
  summary('Production deployment version: ' + (dep.deploymentConfig && dep.deploymentConfig.versionNumber) + '\nLive build: ' + JSON.stringify(h.build || h) + '\nSchema: ' + h.schema + '/' + h.schemaLatest);
}

const cmd = process.argv[2];
(cmd === 'deploy' ? deploy() : cmd === 'rollback' ? rollback(process.argv[3]) : cmd === 'status' ? status() : Promise.reject(new Error('usage: deploy | rollback [version] | status')))
  .catch(e => fail(String(e && e.message || e)));
