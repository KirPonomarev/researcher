import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceCatalog } from '../research-core/workspace/workspace-catalog.mjs';
import { exportBackup } from '../research-core/workspace/workspace-backup.mjs';
import { candidate, europePMC } from '../research-core/discovery.mjs';
import { hash } from '../research-core/protocol.mjs';

function open(t) {
  const directory = mkdtempSync(join(tmpdir(),'research-discovery-'));
  const catalog = new WorkspaceCatalog({directory});
  const w = catalog.open(catalog.create({ title:'Вода',question:'Сколько воды поступает в реку? Как меняется поток?' }).id);
  t.after(() => { catalog.close(); rmSync(directory,{recursive:true,force:true}); });
  return { w, catalog };
}
const item = { title:'Река и поток воды',doi:'10.1101/record',pubYear:'2024',abstractText:'Аннотация' };
const feed = { route:'feed',query:'local.atom',items:[item] };

test('каталог, цитирующие и цитируемые работы · адреса запроса и предел страницы',async()=>{
  for (const [route,format,key] of [['search','resultList','result'],['citations','citationList','citation'],['references','referenceList','reference']]) {
    const data = await europePMC(route,'15232731',async url=>{
      assert.equal(url.host,'www.ebi.ac.uk');
      if (route !== 'search') assert.ok(url.pathname.endsWith('MED/15232731/'+ route));
      const row = {...item,commentCorrectionList:{commentCorrection:[{type:'Erratum in',reference:'2021'}]}};
      return Response.json({hitCount:80,[format]:{[key]:Array(28).fill(row)}});
    });
    assert.equal(data.total,80);
    assert.equal(data.items.length,25);
    assert.ok(data.items[0].warning);
  }
  await assert.rejects(europePMC('references','another.domain/'),/PMID/);
  assert.equal(candidate({title:'Документ',url:'javascript:foo'},'feed').url,null);
});

test('RSS · дубль, обязательное решение, исправление, новая версия без автоматического одобрения',async t=>{
  const { w } = open(t);
  const monitor = w.monitor;
  const first = await monitor.search(feed);
  assert.equal(first.items.length,1);
  assert.equal((await monitor.search(feed)).events[0].duplicates,1);
  assert.equal(w.index.sources().length,0);
  const id = first.items[0].id;
  assert.throws(()=>monitor.screen(id,{decision:'included',reason:''}),/причину/);
  const row = monitor.screen(id,{decision:'included',reason:'Проверить оригинал.'}).items[0];
  assert.throws(()=>monitor.screen(id,{decision:'included',reason:'Ещё раз'}),/рассмотрен/);
  assert.equal(w.index.search({query:'поток'})[0].method,'metadata');
  assert.equal(w.study.claims().length,0);
  const next = await monitor.search({...feed,items:[{...item,title:'Поправка к сведениям о реке'}]});
  assert.equal(next.items[0].sourceId,row.sourceId);
  assert.equal(next.items[0].content.warning,true);
  monitor.screen(next.items[0].id,{decision:'included',reason:'Исправлен заголовок.'});
  assert.equal(w.index.versions(row.sourceId).length,2);
  assert.equal(new Set(w.study.lineage().sources.map(i=>i.lineageGroup)).size,1);
  const other = await monitor.search({...feed,items:[{...item,title:'Другое',doi:'10.1234/other'}]});
  monitor.screen(other.items[0].id,{decision:'excluded',reason:'Другой водоём.'});
  assert.equal(w.study.actions({kind:'excluded'}).length,1);
  assert.equal(w.index.sources().length,2);
});

test('периодический локальный поиск переносит только затронутые тезисы в повторную проверку',async t=>{
  const { w } = open(t);
  assert.equal(w.lab.summary().drafts.length,2);
  const claim = w.study.createClaim({question:'Как меняется поток?',statement:'Поток меняется.',horizon:'Первые 10 лет'});
  const plan = w.lab.summary().branches[0].plan;
  w.lab.savePlan(claim.id,{...plan,queries:['поток','уровень','река']});
  w.study.createClaim({question:'Есть ли снег?',statement:'Есть снег.',horizon:'Зима'});
  let clock = Date.now();
  const monitor = w.monitor;
  monitor.clock = ()=>clock;
  monitor.subscribe({route:'archive',query:'поток',intervalMin:15,rerun:true});
  await monitor.tick();
  const result = await monitor.search(feed);
  monitor.screen(result.items[0].id,{decision:'included',reason:'Сверить'});
  clock += 900001;
  await Promise.all([monitor.tick(),monitor.tick()]);
  const runs = w.lab.store.list();
  assert.equal(runs.length,1);
  const run = w.lab.store.read(runs[0].id);
  assert.equal(run.state,'completed');
  assert.equal(run.result.length,1);
  assert.equal(run.result[0].id,claim.id);
  assert.equal(run.result[0].verdict,'unproven');
  assert.equal(run.packet.branches[0].candidates.length,1);
  assert.equal(w.study.claims()[0].revision,1);
  clock += 900001;
  await monitor.tick();
  assert.equal(w.lab.store.list().length,1);
  assert.equal(w.verify().ok,true);
});

test('мониторинг каталога включается явно, фиксирует отказы и возобновляется по расписанию',async t=>{
  const { w }=open(t);
  let count=0;
  let clock=100;
  const monitor = w.monitor;
  monitor.clock = ()=>clock;
  monitor.lookup=async ()=>{
    if (++count === 1) throw new Error('Временный отказ');
    return {total:1,items:[candidate(item,'Europe PMC')]};
  };
  const input={route:'search',query:'freshwater',intervalMin:60};
  await assert.rejects(monitor.search(input),/Подтвердите/);
  assert.throws(()=>monitor.subscribe(input),/подтвердите/);
  const job=monitor.subscribe({...input,consent:true}).watches[0];
  await assert.rejects(monitor.tick(),/отказ/);
  assert.match(monitor.summary().events[0].error,/отказ/);
  await monitor.tick();
  assert.equal(count,1);
  clock+=3600001;
  await monitor.tick();
  assert.equal(monitor.summary().items.length,1);
  monitor.pause(job.id);
  clock+=3600001;
  await monitor.tick();
  assert.equal(count,2);
});

test('архив версии 1 без таблиц лаборатории открывается в новой копии',t=>{
  const { w, catalog }=open(t);
  const old=exportBackup(w);
  old.payload.version=1;
  for (const key of Object.keys(old.payload.tables)) if (/^(lab_|watch_|discovery_|port_batches)/.test(key)) delete old.payload.tables[key];
  old.sha256=hash(old.payload);
  const restored=catalog.open(catalog.restore(old).id);
  assert.ok(restored.verify().ok);
  assert.deepEqual(restored.lab.store.list(),[]);
});

test('подключаемый адаптер возвращает предложения с курсором, повторный ответ не удваивает очередь',async t=>{
  const { w } = open(t);
  const { ResearchPorts } = await import('../research-core/ports.mjs');
  const port = 'telegram-discovery';
  const ask = {question:'Новые сообщения',consent:true};
  await assert.rejects(w.bridge.poll(port,ask),/выключен/);
  const seen = [];
  w.bridge.ports = new ResearchPorts({ [port]: { async run(request) {
    seen.push(request.cursor);
    return {cursor:request.cursor ? null : 'next',items:[{kind:'channel-post',externalId:'notice-1',
      title:'Локальный тест адаптера',summary:'Контрольный текст.'}]};
  } } });
  await assert.rejects(w.bridge.poll(port,{...ask,consent:false}),/разрешить/);
  const deliveries = await Promise.allSettled([w.bridge.poll(port,ask),w.bridge.poll(port,ask)]);
  assert.equal(deliveries.filter(outcome=>outcome.status==='fulfilled').length,1);
  assert.equal((await w.bridge.poll(port,ask)).added,0);
  assert.equal((await w.bridge.poll(port,ask)).state,'complete');
  assert.equal(seen.at(-1),'next');
  assert.equal(w.monitor.summary().items.length,1);
  assert.equal(w.index.sources().length,0);
  assert.equal(w.verify().ok,true);
});
