import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import initSqlite from '@sqlite.org/sqlite-wasm';
import { answerQuestion, relatedQuestions, watchKeywords } from '../src/answer.js';
import { ResearchIndex } from '../src/engine.js';

const sqlite = await initSqlite();
const load = async name => JSON.parse(await readFile(new URL('../data/' + name + '.json', import.meta.url), 'utf8'));
const wolves = await load('wolves');
const demo = await load('demo');

function open(t, corpus) {
  const index = new ResearchIndex(sqlite, corpus);
  t.after(() => index.close());
  if (corpus.claims) {
    const rows = corpus.claims.map(c => ({ ...c, ...c.revisions.at(-1) }));
    index.study = corpus.study;
    index.claims = () => rows;
  }
  return index;
}

test('вопрос открывает существующую редакцию тезиса, включая его оценку и доказательства', t => {
  const engine = open(t, wolves);
  for (const row of engine.claims()) {
    assert.equal(answerQuestion(engine, row.question).claim, row);
    assert.equal(answerQuestion(engine, row.statement).claim, row);
  }
  for (const query of [wolves.case.title, 'Проверь, правда ли, что ВОЛК — санитар леса?', 'Можно ли назвать волка санитаром леса?', 'Проведи исследование по теме «Волк — санитар леса»']) {
    assert.equal(answerQuestion(engine, query).claim?.id, 'sanitary-label');
  }
  assert.equal(answerQuestion(engine, 'Управляет ли эхинококк поведением волков?').claim?.id, 'wolf-manipulation');
  assert.equal(answerQuestion(engine, 'What is Toxoplasma gondii?').claim?.id, 'other-wolf-parasite');
});

test('поиск по теме предлагает близкие вопросы, для мониторинга подбирает слова из текста', t => {
  const engine = open(t, wolves);
  const query = 'Могут ли паразиты управлять поведением волков?';
  assert.equal(answerQuestion(engine,query).claim,null);
  assert.ok(relatedQuestions(engine,query).length);
  assert.ok(answerQuestion(engine,'Что такое остеоартроз?').hits.length);
  assert.equal(watchKeywords(engine,wolves.case.title),'волк');
  assert.equal(watchKeywords(engine,'"переход доли"'),'"переход доли"');
  assert.deepEqual(relatedQuestions(engine,'Нептун и законы оптики'),[]);
});

test('совпадение по теме, другой вид, дополнительное условие и равные кандидаты не дают готового вывода', t => {
  const engine = open(t, wolves);
  for (const query of ['Волк', 'Волк и лось', 'Паразиты и волки', 'Медведь — санитар леса?',
    'Волк — санитар леса в Арктике?', 'Когда получили разрешение на охоту волков?']) {
    assert.equal(answerQuestion(engine, query).claim, null, query);
  }
  const [row] = engine.claims();
  engine.claims = () => [row, { ...row, id:'copy' }];
  assert.equal(answerQuestion(engine, row.question).claim, null);
  assert.equal(answerQuestion(engine, wolves.case.title).claim, null);
});

test('статическая база ищет страницы по вопросу, не придумывая оценку', t => {
  const engine = open(t, demo);
  const { claim, hits } = answerQuestion(engine, 'Когда «Меридиан» приобрёл долю в Северном терминале?');
  assert.equal(claim, null);
  assert.ok(hits.some(hit => hit.id === 'registry-extract'));
  assert.equal(new Set(hits.map(hit => hit.id + ':' + hit.page)).size, hits.length);
  for (const hit of hits) {
    const citation = engine.citation(hit.id, hit.page);
    assert.equal(citation.label, hit.label);
    assert.equal(citation.title, hit.title);
    assert.ok(hit.snippet.includes('\x01'));
  }
  assert.deepEqual(answerQuestion(engine, 'Найди "последней подписи"').hits, engine.search({ query:'"последней подписи"' }));
  for (const query of ['"подписи последней"', '  ', '[*] ???', 'Какова масса Нептуна?']) {
    assert.deepEqual(answerQuestion(engine, query), { claim:null, hits:[] });
  }
});

test('новый документ можно найти сразу после импорта, в том числе по английскому вопросу', t => {
  const engine = open(t, demo);
  const question = 'Where are the orbital sensors?';
  assert.equal(answerQuestion(engine, question).hits.length, 0);
  engine.addSource({ ...demo.sources[0], id:'added', title:'Наблюдения', digest:'added',
    pages:[{ label:'Раздел 1', text:'An orbital sensor is in storage.' },
      { label:'Раздел 2', text:'Сроки установки датчиков изменились.' }] });
  const [hit] = answerQuestion(engine, question).hits;
  assert.equal(hit.id, 'added');
  assert.equal(hit.page, 1);
  assert.equal(answerQuestion(engine, 'Какие сроки установки датчиков?').hits[0].page, 2);
});
