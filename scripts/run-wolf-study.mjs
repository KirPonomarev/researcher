import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const origin = new URL(process.env.RESEARCHER_LOCAL_URL ?? 'http://127.0.0.1:4182');
if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1') {
  throw new Error('Выпуск работает через локальный экземпляр Ресерчера.');
}
const directory = fileURLToPath(new URL('../.researcher/wolf-study/exports/', import.meta.url));

async function post(path, body) {
  const url = new URL('/api/' + path, origin);
  url.searchParams.set('workspace', 'wolf-moose-evidence');
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

const queries = ['волк', 'эхинококк', '"паразитарная нагрузка"', 'остеоартроз', 'osteoarthritis', 'популяция', 'Toxoplasma'];
for (const query of queries) {
  const { matches } = await post('search', { query });
  console.log(query + ' · ' + matches.length);
}
const report = await post('reports', {});
await mkdir(directory, { recursive: true, mode: 0o700 });
const prefix = 'volk-sanitar-lesa-' + report.id.slice(0, 8);
await Promise.all([
  writeFile(join(directory, prefix + '.md'), report.markdown, { mode: 0o600 }),
  writeFile(join(directory, prefix + '.json'), JSON.stringify({
    id: report.id, created: report.created, digest: report.digest, snapshot: report.snapshot
  }, null, 2) + '\n', { mode: 0o600 })
]);
console.log(join(directory, prefix + '.md'));
console.log('SHA-256 снимка · ' + report.digest);
