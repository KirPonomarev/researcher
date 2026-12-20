import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import initSqlite from '@sqlite.org/sqlite-wasm';
import { ResearchIndex } from '../src/engine.js';
import { StudyIndex } from '../src/study.js';
import { prepareSeed } from '../research-core/workspace/seed-corpus.mjs';
import { answerQuestion } from '../src/answer.js';
import { changeNote, connectHistory, historyLimit, reduceHistory } from '../src/inquiry/history.js';
import { caseScope, demoCase, importKey, scopedImports } from '../src/inquiry/cases.js';
import { dependencies, dossierFor, textReport } from '../src/inquiry/evidence.js';
import { report, strength } from '../src/ask-view.js';
import { historyView } from '../src/inquiry/navigation.js';

const sqlite = await initSqlite();
const seed = JSON.parse(readFileSync(new URL('../data/wolves.json',import.meta.url)));
const artifacts = fileURLToPath(new URL('../data/artifacts',import.meta.url));
function open(t) {
  const corpus = prepareSeed(seed,artifacts,()=>{});
  const engine = new ResearchIndex(sqlite,corpus);
  t.after(()=>engine.close());
  const study = new StudyIndex(engine,corpus.study,corpus.claims,{
    sources:corpus.sources,links:corpus.sourceRelations
  });
  const rows = study.claims();
  engine.claims = () => rows;
  engine.study = corpus.study;
  return engine;
}

test('Вход по старой ссылке сохраняет демо терминала, выбор дела имеет приоритет',()=>{
  const catalog=JSON.parse(readFileSync(new URL('../data/catalog.json',import.meta.url)));
  const read = path=>demoCase(new URL(path,'https://example.test/researcher/'),catalog);
  assert.equal(read(''),'wolves');
  assert.equal(read('#ask'),'wolves');
  assert.equal(read('#timeline'),'terminal');
  assert.equal(read('?case=wolves#sources/hoy-2022'),'wolves');
  assert.equal(read('?case=terminal'),'terminal');
  assert.equal(caseScope({localWorkspace:true},'wolves'),'local:wolves');
  assert.equal(caseScope({demoCase:'wolves'}),'demo:wolves');
  assert.equal(caseScope({demoCase:'terminal'}),'current');
});

test('Отдельные импорты не смешиваются с архивом предыдущей версии',()=>{
  const records = [{source:{id:'old',version:1}},
    {scope:'demo:wolves',source:{id:'v2',version:2}},
    {scope:'demo:wolves',source:{id:'v1',version:1}}];
  assert.deepEqual(scopedImports(records,'current').map(v=>v.source.id),['old']);
  assert.deepEqual(scopedImports(records,'demo:wolves').map(v=>v.source.id),['v1','v2']);
  assert.equal(importKey('current','id'),'id');
  assert.notDeepEqual(importKey('demo:wolves','id'),importKey('current','id'));
});

const record = (query,at=1)=>({type:'record',row:{query,at,privateText:'не сохранять',count:3}});
test('История ограничена, сохраняет только метаданные и устраняет дубли',()=>{
  let h = reduceHistory({rows:[{},null,0, {at:-1,query:'a'}]});
  assert.deepEqual(h.rows,[]);
  for(let i=0;i<100;i++) h=reduceHistory(h,record('Запрос '+i,i+1));
  assert.equal(h.rows.length,historyLimit);
  assert.equal(h.rows.at(-1).query,'Запрос 40');
  h=reduceHistory(h,record('  запрос   42  ',120));
  assert.deepEqual(h.rows[0],{query:'запрос   42',at:120,claimId:'',revision:0,count:3});
  assert.equal(h.rows.filter(r=>r.query.endsWith('42')).length,1);
  assert.equal(reduceHistory(h,{type:'forget',query:'ЗАПРОС 42'}).rows.length,59);
});

test('Две вкладки не возвращают удалённое и соблюдают паузу в одном деле',async()=>{
  const db=new Map();
  const storage={
    get:(_,key)=>db.get(JSON.stringify(key)),
    update:(_,key,fn)=>{
      const k=JSON.stringify(key),next=fn(db.get(k));
      db.set(k,next);
      return next;
    }
  };
  const connect=scope=>connectHistory(storage,scope,assert.fail);
  const a=await connect('one'),b=await connect('one'),c=await connect('two');
  await a.apply(record('первый'));await b.apply(record('второй'));
  assert.equal(b.value.rows.length,2);
  await a.apply({type:'clear'}); await b.apply(record('третий'));
  assert.deepEqual(b.value.rows.map(v=>v.query),['третий']);
  await a.apply({type:'pause',value:true}); await b.apply(record('не записывать'));
  assert.equal(b.value.rows.length,1);
  assert.equal(b.value.paused,true);
  assert.deepEqual(c.value.rows,[]);
});

test('При недоступной базе остаётся временная история и предупреждение',async()=>{
  let warnings=0;
  const h=await connectHistory({get:()=>null,update:()=>{throw new Error('quota')}},'q',()=>warnings++);
  await h.apply(record('<b>текст</b>'));
  assert.equal(warnings,1);
  assert.equal(h.durable,false);
  assert.match(historyView({history:h}),/&lt;b&gt;текст/);
  assert.equal((await connectHistory(null,'q')).durable,false);
});

test('Повтор запроса различает новую редакцию, другой тезис и изменение числа совпадений',()=>{
  const prev={claimId:'a',revision:1};
  assert.match(changeNote(prev,{claim:{id:'a',revision:2,evidence:[]}}),/с 1 на 2/);
  assert.match(changeNote(prev,{claim:null,hits:[]}),/Прежняя/);
  assert.match(changeNote({claimId:'',revision:0,count:7},{hits:[]}),/с 7 до 0/);
  assert.equal(changeNote({claimId:'',revision:0,count:0},{hits:[]}), '');
});

test('Синонимы из протокола однозначны, уточнение за пределами дела не подменяется оценкой',t=>{
  const engine=open(t);
  for(const [id,plan] of Object.entries(engine.study.hypotheses)){
    for(const alias of plan.aliases)assert.equal(answerQuestion(engine,alias).claim?.id,id);
  }
  assert.equal(answerQuestion(engine,'Каких лосей волки выбирают чаще на Алтае?').claim,null);
});

test('Короткая формулировка не разрешает спор двух тезисов с одинаковым вопросом',t=>{
  const engine=open(t);
  const row=engine.claims().find(item=>item.id==='wolf-selection');
  engine.claims=()=>[row,{...row,id:'duplicate',question:row.question.toUpperCase()}];
  const query=engine.study.hypotheses[row.id].aliases[0];
  const result=answerQuestion(engine,query);
  assert.equal(result.claim,null);
  assert.ok(result.hits.length);
});

test('У статической сборки и отчёта одни и те же фрагменты с адресами и номерами',t=>{
  const engine=open(t);
  const query='Каких лосей волки выбирают чаще?';
  const claim=answerQuestion(engine,query).claim;
  const dossier=dossierFor(engine,query,claim);
  const [s]=dossier.sources;
  assert.equal(dossier.sources.length,1);
  assert.equal(s.passages.length,3);
  assert.equal(s.digest.length,64);
  assert.equal(s.passages[0].text,engine.citation(s.id,s.passages[0].page).text);
  const markup=report({dossier},false);
  assert.equal((markup.match(/class="ask-passage"/g)||[]).length,3);
  assert.doesNotMatch(markup,/data-action="jump"/);
  assert.equal((textReport(dossier).match(/\[1\]/g)||[]).length,1);
  assert.equal(dependencies(dossier)[0].withoutSupport,true);
  assert.match(strength({dossier}),/исчезли/);
  assert.equal(seed.sources.find(v=>v.artifact).digest,undefined);
});

test('Поправка и статья учитываются совместно, расчёт оставляет решение прежним',t=>{
  const engine=open(t);
  const claim=engine.claims().find(c=>c.id==='lung-parasite');
  const dossier=dossierFor(engine,claim.question,claim);
  const before=structuredClone(dossier);
  const numbers=dossier.sources.filter(s=>s.id.startsWith('joly-')).map(s=>s.number);
  assert.equal(numbers.length,2);
  assert.ok(dependencies(dossier).some(row=>numbers.every(n=>row.sourceNumbers.includes(n))));
  assert.deepEqual(dossier,before);
});

test('Экспорт отклоняет пропавшую страницу или смену версии',t=>{
  const engine=open(t);
  const claim=engine.claims()[1];
  for (const change of [{page:9999},{version:7},{digest:'other'}]){
    const invalid=structuredClone(claim);
    Object.assign(invalid.evidence[0],change);
    assert.throws(()=>dossierFor(engine,claim.question,invalid),/Версией|версией/);
  }
});
