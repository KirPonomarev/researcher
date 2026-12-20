// Inspect only the distributable files, without connecting to a user's database.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import initSqlite from '@sqlite.org/sqlite-wasm';
import { openIndex } from '../src/inquiry/library.js';
import { answerQuestion } from '../src/answer.js';
import { dossierFor } from '../src/inquiry/evidence.js';
import { readLibrary } from '../research-core/workspace/case-library.mjs';
import { sha } from '../research-core/storage/primitives.mjs';

const root = fileURLToPath(new URL('../dist/',import.meta.url));
const read = file => readFileSync(join(root,file));
const exact = (dir,allowed) => assert.deepEqual(readdirSync(join(root,dir)).sort(),allowed.sort(),dir);
const { catalog, entries } = readLibrary(join(root, 'data'));
assert.deepEqual(catalog, readLibrary().catalog);
exact('.', ['src','index.html','styles.css','data','vendor']);
assert.deepEqual(read('vendor/THIRD_PARTY_NOTICES.txt'), readFileSync(join(root, '../THIRD_PARTY_NOTICES.md')));
exact('data', ['artifacts','catalog.json',...entries.map(item => item.file)]);
exact('data/artifacts', ['README.md',...new Set(entries.flatMap(item => item.artifacts))]);
for (const path of readdirSync(root,{recursive:true,withFileTypes:true})) {
  assert.ok(!path.isSymbolicLink() && !/^(?:\.|node_modules$)|\.(?:sqlite|pem|log|zip)$/i.test(path.name),
    'Недопустимый файл в статической сборке ' + path.name);
}

function checkCase(index, corpus) {
  const { hits } = answerQuestion(index, corpus.case.defaultQuery);
  assert.ok(hits.length && hits.every(hit => index.citation(hit.id,hit.page)?.text), corpus.case.title);
  let pages = 0;
  for (const source of corpus.sources.filter(item => item.artifact)) {
    assert.equal(sha(read('data/artifacts/' + source.artifact)), source.digest);
    const native = source.pages.filter(p => p.method === 'native').map(p => p.artifactPage);
    assert.ok(native.length);
    assert.deepEqual(native, Array.from({length:native.length}, (_,i) => i+1));
    assert.ok(source.pages.every(p =>
      (Number.isInteger(p.artifactPage) && p.artifactPage > 0 && p.artifactPage <= native.length)));
    pages += native.length;
  }
  let passages = 0;
  const rows = index.claims?.() ?? [];
  for (const row of rows) {
    const aliases = corpus.study.hypotheses?.[row.id]?.aliases ?? [];
    for (const query of [row.question,...aliases]) {
      assert.equal(answerQuestion(index,query).claim?.id,row.id,query);
    }
    const refs = dossierFor(index,row.question,row).sources.flatMap(s => s.passages);
    assert.equal(refs.length,row.evidence.length);
    assert.ok(refs.every(ref => ref.text?.trim()),row.id);
    passages += refs.length;
  }
  console.log(`${corpus.case.title} · источников ${index.sources().length}, тезисов ${rows.length}, привязок ${passages}, страниц PDF ${pages}.`);
}

const sqlite = await initSqlite();
for (const { corpus } of entries) {
  const index = openIndex(sqlite,corpus);
  try { checkCase(index, corpus); }
  finally { index.close(); }
}
