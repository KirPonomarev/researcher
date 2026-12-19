import test from 'node:test';
import assert from 'node:assert/strict';
import { matchingRows, collection } from '../src/collection.js';
import { records } from '../src/navigation.js';

const rows = [
  { id:'one', title:'Первый тезис', subtitle:'Заражённый лось', mark:'claim:one' },
  { id:'two', title:'Второй тезис', keywords:'Передача данных', mark:'claim:two' }
];

test('Фильтр списка учитывает ё, слова в разных полях и тип закладки', () => {
  const saved = new Set(['claim:two','source:one']);
  assert.deepEqual(matchingRows(rows,'лось ЗАРАЖЕННЫЙ первый',false,saved),[rows[0]]);
  assert.deepEqual(matchingRows(rows,'тезис',true,saved),[rows[1]]);
  assert.deepEqual(matchingRows(rows,'передача',true,saved),[rows[1]]);
  assert.deepEqual(matchingRows(rows,'лось',true,saved),[]);
});

test('Записи в поиске и закладках различают одинаковые ID из разных разделов', () => {
  const engine = { claims:()=>[{ id:'abc', question:'Вопрос' }], sources:()=>[{id:'abc',title:'Статья'}],
    entities:()=>[{id:'abc',name:'Автор'}] };
  assert.deepEqual(records(engine).map(r=>r.id),['claim:abc','source:abc','entity:abc']);
  delete engine.claims;
  assert.deepEqual(records(engine).map(r=>r.id),['source:abc','entity:abc']);
});

test('Список экранирует имена и открывает только активный документ', () => {
  const opened = [];
  const unsafe = { ...rows[0], title:'<script>1</script>', id:'" onclick="1', mark:'"><img src=x>' };
  const page = collection({ key:'sources', title:'Документы', rows:[unsafe,rows[1]], selected:'two',
    render:row => { opened.push(row.id); return 'Страница'; } });
  assert.doesNotMatch(page,/<script>|<img| onclick="1/);
  assert.match(page,/&lt;script&gt;/);
  assert.deepEqual(opened,['two']);
});
