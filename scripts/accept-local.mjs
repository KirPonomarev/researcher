import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { WorkspaceCatalog } from './workspace-catalog.mjs';
import { exportBackup } from './workspace-backup.mjs';
import { fixturePorts, offlinePorts } from './research-ports.mjs';

const studyQuestion = 'Когда открылась переправа?';
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--report')) throw new Error('Использование: node scripts/accept-local.mjs [--report путь]');
const directory = mkdtempSync(join(tmpdir(), 'researcher-accept-'));
const catalog = new WorkspaceCatalog({ directory });
try {
  assert.deepEqual(catalog.descriptors(), []);
  const descriptor = catalog.create({
    title: 'Проверка датировки городской переправы',
    question: studyQuestion,
    scope: 'Синтетический контрольный архив для приёмки',
    protocol: ['Проверить оригинал, отделить дату решения от даты открытия, зафиксировать цитату.']
  });
  let workspace = catalog.open(descriptor.id);
  const bytes = Buffer.from('Решение принято 8 января.\fПереправа открылась 19 января.');
  const job = await workspace.startIntake({
    filename: 'protocol.txt', title: 'Контрольный протокол', publisher: 'Синтетическая запись',
    published: '2026-01-19', original: bytes.toString('base64')
  });
  assert.equal(job.manifest.total, 2);
  const first = await workspace.begin(job.id);
  workspace.checkpoint(job.id, 1, { label: 'Фрагмент 1', text: 'Решение принято 8 января.' }, first.token);
  assert.throws(() => workspace.complete(job.id, 1, first.token), /всех страниц/);
  catalog.close();

  workspace = catalog.open(descriptor.id);
  const second = await workspace.begin(job.id, { takeover: true });
  assert.equal(second.pages.length, 1);
  assert.throws(() => workspace.complete(job.id, 2, first.token), /больше не активна/);
  workspace.checkpoint(job.id, 2, { label: 'Фрагмент 2', text: 'Переправа открылась 19 января.' }, second.token);
  const { source } = workspace.complete(job.id, 2, second.token);
  const { matches } = workspace.recordSearch({ query: 'переправа' });
  assert.ok(matches.some(hit => hit.id === source.id && hit.page === 2));
  const claim = workspace.study.createClaim({
    question: studyQuestion, statement: 'Переправа открылась 19 января.',
    category: 'Дата события', horizon: 'Синтетический протокол', actor: 'Сценарий приёмки'
  });
  workspace.study.logAction({
    kind: 'observation', note: 'Даты открытия и решения различаются.',
    sourceId: source.id, page: 2, claimId: claim.id, actor: 'Сценарий приёмки'
  });
  workspace.review(claim.id, {
    expectedRevision: claim.revision, verdict: 'supported',
    reasoning: 'Точная дата открытия указана во втором фрагменте оригинала.',
    actor: 'Сценарий приёмки', evidence: [{ sourceId: source.id, page: 2, stance: 'supports', note: 'Дата напечатана прямо.' }]
  });
  const report = workspace.publish();
  const backup = exportBackup(workspace);
  const restored = catalog.restore(backup);
  const recovered = catalog.open(restored.id);
  assert.equal(recovered.report(report.id).digest, report.digest);
  assert.equal(recovered.index.citation(source.id, 2).text, 'Переправа открылась 19 января.');
  assert.ok(recovered.verify().ok);
  assert.ok(offlinePorts.status().every(port => !port.enabled));
  const candidates = await Promise.all(offlinePorts.status().map(({ id }) =>
    fixturePorts.run(id, { workspaceId: descriptor.id, question: studyQuestion, sourceIds: [source.id] })
  ));
  assert.ok(candidates.every(pack => pack.status === 'review-required'));
  const receipt = {
    acceptedAt: new Date().toISOString(), scope: 'Синтетическое самостоятельное исследование во временной папке',
    openedEmpty: true, pages: job.manifest.total, attemptStates: workspace.intakeList()[0].attempts.map(row => row.state),
    claimRevision: report.snapshot.claims[0].revision,
    citation: { sourceId: source.id, page: 2, originalSha256: source.digest },
    report: { id: report.id, sha256: report.digest, restoredSha256: recovered.report(report.id).digest },
    archiveSha256: backup.sha256,
    verifiedRestore: recovered.verify(),
    offlinePortFixtures: candidates.map(pack => ({ id: pack.port, status: pack.status }))
  };
  if (args[1]) {
    const file = resolve(args[1]);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  }
  console.log(JSON.stringify(receipt, null, 2));
} finally {
  catalog.close();
  rmSync(directory, { recursive: true, force: true });
}
