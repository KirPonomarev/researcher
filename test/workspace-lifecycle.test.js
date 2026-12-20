import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { WorkspaceCatalog } from '../research-core/workspace/workspace-catalog.mjs';
import { researchApi } from '../scripts/research-api.mjs';
import { fixturePorts, offlinePorts } from '../research-core/ports.mjs';
import { sha } from '../research-core/storage/primitives.mjs';

const title = 'Проверка датировки городской переправы';
const study = { title, question: 'Когда открылась переправа?', scope: 'Муниципальные протоколы', protocol: ['Сверить даты'] };
const filing = {
  filename: 'bridge.txt', title: 'Протокол о переправе', publisher: 'Архив', published: '2026-01-19',
  original: Buffer.from('Запись о решении комиссии.\fПереправа открылась 19 января.').toString('base64')
};
const protocol = new URL('../research-core/workspace/local-workspace.mjs', import.meta.url).href;

function cleanCatalog(t) {
  const directory = mkdtempSync(join(tmpdir(), 'researcher-lifecycle-'));
  const catalog = new WorkspaceCatalog({ directory });
  t.after(() => { catalog.close(); rmSync(directory, { recursive: true, force: true }); });
  return { catalog, directory };
}

test('через настоящий HTTP API создаётся второе дело и восстанавливается выпуск из архива', async t => {
  const { catalog } = cleanCatalog(t);
  const server = createServer((request, response) => {
    const origin = 'http://127.0.0.1:' + server.address().port;
    void researchApi(catalog, request, response, new URL(request.url, origin), origin);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const call = async (path, body, workspace, status = 200) => {
    const url = new URL('/api/' + path, origin);
    if (workspace) url.searchParams.set('workspace', workspace);
    const response = await fetch(url, body == null ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };

  assert.deepEqual(await call('workspaces'), []);
  const one = await call('workspaces', study, null, 201);
  const two = await call('workspaces', { ...study, title: 'Второе независимое исследование' }, null, 201);
  assert.notEqual(one.id, two.id);
  assert.equal((await call('workspace', null, two.id)).sources.length, 0);
  const job = await call('intake', filing, one.id);
  const first = await call('intake/' + job.id + '/begin', {}, one.id);
  await call('intake/' + job.id + '/page', { token: first.token, page: 1, label: 'Фрагмент 1', text: 'Запись о решении комиссии.' }, one.id);
  await call('intake/' + job.id + '/complete', { token: first.token, total: 1 }, one.id, 400);
  const started = await call('intake/' + job.id + '/begin', { takeover: true }, one.id);
  assert.equal(started.pages.length, 1);
  await call('intake/' + job.id + '/page', { token: first.token, page: 2, label: 'Фрагмент 2', text: 'Переправа открылась 19 января.' }, one.id, 409);
  await call('intake/' + job.id + '/page', { token: started.token, page: 2, label: 'Фрагмент 2', text: 'Переправа открылась 19 января.' }, one.id);
  const { source } = await call('intake/' + job.id + '/complete', { token: started.token, total: 2 }, one.id);
  assert.equal((await call('intake', filing, one.id)).duplicate.id, source.id);

  const claim = await call('claims', {
    question: study.question, statement: 'Переправа открылась 19 января.', category: 'Дата события', horizon: 'По протоколу комиссии'
  }, one.id, 201);
  const { matches } = await call('search', { query: 'переправа' }, one.id);
  assert.ok(matches.some(hit => hit.id === source.id && hit.page === 2));
  await call('actions', { kind: 'observation', note: 'Дата открытия названа прямо.', sourceId: source.id, page: 2, claimId: claim.id }, one.id, 201);
  await call('claims/' + claim.id + '/review', {
    expectedRevision: claim.revision, verdict: 'supported', reasoning: 'Точное совпадение даты в оригинальном протоколе.',
    evidence: [{ sourceId: source.id, page: 2, stance: 'supports', note: 'Сверено с исходным текстом.' }]
  }, one.id);
  const report = await call('reports', {}, one.id);
  assert.equal(report.snapshot.claims[0].verdict, 'supported');
  assert.equal(report.snapshot.claims[0].evidence[0].page, 2);
  assert.equal((await call('workspace', null, two.id)).claimRows.length, 0);

  const backup = await call('backup', null, one.id);
  const invalid = structuredClone(backup);
  invalid.payload.originals[0].bytes = Buffer.from('повреждённая копия').toString('base64');
  invalid.sha256 = sha(JSON.stringify(invalid.payload));
  await call('restore', invalid, null, 400);
  const restored = await call('restore', backup, null, 201);
  assert.notEqual(restored.id, one.id);
  assert.equal(restored.originals, 1);
  const saved = await call('reports/' + report.id, null, restored.id);
  assert.equal(saved.digest, report.digest);
  assert.equal(saved.markdown, report.markdown);
  const restoredHits = await call('search', { query: 'переправа' }, restored.id);
  assert.deepEqual(restoredHits.matches.map(row => [row.id, row.page]), matches.map(row => [row.id, row.page]));
  const coverage = await call('coverage', null, restored.id);
  assert.deepEqual(coverage.jobs[0].attempts.map(row => row.state), ['indexed', 'superseded']);
});

test('после SIGKILL страницы и оригинал переживают перезапуск, старая попытка теряет право записи', async t => {
  const { catalog } = cleanCatalog(t);
  const { id } = catalog.create(study);
  const workspace = catalog.open(id);
  const job = await workspace.startIntake(filing);
  const directory = workspace.directory;
  catalog.close();
  const testChild = spawn(process.execPath, ['--input-type=module', '-e', `
    import {readFileSync} from "node:fs";
    import {LocalWorkspace} from ${JSON.stringify(protocol)};
    const [directory, jobId] = process.argv.slice(1);
    const corpus = JSON.parse(readFileSync(directory + '/workspace.json', 'utf8'));
    const w = new LocalWorkspace({directory, corpus});
    const attempt = await w.begin(jobId);
    w.checkpoint(jobId, 1, {label:'Фрагмент 1', text:'Запись о решении комиссии.'}, attempt.token);
    process.stdout.write(attempt.token + '\\n', () => process.kill(process.pid, 'SIGKILL'));
  `, directory, job.id], { stdio: ['ignore', 'pipe', 'pipe'] });
  const resultPromise = once(testChild, 'exit');
  let output = '';
  for await (const chunk of testChild.stdout) output += chunk.toString();
  const [, signal] = await resultPromise;
  assert.equal(signal, 'SIGKILL');
  const reopened = catalog.open(id);
  const attempt = await reopened.begin(job.id, { takeover: true });
  assert.equal(attempt.pages.length, 1);
  assert.throws(() => reopened.complete(job.id, 2, output.trim()), /больше не активна/);
  reopened.checkpoint(job.id, 2, {label:'Фрагмент 2', text:'Переправа открылась 19 января.'}, attempt.token);
  const { source } = reopened.complete(job.id, 2, attempt.token);
  assert.equal(source.pages.length, 2);
  assert.equal(reopened.original(job.id).toString('base64'), filing.original);
});

test('число страниц PDF проверяется по оригиналу независимо от итогового числа клиента', async t => {
  const { catalog } = cleanCatalog(t);
  const { id } = catalog.create(study);
  const workspace = catalog.open(id);
  const bytes = readFileSync(new URL('../data/artifacts/hoy-2022.pdf', import.meta.url));
  const job = await workspace.startIntake({
    filename: 'hoy.pdf', title: 'Проверка количества страниц', publisher: '', published: '2022-04-20',
    original: bytes.toString('base64')
  });
  assert.equal(job.manifest.total, 9);
  const { token } = await workspace.begin(job.id);
  workspace.checkpoint(job.id, 1, { label: 'Страница 1', text: 'Тест контрольной точки.' }, token);
  assert.throws(() => workspace.complete(job.id, 1, token), /всех страниц/);
  assert.equal(workspace.index.source(job.source.id), null);
});

test('будущие интеграции отключены, локальные фикстуры возвращают только предложения', async () => {
  assert.ok(offlinePorts.status().every(port => !port.enabled && port.mode === 'offline'));
  const request = { workspaceId: 'test', question: 'Проверка', sourceIds: [] };
  await assert.rejects(offlinePorts.run('llm-review', request), /выключен/);
  for (const { id } of offlinePorts.status()) {
    const first = await fixturePorts.run(id, request);
    assert.equal(first.status, 'review-required');
    assert.equal(first.items[0].status, 'candidate');
    assert.equal((await fixturePorts.run(id, request)).requestId, first.requestId);
    assert.deepEqual((await fixturePorts.run(id, { ...request, cursor: first.cursor })).items, []);
  }
});
