import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportPdf } from '../bot/pdf.mjs';
import { evidenceIndex, formatReport } from '../bot/research.mjs';

const source = { title:'Дневник экспедиции', claim:'Указана дата.', quote:'19 ноября', date:'1941-11-19' };
const base = { question:'Когда прибыла экспедиция?', summary:'Сведения предварительные.', date:'2026-12-19',
  queries:['путевой дневник'], gaps:['Нужен оригинал документа.'], claims:[] };

async function render(report) {
  const bytes = await reportPdf(report);
  assert.ok(Buffer.isBuffer(bytes));
  const pdf = bytes.toString('latin1');
  assert.match(pdf,/^%PDF-/);
  assert.match(pdf,/%%EOF\s*$/);
  assert.match(pdf,/\/FontFile2\b/);
  assert.match(pdf,/\/ToUnicode\b/);
  return pdf;
}

test('PDF and chat cite the same sources and keep unsafe links out of the document', async () => {
  const long = 'https://example.org/' + 'a'.repeat(220);
  const claims = ['https://example.org/diary?utm_source=feed','https://example.org/diary#p10',
    'file:///tmp/secret','javascript:alert(1)','https://user:pass@example.org',long].map(url => ({ ...source,url }));
  const report = { ...base,claims,changed:true,delta:'Добавлена ещё одна запись.' };
  const { findings,citations } = evidenceIndex(claims);
  assert.deepEqual(findings.map(f => f.number),[1,1,2]);
  const chat = formatReport(report,true,{inline:true});
  const pdf = await render(report);
  const links = [...pdf.matchAll(/\/URI \(([^)]+)\)/g)].map(m => m[1]);
  assert.deepEqual([...new Set(links)],['https://example.org/diary',long]);
  for (const url of citations.keys()) assert.ok(chat.includes(url));
  assert.doesNotMatch(pdf,/\/JavaScript|\/Launch|\/EmbeddedFile|\/OpenAction/);
});

test('PDF paginates a long review with Cyrillic and preserves its last source', async () => {
  const url = 'https://example.org/report';
  const claims = Array.from({length:24},(_,n) => ({
    ...source, url, claim:'Запись № ' + (n+1), quote:'В архиве сохранились полевые записи. '.repeat(9)
  }));
  const pdf = await render({ ...base,claims,reviews:{
    researcher:['Аргумент.'],skeptic:['Возражение.'],method:['Методика.']
  } });
  assert.ok(pdf.match(/\/Type \/Page\b/g).length > 1);
  assert.ok(pdf.includes('/URI (' + url + ')'));
});

test('chat and inconclusive reports export without attributing sources', async () => {
  for (const report of [base,{ ...base,chat:true,claims:[{...source,url:'https://example.org/unused'}] }]) {
    assert.doesNotMatch(await render(report),/\/URI\b/);
  }
});

test('PDF rejects oversized and malformed inputs without disclosing their contents', async () => {
  for (const report of [{question:'private'}, { ...base,summary:'я'.repeat(1024*1024) }]) {
    await assert.rejects(reportPdf(report),{message:'Не удалось подготовить PDF.'});
  }
});

test('Фото · ссылки на кандидатов вынесены из списка подтверждённых источников', async () => {
  const url = 'https://example.org/possible';
  const report = { ...base,visual:{searched:true,matches:[
    {url,title:'Кандидат'}, {url:'javascript:alert(1)'}, {url:'file:///tmp/secret'}
  ]} };
  const chat = formatReport(report,true,{inline:true});
  assert.match(chat,/визуальной сверки/);
  assert.doesNotMatch(chat,/Источники|javascript:|file:/);
  const pdf = await render(report);
  assert.ok(pdf.includes('/URI (' + url + ')'));
  assert.doesNotMatch(pdf,/javascript:|file:/);
});
