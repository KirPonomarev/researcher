import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const shared = new Set(['engine','study','lineage','sensitivity','text-extraction','research-designs']
  .map(name => 'src/' + name + '.js'));

// Check the local import paths used by the unbundled ES modules, including
// lazy imports. A missing file in a packaged app can hide until its first use.
function modules(directory) {
  return readdirSync(new URL(directory + '/',root), { recursive:true })
    .filter(path => /\.m?js$/.test(path)).map(path => directory + '/' + path.replaceAll('\\','/'));
}
function imports(file) {
  const source = readFileSync(new URL(file,root),'utf8');
  return [...source.matchAll(/(?:\bfrom\s+|\bimport\s*(?:\(\s*)?)['"](\.[^'"]+\.m?js)['"]/g)]
    .map(match => posix.normalize(posix.join(posix.dirname(file),match[1])));
}

test('Ядро не зависит от команд запуска и экранов, общие вычисления не зависят от DOM', () => {
  for (const file of [...modules('research-core'),...shared]) {
    for (const dependency of imports(file)) {
      assert.ok(existsSync(fileURLToPath(new URL(dependency,root))),file + ' → ' + dependency);
      assert.ok(shared.has(dependency) || (!shared.has(file) && dependency.startsWith('research-core/')),
        file + ' → ' + dependency);
    }
    if (shared.has(file)) {
      assert.doesNotMatch(readFileSync(new URL(file,root),'utf8'),/\b(?:window|document)\.(?:querySelector|location|createElement)/);
    }
  }
});

test('Для локальных зависимостей Telegram достаточно файлов из списка сборки', () => {
  const manifest = readFileSync(new URL('deploy/bot-files.txt',root),'utf8').trim().split(/\r?\n/);
  const files = new Set();
  for (const path of manifest) {
    if (path.endsWith('/*.mjs')) {
      const prefix = path.slice(0,-5);
      const names = readdirSync(new URL(prefix,root)).filter(name => name.endsWith('.mjs'));
      for (const name of names) files.add(prefix + name);
    } else if (path.endsWith('.mjs')) files.add(path);
  }
  assert.ok(files.has('bot/main.mjs') && files.has('collector/verify.mjs'));
  for (const file of files) {
    for (const dependency of imports(file)) assert.ok(files.has(dependency),file + ' → ' + dependency);
  }
});
