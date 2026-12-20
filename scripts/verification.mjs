// Compare the packaged browser index with a fresh local lab. No user archive,
// external reviewer, timestamps or volatile run IDs participate in this report.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlite from '@sqlite.org/sqlite-wasm';
import { readLibrary } from '../research-core/workspace/case-library.mjs';
import { WorkspaceCatalog } from '../research-core/workspace/workspace-catalog.mjs';
import { runStudy } from '../research-core/workspace/study-session.mjs';
import { sha } from '../research-core/storage/primitives.mjs';
import { answerQuestion } from '../src/answer.js';
import { openIndex } from '../src/inquiry/library.js';
import { dependencies, dossierFor } from '../src/inquiry/evidence.js';
import { answerReport } from './answer-report.mjs';
import { exampleQuestion } from '../src/inquiry/cases.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = path => readFileSync(join(root, path), 'utf8');
const examples = JSON.parse(read('examples/questions.json'));
const dossiers = new Map();
const write = process.argv[2] === '--write';
assert.deepEqual(process.argv.slice(2), write ? ['--write'] : []);

function checkQuestion(index, expected) {
  const { question } = expected;
  const { claim, hits } = answerQuestion(index, question);
  assert.equal(claim?.id ?? null, expected.claim, question);
  if (!claim) {
    const hit = hits.length ? hits[0].id + '/' + hits[0].page : null;
    assert.equal(hit, expected.hit, question);
    return { question, claim:null, hit };
  }
  assert.equal(claim.verdict, expected.verdict, question);
  const dossier = dossierFor(index, question, claim);
  dossiers.set(expected, dossier);
  const passages = dossier.sources.flatMap(s => s.passages.map(p => s.id + '/' + p.page));
  assert.ok(passages.includes(expected.passage), question + ' · ' + expected.passage);
  const result = { question, claim:claim.id, verdict:claim.verdict, passages };
  if (expected.exclude) {
    const impact = dependencies(dossier).find(row => row.root === expected.exclude);
    assert.ok(impact?.affected, expected.exclude);
    assert.equal(impact.supports, expected.remainingSupport, question);
    result.exclusion = { root:impact.root, removed:impact.removed, remainingSupport:impact.supports };
  }
  return result;
}

async function checkStudy(index, workspace) {
  const { summary } = await runStudy(workspace);
  assert.equal(summary.sources, index.sources().length);
  assert.equal(summary.targets.length, index.claims().length);
  const claims = summary.targets.map(({ id, editorial, recommendation, references }) => {
    const question = exampleQuestion(index, id);
    const { claim } = answerQuestion(index, question);
    assert.equal(claim?.id, id, question);
    assert.equal(claim.verdict, editorial, id);
    assert.equal(claim.evidence.length, references, id);
    assert.equal(recommendation, editorial, id);
    return { id, editorial, recommendation, references };
  });
  return { steps:summary.steps, replayed:summary.replayed, claims };
}

async function verify() {
  const { catalog, seeds, artifacts } = readLibrary();
  const demo = readLibrary(join(root, 'dist/data'));
  assert.deepEqual(demo.catalog, catalog);
  const keys = new Set(demo.entries.map(entry => entry.key));
  for (const item of examples) assert.ok(keys.has(item.case), item.case);
  const sqlite = await initSqlite();
  const directory = mkdtempSync(join(tmpdir(), 'researcher-verification-'));
  const workspaces = new WorkspaceCatalog({ directory, seeds, artifacts });
  try {
    const cases = [];
    for (const { key, file, corpus, studyId } of demo.entries) {
      const index = openIndex(sqlite, { ...corpus, demoCase:key });
      try {
        const questions = examples.filter(item => item.case === key).map(item => checkQuestion(index, item));
        const dataSHA256 = sha(read('dist/data/' + file));
        const item = { key, dataSHA256, sources:index.sources().length, questions };
        if (studyId) item.lab = await checkStudy(index, workspaces.open(studyId));
        cases.push(item);
        console.log(key, '· вопросов', questions.length, '· шагов лаборатории', item.lab?.steps ?? 0);
      } finally { index.close(); }
    }
    return { schema:'researcher.verification/1', version:JSON.parse(read('package.json')).version, cases };
  } finally {
    workspaces.close();
    rmSync(directory, { recursive:true, force:true });
  }
}

const result = await verify();
const reports = {
  'reports/verification.json': JSON.stringify(result, null, 2) + '\n',
  'reports/answers.md': answerReport(examples.map(item => dossiers.get(item)).filter(Boolean))
};
for (const [path, content] of Object.entries(reports)) {
  if (write) writeFileSync(join(root, path), content);
  else assert.ok(read(path) === content, 'Отчёт изменился. Выполните npm run report и проверьте git diff -- ' + path);
}
