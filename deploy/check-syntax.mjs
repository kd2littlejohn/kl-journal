// Syntax checks: the backend with the same rules as the Apps Script editor (no newer syntax like 1n or ?.),
// the app's main script and the service worker.
import fs from 'node:fs'; import { execFileSync } from 'node:child_process'; import os from 'node:os'; import path from 'node:path';
import * as acorn from 'acorn';
const root = new URL('..', import.meta.url).pathname;
acorn.parse(fs.readFileSync(root + 'backend/Code.gs', 'utf8'), { ecmaVersion: 2019 });
JSON.parse(fs.readFileSync(root + 'backend/appsscript.json', 'utf8'));
const html = fs.readFileSync(root + 'index.html', 'utf8'), scripts = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'axis-')); scripts.forEach((s, i) => { const f = path.join(tmp, 's' + i + '.js'); fs.writeFileSync(f, s); execFileSync(process.execPath, ['--check', f]); });
execFileSync(process.execPath, ['--check', root + 'sw.js']);
console.log('Syntax OK: backend (Apps Script rules), ' + scripts.length + ' app scripts, service worker.');
