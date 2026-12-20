// Check the publishable output in isolation from the user's live workspace.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import initSqlite from '@sqlite.org/sqlite-wasm';
import { ResearchIndex } from '../src/engine.js';
import { StudyIndex } from '../src/study.js';
import { answerQuestion } from '../src/answer.js';
import { dossierFor } from '../src/inquiry/evidence.js';
import { sha } from './workspace-primitives.mjs';

const root = fileURLToPath(new URL('../dist/',import.meta.url));
const read = file => readFileSync(join(root,file));
const exact = (dir,allowed) => assert.deepEqual(readdirSync(join(root,dir)).sort(),allowed.sort(),dir);
exact('.', ['src','index.html','styles.css','data','vendor']);
exact('data', ['artifacts','wolves.json','demo.json']);
exact('data/artifacts', ['hoy-2022.pdf','README.md']);
for (const path of readdirSync(root,{recursive:true,withFileTypes:true})) {
  assert.ok(!path.isSymbolicLink() && !/^(?:\.|node_modules$)|\.(?:sqlite|pem|log|zip)$/i.test(path.name),
    'Недопустимый файл в статической сборке ' + path.name);
}

const sqlite = await initSqlite();
const corpus = JSON.parse(read('data/wolves.json'));
const index = new ResearchIndex(sqlite,corpus);
try {
  const study = new StudyIndex(index,corpus.study,corpus.claims,{
    sources:corpus.sources,links:corpus.sourceRelations
  });
  const rows = study.claims();
  assert.equal(rows.length,6);
  index.study = corpus.study;
  index.claims = () => rows;
  const original = index.source('hoy-2022');
  assert.equal(sha(read('data/artifacts/hoy-2022.pdf')),original.digest);
  assert.deepEqual(original.pages.filter(p=>p.method==='native').map(p=>p.artifactPage),[1,2,3,4,5,6,7,8,9]);
  assert.ok(original.pages.every(p=>Number.isInteger(p.artifactPage) && p.artifactPage>0 && p.artifactPage<=9));
  let passages = 0;
  for (const row of rows) {
    const aliases = corpus.study.hypotheses[row.id].aliases;
    for (const query of [row.question,...aliases]) {
      const match = answerQuestion(index,query);
      assert.equal(match.claim?.id,row.id,query);
    }
    const dossier = dossierFor(index,row.question,row);
    const refs = dossier.sources.flatMap(s=>s.passages);
    assert.equal(refs.length,row.evidence.length);
    assert.ok(refs.every(ref=>ref.text?.trim()),row.id);
    passages += refs.length;
  }
  console.log(`Научное дело · ${rows.length} тезисов, ${passages} фрагментов, 9 страниц оригинала.`);
} finally { index.close(); }

const archive = new ResearchIndex(sqlite,JSON.parse(read('data/demo.json')));
try {
  const { claim,hits } = answerQuestion(archive,'терминал');
  assert.equal(claim,null);
  assert.ok(hits.length && hits.every(hit=>archive.citation(hit.id,hit.page)?.text));
  console.log(`Северный терминал · ${archive.sources().length} документов, поиск и адреса фрагментов проверены.`);
} finally { archive.close(); }
