import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const directory = mkdtempSync(join(tmpdir(), 'researcher-demo-'));
const server = spawn(process.execPath, ['scripts/serve.mjs', '--research'], {
  env: { ...process.env, RESEARCHER_HOME: directory, RESEARCHER_PORT: '0',
    RESEARCHER_EMPTY: '0', RESEARCHER_WORKSPACE: undefined },
  stdio: ['ignore', 'pipe', 'inherit']
});
const exited = once(server, 'close');
const reader = createInterface({ input: server.stdout });

try {
  const [line] = await once(reader, 'line', { signal: AbortSignal.timeout(10000) });
  const origin = line.split(' · ')[1];
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const call = (path, body, workspaceId) => requestJson(origin, path, body, workspaceId);
  const [study] = await call('/api/workspaces');
  const submit = '/api/v1/checks';
  const check = submit + '/demo-check';
  const request = { requestId: 'demo-check', claimIds: ['wolf-selection', 'herd-health'] };
  const accepted = await call(submit, request, study.id);
  const result = await call(check + '/run', {}, study.id);
  const retry = await call(submit, request, study.id);
  const replay = await call('/api/runs/' + result.runId + '/replay', {}, study.id);
  assert.equal(accepted.state, 'pending');
  assert.equal(result.state, 'completed', result.error);
  assert.deepEqual(retry, result);
  assert.equal(replay.matched, true);

  const feed = { route: 'feed', query: 'Учебная лента', items: [{
    title: 'Учебное уведомление о новом приложении к отчёту',
    url: 'https://example.invalid/researcher-demo/update-1',
    abstractText: 'Синтетическая запись для демонстрации очереди отбора.'
  }] };
  const first = await call('/api/discover', feed, study.id);
  const repeat = await call('/api/discover', feed, study.id);
  const inbox = await call('/api/v1/candidates', undefined, study.id);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].state, 'pending');
  assert.equal(repeat.items.length, 1);
  assert.equal(repeat.events[0].duplicates, 1);
  assert.equal(inbox.items.length, 1);
  const edited = { ...feed, items: [{ ...feed.items[0], abstractText: 'В учебную карточку добавлена дата выпуска.' }] };
  await call('/api/discover', edited, study.id);
  const next = await call('/api/v1/candidates?after=' + inbox.cursor, undefined, study.id);
  assert.equal(next.items.length, 1);
  assert.equal(next.items[0].itemKey, inbox.items[0].itemKey);
  assert.notEqual(next.items[0].digest, inbox.items[0].digest);
  const unchanged = await call('/api/v1/candidates?after=' + next.cursor, undefined, study.id);
  assert.deepEqual(unchanged.items, []);

  console.log(JSON.stringify({
    check: result,
    replayMatched: replay.matched,
    monitoring: { source: feed.query, candidate: first.items[0].content.title,
      state: first.items[0].state, duplicates: repeat.events[0].duplicates,
      changedVersions: next.items.length, afterLastVersion: unchanged.items.length }
  }, null, 2));
} finally {
  reader.close();
  server.kill();
  await exited;
  rmSync(directory, { recursive: true, force: true });
}

async function requestJson(origin, path, body, workspaceId) {
  const url = new URL(path, origin);
  if (workspaceId) url.searchParams.set('workspace', workspaceId);
  const response = await fetch(url, {
    ...(body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }),
    signal: AbortSignal.timeout(20000)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(response.status + ' · ' + data.error);
  return data;
}
