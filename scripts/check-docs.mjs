// Check the documentation reachable from the repository landing page. This
// works in a clean source archive too, without Git or a network connection.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLibrary } from '../research-core/workspace/case-library.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => readFileSync(resolve(root, file), 'utf8');
const { version, scripts } = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const { entries } = readLibrary();
const pages = new Set(['README.md']);
let links = 0;

assert.equal(version, lock.version);
assert.equal(version, lock.packages[''].version);
assert.equal(version, JSON.parse(read('reports/verification.json')).version);
assert.ok(read('CHANGELOG.md').includes('## ' + version + ' '), 'Версия в CHANGELOG.md');
assert.ok(read('README.md').includes('Версия ' + version), 'Версия в README.md');

// The inline links and ATX headings used in this repository have simple,
// unique anchors. Ignore example code and external destination availability.
function anchors(file) {
  return [...read(file).matchAll(/^#{1,6}\s+(.+)$/gm)].map(([, heading]) =>
    heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-'));
}

function checkDemo(url, source) {
  const key = url.searchParams.get('case');
  if (!key) return;
  const entry = entries.find(item => item.key === key);
  assert.ok(entry, source);
  if (!url.hash.startsWith('#ask/')) return;
  const id = url.hash.slice('#ask/'.length);
  assert.ok(entry.corpus.claims?.some(item => item.id === id), source);
}

for (const file of pages) {
  const text = read(file);
  for (const [, name] of text.matchAll(/\bnpm run ([\w:-]+)/g)) {
    assert.ok(Object.hasOwn(scripts, name), file + ' · npm run ' + name);
  }
  for (const [, name] of text.matchAll(/Researcher-([\d.]+)-mac-arm64\.zip/g)) {
    assert.equal(name, version, file);
  }
  const prose = text.replace(/^```[^]*?^```\s*$/gm, '').replace(/`[^`\n]*`/g, '');
  for (const [, raw] of prose.matchAll(/\]\((<[^>]+>|[^)\s]+)\)/g)) {
    const href = raw.replace(/^<|>$/g, '');
    const source = file + ' → ' + href;
    if (/^https?:\/\//.test(href)) {
      const url = new URL(href);
      if (url.origin === 'http://127.0.0.1:4173' || url.href.startsWith('https://kirponomarev.github.io/researcher/')) {
        checkDemo(url, source);
      }
      continue;
    }
    const [path, anchor] = href.split('#');
    const target = path ? relative(root, resolve(root, dirname(file), decodeURIComponent(path))) : file;
    assert.ok(!target.startsWith('..') && existsSync(resolve(root, target)), source);
    if (target.endsWith('.md')) {
      pages.add(target);
      if (anchor) assert.ok(anchors(target).includes(decodeURIComponent(anchor)), source);
    }
    links++;
  }
}
console.log('Документация · страниц ' + pages.size + ', локальных ссылок ' + links + ', версия ' + version);
