import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { researchApi } from '../scripts/research-api.mjs';
import { WorkspaceCatalog } from '../research-core/workspace/workspace-catalog.mjs';

const seedCorpus = JSON.parse(readFileSync(new URL('../data/wolves.json', import.meta.url), 'utf8'));

test('клиент использует один прогон после повтора, перезапуска и восстановления копии', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'researcher-checks-'));
  const config = { directory, seedCorpus, artifacts: fileURLToPath(new URL('../data/artifacts/', import.meta.url)) };
  let catalog = new WorkspaceCatalog(config);
  const server = createServer((request, response) => {
    const origin = 'http://127.0.0.1:' + server.address().port;
    void researchApi(catalog, request, response, new URL(request.url, origin), origin);
  });
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    catalog.close();
    rmSync(directory, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const [seed] = catalog.descriptors();

  async function call(path, { body, status = 200, workspace = seed.id, otherOrigin } = {}) {
    const url = new URL(path, origin);
    if (workspace) url.searchParams.set('workspace', workspace);
    const headers = {};
    if (otherOrigin) headers.Origin = otherOrigin;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(url, {
      headers, method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const value = await response.json();
    assert.equal(response.status, status, JSON.stringify(value).slice(0, 200));
    return value;
  }

  await call('/api/v1/claims', { workspace: null, status: 400 });
  const { claims } = await call('/api/v1/claims');
  const selected = claims.find(claim => claim.id === 'wolf-selection');
  assert.ok(selected);
  const request = { requestId: 'message-127', claimIds: [selected.id, 'herd-health'] };
  const path = '/api/v1/checks';
  const resource = path + '/' + request.requestId;
  await call(path, { body: request, otherOrigin: 'https://other.invalid', status: 403 });
  await call(path, { body: { ...request, claimIds: [selected.id, selected.id] }, status: 400 });
  await call(path, { body: { ...request, claimIds: ['missing'] }, status: 400 });
  const [pending, repeated] = await Promise.all([
    call(path, { body: request, status: 202 }),
    call(path, { body: { ...request, claimIds: [...request.claimIds].reverse() }, status: 202 })
  ]);
  assert.equal(pending.state, 'pending');
  assert.equal(pending.runId, repeated.runId);
  await call(path, { body: { ...request, claimIds: [selected.id] }, status: 409 });

  catalog.close();
  catalog = new WorkspaceCatalog(config);
  assert.equal((await call(resource)).runId, pending.runId);
  const result = await call(resource + '/run', { body: {} });
  assert.equal(result.state, 'completed');
  assert.equal(result.mode, 'local-corpus');
  assert.equal(result.runId, pending.runId);
  assert.equal(result.corpusDigest, pending.corpusDigest);
  assert.match(result.resultSignature, /^[a-f0-9]{64}$/);
  const finding = result.findings.find(item => item.claimId === selected.id);
  assert.equal(finding.revision, selected.revision);
  assert.equal(finding.acceptedRevision, null);
  assert.ok(finding.citations.length);
  const workspace = catalog.open(seed.id);
  for (const citation of finding.citations) {
    assert.ok(workspace.index.citation(citation.sourceId, citation.page).text.includes(citation.quote));
  }
  assert.equal(workspace.study.claims().find(claim => claim.id === selected.id).revision, selected.revision);
  assert.deepEqual(await call(resource + '/run', { body: {} }), result);
  assert.deepEqual(await call(path, { body: request }), result);
  assert.equal((await call('/api/runs/' + result.runId + '/replay', { body: {} })).matched, true);

  const backup = await call('/api/backup');
  const restored = await call('/api/restore', { body: backup, status: 201 });
  assert.deepEqual(await call(resource, { workspace: restored.id }), { ...result, workspaceId: restored.id });
  const other = await call('/api/workspaces', {
    body: { title: 'Отдельное дело', question: 'Что известно?' }, status: 201
  });
  await call(resource, { workspace: other.id, status: 404 });

  const inbox = '/api/v1/candidates';
  await call(inbox + '?after=-1', { status: 400 });
  const feed = { route: 'feed', query: 'Учебная лента', items: Array.from({ length: 51 }, (_, n) => ({
    title: 'Запись ' + n,
    url: 'https://example.invalid/' + n,
    abstractText: 'Учебный материал'
  })) };
  await call('/api/discover', { body: feed });
  await call('/api/discover', { body: feed });
  const first = await call(inbox);
  assert.equal(first.hasMore, true);
  assert.equal(first.items.length, 50);
  const last = await call(inbox + '?after=' + first.cursor);
  assert.equal(last.hasMore, false);
  assert.equal(last.items.length, 1);
  assert.ok(last.items[0].position > first.items.at(-1).position);
  assert.deepEqual((await call(inbox + '?after=' + last.cursor)).items, []);
  assert.deepEqual((await call(inbox, { workspace: other.id })).items, []);
});
