import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalWorkspace } from '../research-core/workspace/local-workspace.mjs';
import { WorkspaceCatalog } from '../research-core/workspace/workspace-catalog.mjs';
import { exportBackup } from '../research-core/workspace/workspace-backup.mjs';
import { localRoutes, ModelRouter, chatProvider } from '../research-core/model-router.mjs';
import { localReviewer } from '../research-core/review.mjs';
import { sensitivity } from '../src/sensitivity.js';
import { hash } from '../research-core/protocol.mjs';

const corpus = JSON.parse(readFileSync(new URL('../data/wolves.json',import.meta.url)));
const artifacts = fileURLToPath(new URL('../data/artifacts/',import.meta.url));
const one = { ids: ['wolf-selection'], limits: { rounds: 1 } };

test('Профиль запрещает внешний резерв. Три отказа дают минутную паузу без лишнего списания', async t => {
  const routes = structuredClone(localRoutes);
  routes.skeptic.unshift({ provider:'transport', model:'test', maxCost:0 });
  let now = 0;
  let calls = 0;
  const providers = { transport:chatProvider(async () => {
    calls++;
    throw Object.assign(new Error('offline'), { notDelivered:true });
  }) };
  assert.throws(() => new ModelRouter({ routes, providers, profile:'isolated' }), /локальные/);
  const router = new ModelRouter({ routes, providers, clock:() => now });
  const { w } = setup(t, { router });
  for (let i = 0; i < 4; i++) {
    const result = await w.lab.execute(w.lab.prepare(one));
    assert.equal(result.state, 'completed');
    assert.equal(result.receipts.filter(r => r.provider === 'transport').length, i === 3 ? 0 : 1);
  }
  assert.equal(calls, 3);
  now += 60_000;
  await w.lab.execute(w.lab.prepare(one));
  assert.equal(calls, 4);
});
function setup(t, options = {}) {
  const directory = mkdtempSync(join(tmpdir(),'research-lab-'));
  const config = { directory, corpus, artifacts, ...options };
  const handles = new Set();
  const open = () => {
    const w = new LocalWorkspace(config);
    handles.add(w);
    return w;
  };
  t.after(() => {
    for (const w of handles) w.close();
    rmSync(directory, { recursive:true, force:true });
  });
  const w = open();
  return { w, directory, reopen() { w.close(); handles.delete(w); return open(); } };
}

function routed(roles, invoke, fallback = false, maxCost = 0) {
  const routes = structuredClone(localRoutes);
  for (const role of roles) {
    routes[role] = [{ provider: 'exam', model: 'test-' + role, maxCost }, ...(fallback ? routes[role] : [])];
  }
  return new ModelRouter({ routes, providers: { exam: { mode:'fixture', invoke } } });
}

test('дело о волках · поиск, два раунда, остановка, воспроизведение и независимость редакции', async t => {
  const { w } = setup(t);
  const claims = w.study.claims();
  const run = await w.lab.execute(w.lab.prepare({ limits: { rounds: 3 } }));
  assert.equal(run.state, 'completed',run.error);
  assert.equal(run.receipts.length, 60);
  assert.deepEqual(run.result.map(r => r.verdict), ['undefined','supported','limited','limited','unproven','supported']);
  assert.ok(run.result.every(r => r.rounds === 2 && r.stop === 'stable'));
  assert.ok(run.result[4].concerns.some(c => c.includes('перенос')));
  assert.ok(run.packet.branches.every(b => b.searches.length === 3));
  assert.ok(run.packet.branches.some(b => b.passages.some(p => p.material === 'original')));
  assert.ok(run.packet.branches[3].links.some(l => l.relation === 'corrects'));
  for (const b of run.packet.branches) for (const p of b.passages) {
    const text = w.index.citation(p.sourceId,p.page).text;
    assert.equal(text.slice(p.offset,p.offset + p.quote.length),p.quote);
  }
  assert.ok((await w.lab.replay(run.id)).matched);
  assert.deepEqual(w.study.claims(),claims);
  assert.deepEqual(w.reports(),[]);
  const root = run.packet.branches[3].refs.find(ref => ref.sourceId === 'joly-2004').roots[0];
  const impact = sensitivity(run.packet.branches,root);
  assert.equal(impact.filter(row => row.affected).length,2);
  assert.equal(impact[3].removed.length,3);
  assert.equal(impact[3].withoutSupport,true);
  assert.equal(impact[1].affected,false);
});

test('принятие атомарно, журнал и отзыв сохраняются в досье и резервной копии', async t => {
  const { w,directory } = setup(t);
  const before = w.publish();
  const run = await w.lab.execute(w.lab.prepare(one));
  const input = { claimId: one.ids[0], actor:'Редактор',note:'Сверены выдержки.' };
  const changed = w.lab.accept(run.id,input);
  assert.equal(changed.revision,2);
  assert.throws(() => w.lab.accept(run.id,input), /Изменились/);
  const after = w.publish();
  assert.equal(after.snapshot.reviews[0].signature,run.signature);
  assert.ok(after.markdown.includes(run.id));
  assert.equal(w.report(before.id).snapshot.reviews.length,0);
  const catalog = new WorkspaceCatalog({directory});
  t.after(() => catalog.close());
  w.monitor.subscribe({route:'archive',query:'волк',intervalMin:15});
  const backup = exportBackup(w);
  const restored = catalog.open(catalog.restore(backup).id);
  assert.equal(restored.report(after.id).digest,after.digest);
  assert.ok((await restored.lab.replay(run.id)).matched);
  assert.equal(restored.monitor.summary().watches[0].enabled,0);
  assert.equal(restored.verify().ok,true);
  const step = backup.payload.tables.lab_steps[0];
  step.receipt = step.receipt.replace('local','other');
  backup.sha256 = hash(backup.payload);
  assert.throws(() => catalog.restore(backup),/проверку/);
});

test('конкурентные роли получают изолированный контекст. Синтез видит всех троих', async t => {
  const inputs = [];
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const router = routed(['researcher','skeptic','methodologist','synthesis'],async ({input, model}) => {
    inputs.push(input);
    if (inputs.length === 3) release();
    await barrier;
    return { output:await localReviewer(input),model };
  });
  const { w } = setup(t,{router});
  const run = await w.lab.execute(w.lab.prepare({ ...one,limits:{rounds:1, timeout:800} }));
  assert.equal(run.state,'completed');
  for (const input of inputs.slice(0,3)) {
    assert.deepEqual(input.prior,[]);
    assert.deepEqual(input.annotations,[]);
    assert.ok(!JSON.stringify(input).includes('verdict'));
    assert.ok(!JSON.stringify(input).includes('reasoning'));
  }
  assert.equal(inputs[3].prior.length,3);
  assert.throws(() => w.lab.accept(run.id,{claimId:one.ids[0],actor:'a',note:'b'}),/рабочий запуск/);
});

test('сбой и перезапуск сохраняют готовые ответы. Таймаут не становится молчаливым голосом', async t => {
  let failed = false;
  const router = routed(['skeptic'],async ({ input, model, signal }) => {
    if (!failed) {
      failed = true;
      return new Promise((_,reject) => signal.addEventListener('abort', () => reject(new Error('abort'))));
    }
    return { output:await localReviewer(input), model };
  });
  const { w,reopen } = setup(t,{router});
  const run = await w.lab.execute(w.lab.prepare({...one,limits:{rounds:1,timeout:80}}));
  assert.equal(run.state,'waiting');
  assert.equal(run.receipts.length,3);
  assert.equal(run.receipts.find(r => r.key==='skeptic/1').state,'timeout');
  const recovered = reopen();
  const done = await recovered.lab.execute(run.id);
  assert.equal(done.state,'completed');
  assert.equal(done.receipts.length,6);
  assert.equal(done.receipts.filter(r => r.key==='researcher/1').length,1);
  assert.ok((await recovered.lab.replay(done.id)).matched);
});

test('подмена цитаты остановлена, явный резервный маршрут записан',async t=>{
  const fake = async ({input, model}) => ({
    model, output: { ...await localReviewer(input), citations:[{key:input.passages[0].key,quote:'Вымышленная цитата из документа'}] }
  });
  const { w } = setup(t,{router:routed(['skeptic'],fake)});
  const blocked = await w.lab.execute(w.lab.prepare(one));
  assert.equal(blocked.state,'waiting');
  assert.match(blocked.error,/цитата/);
  w.lab.router = routed(['skeptic'],fake,true);
  const done = await w.lab.execute(w.lab.prepare(one));
  assert.equal(done.state,'completed');
  assert.deepEqual(done.receipts.filter(r=>r.key==='skeptic/1').map(r=>[r.provider,r.state]),[['exam','error'],['local','done']]);
});

test('бюджет резервируется до вызова. Неопределённая доставка запрещает двойное списание',async t=>{
  let calls=0;
  const routes = structuredClone(localRoutes);
  routes.skeptic.unshift({provider:'adapter', model:'model', maxCost:10});
  const router = new ModelRouter({routes,providers:{adapter:chatProvider(async () => { calls++; throw new Error('dropped'); })}});
  const { w } = setup(t,{router});
  const stopped = await w.lab.execute(w.lab.prepare(one));
  assert.equal(stopped.state,'blocked');
  assert.equal(calls,0);
  const run = await w.lab.execute(w.lab.prepare({...one, limits:{budget:10}}));
  assert.equal(run.state,'blocked');
  assert.equal(calls,1);
  assert.ok(run.receipts.some(step => step.state === 'ambiguous'));
  await assert.rejects(w.lab.execute(run.id));
  assert.equal(calls,1);
});

test('просроченный исполнитель теряет право записи даже после повторного захвата', async t => {
  let clock = 0;
  const { w } = setup(t,{clock:()=>clock});
  const id = w.lab.prepare(one);
  const first = w.lab.store.acquire(id);
  const steps = w.lab.store.forBranch(first,one.ids[0]);
  const attempt = steps.start({key:'researcher/1',mode:'rules',prompt:'sample',maxCost:0});
  assert.throws(()=>w.lab.store.acquire(id),/выполняется/);
  clock += 91000;
  assert.equal(w.lab.store.read(id).state,'interrupted');
  const run = await w.lab.execute(id);
  assert.equal(run.state,'completed');
  assert.throws(()=>steps.finish(attempt,{state:'done',output:{}}),/истекло/);
  assert.equal(w.verify().ok,true);
});

test('новая версия протокола или изменившийся корпус требуют повторной проверки', async t => {
  const { w } = setup(t);
  const run = await w.lab.execute(w.lab.prepare(one));
  const original = run.packet.branches[0].plan;
  const input = {claimId:one.ids[0],actor:'a',note:'b'};
  assert.throws(()=>w.lab.savePlan(one.ids[0],{...original,parentId:one.ids[0]}), /цикл/);
  w.lab.savePlan(one.ids[0],{...original,design:'proxy'});
  assert.throws(()=>w.lab.accept(run.id,input), /Изменились/);
  const next=await w.lab.execute(w.lab.prepare(one));
  assert.equal(next.result[0].verdict,'limited');
  w.study.setBibliography('hoy-2022',{datasetKey:'isle-royale'});
  assert.throws(()=>w.lab.accept(next.id,input),/Изменились/);
  assert.ok((await w.lab.replay(run.id)).matched);
});

test('после закрытия открытого дела истёкший локальный запуск восстанавливается без ручной пересборки',async t=>{
  let time = 0;
  const {w,reopen} = setup(t,{clock:()=>time});
  const id = w.lab.prepare(one);
  w.lab.store.acquire(id);
  const next = reopen();
  assert.equal(await next.lab.recoverLocal(),undefined);
  time += 91000;
  assert.equal((await next.lab.recoverLocal()).state,'completed');
  assert.equal(await next.lab.recoverLocal(),undefined);
  assert.equal(next.lab.store.read(id).receipts.length,5);
});
