import assert from 'node:assert/strict';
import { test } from 'node:test';
import initSqlite from '@sqlite.org/sqlite-wasm';
import { ResearchIndex } from '../src/engine.js';
import { StudyIndex } from '../src/study.js';

const sqlite = await initSqlite();
const sources = [
  { id: 'alpha', doi: 'https://doi.org/10.1234/alpha', datasetKey: 'alpha-fieldwork' },
  { id: 'alpha-erratum' },
  { id: 'alpha-copy', doi: '10.1234/ALPHA' },
  { id: 'beta', doi: '10.1234/beta', datasetKey: 'beta-fieldwork' },
  { id: 'review' },
  { id: 'catalog' }
].map(source => ({
  ...source, title: source.id, kind: 'Научный источник', publisher: 'Корпус проверки',
  published: '2025-01-01', received: '2025-01-01', version: 1, filename: source.id + '.txt',
  pages: [{ label: 'С. 1', text: 'Наблюдение с первичной выборкой.' }]
}));

function open(t) {
  const index = new ResearchIndex(sqlite, { case: { title: 'Проверка' }, sources, entities: [], relations: [], events: [] });
  t.after(() => index.close());
  return index;
}

function sourceMap(study, options) {
  return new Map(study.lineage(options).sources.map(row => [row.sourceId, row]));
}

function studyOf(t) {
  const index = open(t);
  return new StudyIndex(index, { title: 'Проверка' }, [], { sources });
}

function link(study, sourceId, targetId, relation) {
  return study.linkSource({ sourceId, targetId, relation, actor: 'Рецензент', note: 'Сверено по материалам корпуса.' });
}

test('библиографические сведения дают устойчивые группы и явные зависимости', t => {
  const study = studyOf(t);
  const correction = link(study, 'alpha-erratum', 'alpha', 'corrects');
  assert.equal(link(study, 'alpha-erratum', 'alpha', 'corrects').recordedAt, correction.recordedAt);
  link(study, 'review', 'alpha', 'derived-from');
  link(study, 'review', 'beta', 'derived-from');
  link(study, 'catalog', 'alpha', 'cites');
  const current = sourceMap(study);
  assert.equal(current.get('alpha').doi, '10.1234/alpha');
  assert.equal(current.get('alpha-erratum').lineageGroup, current.get('alpha').lineageGroup);
  assert.equal(current.get('alpha-copy').lineageGroup, current.get('alpha').lineageGroup);
  assert.equal(current.get('alpha-erratum').lineageStatus, 'dependent');
  assert.equal(current.get('catalog').lineageStatus, 'unassessed');
  assert.notEqual(current.get('catalog').lineageGroup, current.get('alpha').lineageGroup);
  assert.notEqual(current.get('alpha').lineageGroup, current.get('beta').lineageGroup);
  assert.deepEqual(current.get('review').lineageRoots, ['dataset:alpha-fieldwork', 'dataset:beta-fieldwork']);
  assert.throws(() => link(study, 'alpha', 'review', 'cites'), /циклическую/);
  assert.equal(study.actions({ kind: 'linked' }).length, 4);
  const earlier = sourceMap(study, { asOf: '2025-03-01' });
  assert.equal(earlier.get('alpha').lineageGroup, 'dataset:alpha-fieldwork');
  assert.equal(earlier.get('review').lineageStatus, 'unassessed');
});

test('рецензирование записывает автора и основание, а группу выводит из цепочки источника', t => {
  const study = studyOf(t);
  link(study, 'alpha-erratum', 'alpha', 'corrects');
  const claim = study.createClaim({
    question: 'Подтверждается ли наблюдение?', statement: 'В выборке получен наблюдаемый результат.',
    horizon: 'Только выбранный корпус.', actor: 'Исследователь'
  });
  const revisionDate = new Date().toISOString().slice(0, 10);
  const review = {
    revisionDate, actor: 'Рецензент', verdict: 'supported', reasoning: 'Точная цитата подтверждает результат для заданной выборки.',
    evidence: [{
      sourceId: 'alpha-erratum', page: 1, stance: 'supports', note: 'Исправлена исходная таблица наблюдений.',
      independenceGroup: 'неправильная полная независимость'
    }]
  };
  const reviewed = study.review(claim.id, 1, review);
  assert.equal(reviewed.actor, 'Рецензент');
  assert.equal(reviewed.evidence[0].independenceGroup, 'dataset:alpha-fieldwork');
  assert.equal(reviewed.evidence[0].lineageStatus, 'dependent');
  assert.equal(reviewed.evidence[0].lineageSnapshot, true);
  assert.equal(study.actions({ kind: 'reviewed' })[0].claimId, claim.id);
  assert.equal(study.actions({ kind: 'claim-created' })[0].actor, 'Исследователь');
  assert.throws(() => study.review(claim.id, 2, {
    ...review, verdict: 'refuted', evidence: [{ ...review.evidence[0], stance: 'refutes' }]
  }), /новое обоснование/);
  assert.equal(study.claims()[0].revision, 2);
});

test('журнал сохраняет оригинальный адрес и отбрасывает несуществующие свидетельства', t => {
  const study = studyOf(t);
  const action = study.logAction({
    kind: 'observation', note: 'Издательская страница проверена.', sourceId: 'alpha', page: 1, actor: 'Хранитель'
  });
  assert.equal(action.page, 1);
  assert.deepEqual(study.actions({ kind: 'observation' }), [action]);
  assert.throws(() => study.logAction({ ...action, page: 2 }), /Фрагмент отсутствует/);
  assert.throws(() => study.logAction({ ...action, sourceId: null }), /Фрагмент отсутствует/);
  assert.deepEqual(study.actions({ asOf: '2025-01-01' }), []);
});

test('миграция сохраняет исторические заключения и метки, повторное открытие ничего не дублирует', t => {
  const index = open(t);
  index.db.exec(`
    CREATE TABLE claims (
      id TEXT PRIMARY KEY, statement TEXT NOT NULL, question TEXT NOT NULL, category TEXT NOT NULL, horizon TEXT
    );
    CREATE TABLE claim_revisions (
      claimId TEXT NOT NULL, revision INTEGER NOT NULL, revisionDate TEXT NOT NULL,
      verdict TEXT NOT NULL, reasoning TEXT NOT NULL, PRIMARY KEY (claimId, revision)
    );
    CREATE TABLE claim_evidence (
      claimId TEXT NOT NULL, revision INTEGER NOT NULL, sourceId TEXT NOT NULL, page INTEGER NOT NULL,
      stance TEXT NOT NULL, note TEXT NOT NULL, independenceGroup TEXT NOT NULL,
      PRIMARY KEY (claimId, revision, sourceId, page)
    );
    INSERT INTO claims VALUES ('legacy','Наблюдение использовано.','Что в корпусе?','Проверка','Первая выборка.');
    INSERT INTO claim_revisions VALUES ('legacy',1,'2025-03-01','limited','Исходная оценка.');
    INSERT INTO claim_evidence VALUES ('legacy',1,'alpha',1,'context','Примечание.','исходная метка');
  `);
  const metadata = { sources, links: [{
    sourceId: 'alpha-erratum', targetId: 'alpha', relation: 'corrects', note: 'Поправка к опубликованным данным.'
  }] };
  const first = new StudyIndex(index, {}, [], metadata);
  const original = first.claims()[0];
  assert.equal(original.reasoning, 'Исходная оценка.');
  assert.equal(original.actor, null);
  assert.equal(original.evidence[0].independenceGroup, 'исходная метка');
  assert.equal(original.evidence[0].lineageGroup, 'dataset:alpha-fieldwork');
  assert.equal(original.evidence[0].lineageSnapshot, false);
  const reopened = new StudyIndex(index, {}, [], metadata);
  assert.deepEqual(reopened.claims(), [original]);
  assert.equal(reopened.lineage().links.length, 1);
  assert.equal(reopened.actions().length, 0);
});

test('поздняя разметка набора данных не входит в прежний исторический срез', t => {
  const index = open(t);
  const catalogSources = sources.map(source => source.id === 'catalog' ? { ...source, doi: '10.1234/catalog' } : source);
  const study = new StudyIndex(index, {}, [], { sources: catalogSources });
  study.setBibliography('catalog', { datasetKey: 'later-review', actor: 'Хранитель' });
  const prior = sourceMap(study, { asOf: '2025-04-01' }).get('catalog');
  assert.equal(prior.doi, '10.1234/catalog');
  assert.equal(prior.datasetKey, null);
  assert.equal(sourceMap(study).get('catalog').datasetKey, 'later-review');
});
