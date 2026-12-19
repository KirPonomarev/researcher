import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import initSqlite from '@sqlite.org/sqlite-wasm';
import { ResearchIndex } from '../src/engine.js';

const sqlite = await initSqlite();
const corpus = JSON.parse(await readFile(new URL('../data/demo.json', import.meta.url), 'utf8'));

function openIndex(t) {
  const index = new ResearchIndex(sqlite, corpus);
  t.after(() => index.close());
  return index;
}

test('поиск по кириллице поддерживает регистр, префиксы и точную фразу', t => {
  const index = openIndex(t);
  const bare = index.search({ query: 'терминал' });
  assert.ok(bare.length >= 10);
  assert.deepEqual(index.search({ query: 'ТЕРМИНАЛ' }), bare);
  assert.deepEqual(index.search({ query: 'термин' }), bare);

  const exact = index.search({ query: '"последней подписи"' });
  assert.ok(exact.some(hit => hit.id === 'agreement' && hit.page === 2));
  assert.deepEqual(index.search({ query: '"подписи последней"' }), []);
});

test('пунктуация не мешает полнотекстовому запросу и фильтры связываются как значения', t => {
  const index = openIndex(t);
  const base = index.search({ query: 'терминал' });
  assert.deepEqual(index.search({ query: '(терминал) [*] — ?' }), base);
  assert.deepEqual(index.search({ query: '\'"**[];?<>' }), []);
  assert.deepEqual(index.search({ query: 'терминал', kind: "Реестр' --" }), []);

  const registry = index.search({ query: 'терминал', kind: 'Реестр' });
  assert.ok(registry.length > 0 && registry.length < base.length);
  assert.ok(registry.every(hit => hit.kind === 'Реестр'));
  assert.equal(index.sources().length, corpus.sources.length);
});

test('фрагмент поиска ведёт к точной странице источника', t => {
  const index = openIndex(t);
  const hit = index.search({ query: '"последней подписи"' }).find(row => row.id === 'agreement');
  assert.ok(hit);
  assert.equal(hit.page, 2);
  assert.equal(hit.label, 'Расчёт и момент перехода');
  assert.ok(hit.snippet.includes('\u0001последней подписи\u0002'));
  assert.equal(typeof hit.score, 'number');

  const citation = index.citation(hit.id, hit.page);
  assert.equal(citation.label, hit.label);
  assert.ok(citation.text.includes('момент последней подписи'));
  assert.equal(index.citation(hit.id, 99), null);
});

test('исторический срез учитывает дату поступления источников, свидетельств и связей', t => {
  const index = openIndex(t);
  const early = index.events('2026-03-05');
  const earlyClaim = early.find(event => event.id === 'evt-early-claim');
  assert.ok(earlyClaim);
  assert.deepEqual(earlyClaim.evidence.map(ref => ref.sourceId), ['release-v1', 'trade-bulletin']);
  assert.equal(early.some(event => event.id === 'evt-closing'), false);

  for (const asOf of ['2026-03-13', '2026-03-18']) {
    assert.equal(index.sources({ asOf }).some(source => source.id === 'payment'), false);
    assert.equal(index.search({ query: 'эскроу', asOf }).some(hit => hit.id === 'payment'), false);
    assert.equal(index.relations(asOf).some(edge => edge.id === 'rel-12'), false);
    assert.equal(index.events(asOf).some(event => event.id === 'evt-settlement'), false);
  }
  const asOf = '2026-03-19';
  assert.ok(index.sources({ asOf }).some(source => source.id === 'payment'));
  assert.ok(index.search({ query: 'эскроу', asOf }).some(hit => hit.id === 'payment'));
  assert.ok(index.relations(asOf).some(edge => edge.id === 'rel-12'));
  assert.ok(index.events(asOf).some(event => event.id === 'evt-settlement'));
});

test('новая редакция сохраняет доступ к оригинальной цитате', t => {
  const index = openIndex(t);
  assert.deepEqual(index.versions('release-v2').map(item => item.id), ['release-v2', 'release-v1']);
  assert.deepEqual(index.versions('release-v1'), index.versions('release-v2'));

  const before = index.citation('release-v1', 1);
  assert.equal(before.version, 1);
  assert.ok(before.text.includes('завершило приобретение'));
  const updated = index.citation('release-v2', 1);
  assert.equal(updated.version, 2);
  assert.ok(updated.text.includes('подписало договор'));
  assert.notEqual(updated.text, before.text);

  const asOf = '2026-03-05';
  const releases = index.sources({ asOf, kind: 'Пресс-релиз' });
  assert.deepEqual(releases.map(source => source.id), ['release-v1']);
  assert.deepEqual(index.citation('release-v1', 1), before);
});

test('повторный импорт с тем же отпечатком не создаёт дубликаты текста', t => {
  const index = openIndex(t);
  const source = {
    id: 'import-test',
    title: 'Пробный импорт',
    kind: 'Загрузка',
    publisher: 'Проверка',
    published: '2026-03-19',
    received: '2026-03-19',
    version: 1,
    filename: 'test.txt',
    digest: '5'.repeat(64),
    local: true,
    pages: [
      { label: 'Первая страница', text: 'Уникальное слово «измеритель».' },
      { label: 'Вторая страница', text: 'Уникальное слово «глубиномер».', method: 'ocr' }
    ]
  };
  assert.deepEqual(index.addSource(source), { source });
  assert.deepEqual(index.addSource({ ...source, id: 'import-copy', filename: 'copy.txt' }).duplicate, {
    id: source.id,
    title: source.title
  });
  assert.equal(index.source('import-copy'), null);
  const hits = index.search({ query: 'глубиномер' });
  assert.deepEqual(hits.map(hit => [hit.id, hit.page, hit.method]), [['import-test', 2, 'ocr']]);
  assert.equal(index.citation('import-test', 2).method, 'ocr');
  assert.equal(index.sources().length, corpus.sources.length + 1);
});

test('ссылки на источники у событий и связей ведут к существующим страницам', t => {
  const index = openIndex(t);
  assert.equal(index.events().length, corpus.events.length);
  assert.equal(index.relations().length, corpus.relations.length);
  const citations = [...index.relations(), ...index.events().flatMap(event => event.evidence)];
  for (const ref of citations) {
    const citation = index.citation(ref.sourceId, ref.page);
    assert.ok(citation?.text.trim(), `${ref.sourceId} / ${ref.page}`);
  }
});
