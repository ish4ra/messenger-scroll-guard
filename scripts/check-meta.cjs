'use strict';
// Sanity checks run in CI before a release:
//   - the userscript header has every key Tampermonkey, Violentmonkey and
//     Greasy Fork need, with sane values
//   - @version, the VERSION constant, package.json and CHANGELOG agree
//   - update URLs point at this repository's raw file on main
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FILE = 'messenger-scroll-guard.user.js';
const RAW = `https://raw.githubusercontent.com/ish4ra/messenger-scroll-guard/main/${FILE}`;

const src = fs.readFileSync(path.join(ROOT, FILE), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');

const errors = [];
const fail = (msg) => errors.push(msg);

const block = src.match(/^\/\/ ==UserScript==\n([\s\S]*?)\n\/\/ ==\/UserScript==/);
if (!block) {
  console.error('No // ==UserScript== block at the top of the file.');
  process.exit(1);
}

const meta = {};
for (const line of block[1].split('\n')) {
  const m = line.match(/^\/\/ @(\S+)(?:\s+(.*))?$/);
  if (!m) {
    fail(`Malformed header line: ${line}`);
    continue;
  }
  (meta[m[1]] = meta[m[1]] || []).push((m[2] || '').trim());
}
const one = (k) => (meta[k] ? meta[k][0] : undefined);

for (const key of ['name', 'namespace', 'version', 'description', 'author', 'license', 'match', 'grant', 'run-at', 'updateURL', 'downloadURL', 'homepageURL', 'supportURL']) {
  if (!meta[key]) fail(`Missing @${key}`);
}

const version = one('version');
if (version && !/^\d+\.\d+\.\d+$/.test(version)) fail(`@version "${version}" is not semver (x.y.z)`);

const constant = (src.match(/const VERSION = '([^']+)'/) || [])[1];
if (constant !== version) fail(`VERSION constant (${constant}) != @version (${version})`);
if (pkg.version !== version) fail(`package.json version (${pkg.version}) != @version (${version})`);
if (!changelog.includes(`## [${version}]`)) fail(`CHANGELOG.md has no "## [${version}]" section`);

if (one('updateURL') !== RAW) fail(`@updateURL should be ${RAW}`);
if (one('downloadURL') !== RAW) fail(`@downloadURL should be ${RAW}`);
if (one('license') !== 'MIT') fail('@license should be MIT (matches LICENSE)');
if (one('grant') !== 'none') fail('@grant must stay "none": the guard must run in the page context to wrap scroll APIs');
if (one('run-at') !== 'document-start') fail('@run-at must be document-start: hooks must be installed before Messenger loads');
if ((one('description') || '').length > 500) fail('@description is too long for Greasy Fork');

const matches = meta.match || [];
for (const m of matches) {
  if (!/^https:\/\/([a-z0-9-]+\.)*(facebook|messenger)\.com\/\*$/.test(m)) fail(`Unexpected @match: ${m}`);
}
for (const needed of ['https://www.facebook.com/*', 'https://www.messenger.com/*']) {
  if (!matches.includes(needed)) fail(`Missing @match ${needed}`);
}

// Greasy Fork rejects minified/obfuscated code and remote code loading.
if (/@require\b/.test(block[1])) fail('@require is not used by this project; keep the script self-contained');
if (/\beval\s*\(|new Function\s*\(/.test(src)) fail('eval/new Function found');

if (errors.length) {
  console.error('Userscript metadata check failed:\n  - ' + errors.join('\n  - '));
  process.exit(1);
}
console.log(`Userscript metadata OK (v${version}, ${matches.length} @match rules).`);
