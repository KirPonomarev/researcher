import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LocalWorkspace } from '../research-core/workspace/local-workspace.mjs';

const corpus = JSON.parse(readFileSync(new URL('../data/wolves.json', import.meta.url), 'utf8'));
const artifacts = fileURLToPath(new URL('../data/artifacts/', import.meta.url));

function tempWorkspace(t) {
  const directory = mkdtempSync(join(tmpdir(), 'researcher-study-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return () => new LocalWorkspace({ directory, artifacts, corpus });
}

test('реальный PDF и извлечённый текст привязаны к версии источника', t => {
  const workspace = tempWorkspace(t)();
  t.after(() => workspace.close());
  const source = workspace.index.source('hoy-2022');
  const bytes = workspace.original(source.digest);
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), source.digest);
  assert.equal(source.pages.filter(page => page.method === 'native').length, 9);
  assert.ok(workspace.recordSearch({ query: 'osteoarthritis' }).matches.some(hit => hit.id === 'hoy-2022'));
  assert.equal(workspace.index.citation('hoy-2022', 2).artifactPage, 5);
});

test('протокол различает наблюдение, косвенную гипотезу и недоказанный механизм', t => {
  const workspace = tempWorkspace(t)();
  t.after(() => workspace.close());
  const rows = new Map(workspace.study.claims().map(row => [row.id, row]));
  assert.equal(rows.size, 6);
  assert.equal(rows.get('wolf-selection').verdict, 'supported');
  assert.equal(rows.get('lung-parasite').verdict, 'limited');
  assert.equal(rows.get('wolf-manipulation').verdict, 'unproven');
  assert.deepEqual(workspace.study.claims({ asOf: '2026-12-18' }), []);
  const hydatid = rows.get('lung-parasite').evidence;
  assert.equal(hydatid.find(ref => ref.sourceId === 'joly-2004').independenceGroup,
    hydatid.find(ref => ref.sourceId === 'joly-erratum-2005').independenceGroup);
});

test('редакция и выпуск переживают повторное открытие, старый выпуск сохраняет прежний вывод', t => {
  const open = tempWorkspace(t);
  let workspace = open();
  t.after(() => workspace.close());
  workspace.recordSearch({ query: 'волк' });
  const first = workspace.publish();
  const claim = workspace.study.claims().find(item => item.id === 'wolf-manipulation');
  assert.throws(() => workspace.review(claim.id, {
    expectedRevision: claim.revision, verdict: 'supported', reasoning: 'Проба', evidence: []
  }), /свидетельство/);
  const updated = workspace.review(claim.id, {
    expectedRevision: claim.revision, verdict: 'unproven', reasoning: 'Прямой механизм не проверялся в нашем корпусе.',
    evidence: claim.evidence
  });
  assert.equal(updated.revision, claim.revision + 1);
  assert.throws(() => workspace.review(claim.id, {
    expectedRevision: claim.revision, verdict: 'unproven', reasoning: 'Конфликт', evidence: []
  }), /уже изменилась/);
  workspace.close();
  workspace = open();
  assert.equal(workspace.study.claims().find(item => item.id === claim.id).revision, updated.revision);
  const restored = workspace.report(first.id);
  assert.equal(restored.digest, createHash('sha256').update(JSON.stringify(restored.snapshot)).digest('hex'));
  assert.equal(restored.snapshot.claims.find(item => item.id === claim.id).revision, claim.revision);
  assert.equal(restored.snapshot.runs.length, 1);
  assert.notEqual(workspace.publish().digest, first.digest);
});

test('архив возобновляет незавершённый импорт по странице, сохраняет оригинал и исключает дубликаты', async t => {
  const open = tempWorkspace(t);
  let workspace = open();
  t.after(() => workspace.close());
  const text = 'Свидетельство о вымышленном контрольном наблюдении.';
  const input = {
    filename: 'experiment.txt', original: Buffer.from(text).toString('base64'),
    title: 'Проверочный источник', publisher: '', published: '2026-12-19'
  };
  const intake = await workspace.startIntake(input);
  const first = await workspace.begin(intake.id);
  assert.equal(workspace.index.source(intake.source.id), null);
  workspace.checkpoint(intake.id, 1, { label: 'Фрагмент 1', text }, first.token);
  workspace.close();
  workspace = open();
  assert.equal(workspace.intake(intake.id).pages[0].text, text);
  assert.equal(workspace.original(intake.id).toString(), text);
  const attempt = await workspace.begin(intake.id, { takeover: true });
  assert.throws(() => workspace.checkpoint(intake.id, 3, { label: 'Пропуск', text }, attempt.token), /последовательность/);
  assert.throws(() => workspace.checkpoint(intake.id, 1, { label: 'Подмена', text }, attempt.token), /уже зафиксирован/);
  const { source } = workspace.complete(intake.id, 1, attempt.token);
  assert.equal(workspace.intake(intake.id).state, 'indexed');
  assert.equal((await workspace.startIntake(input)).duplicate.id, source.id);
  assert.equal(workspace.recordSearch({ query: 'вымышленном' }).matches[0].id, source.id);
});
