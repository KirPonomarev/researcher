import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLibrary, validateCase, validateCatalog } from '../research-core/workspace/case-library.mjs';
import { WorkspaceCatalog } from '../research-core/workspace/workspace-catalog.mjs';
import { LocalWorkspace } from '../research-core/workspace/local-workspace.mjs';
import { exportBackup } from '../research-core/workspace/workspace-backup.mjs';
import { runStudy } from '../research-core/workspace/study-session.mjs';
import { assessment, contextFor } from '../research-core/review.mjs';
import { answerQuestion } from '../src/answer.js';
import { demoCase, caseURL, caseScope, exampleQuestion } from '../src/inquiry/cases.js';
import { dependencies, dossierFor } from '../src/inquiry/evidence.js';
import { distributeLibrary } from '../scripts/distribute-library.mjs';

const library = readLibrary();
const shigir = library.entries.find(item => item.key === 'shigir');
function setup(t, overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'study-library-'));
  const config = { directory, seeds:library.seeds, artifacts:library.artifacts, ...overrides };
  const catalog = new WorkspaceCatalog(config);
  t.after(() => {
    catalog.close();
    rmSync(directory, { recursive:true, force:true });
  });
  return { directory, catalog, config };
}

test('Каталог отклоняет неоднозначные записи и выход за пределы пакета', () => {
  for (const bad of [{key:'wolves'}, {file:'demo.json'}, {studyId:'wolf-moose-evidence'},
    {key:'../case'}, {file:'../file.json'}, {artifacts:['../file.pdf']}, {file:'catalog.json'}]) {
    const data = structuredClone(library.catalog);
    Object.assign(data.cases.find(item => item.key === 'shigir'),bad);
    assert.throws(() => validateCatalog(data), /Каталог исследований/);
  }
  assert.throws(() => validateCatalog({...library.catalog,defaultCase:'missing'}));
});

test('До сборки проверяются ссылки протокола, уникальность вопросов и опись оригиналов', () => {
  const broken = edit => {
    const copy = structuredClone(shigir.corpus);
    edit(copy);
    assert.throws(() => validateCase(shigir,copy));
  };
  broken(c => c.study.id = 'mismatch');
  broken(c => c.sources[0].artifact = 'private.pdf');
  broken(c => c.study.hypotheses.discovery.parentId = 'absent');
  broken(c => c.study.hypotheses['carving-date'].parentId = 'world-record');
  broken(c => c.study.hypotheses.meaning.aliases.push(c.claims[0].question));
  broken(c => c.study.hypotheses.discovery.queries.pop());
});

test('Адрес примера открывает только подготовленный вопрос из публичного дела', () => {
  const index = { demoCase:shigir.key, study:shigir.corpus.study, claims:() => shigir.corpus.claims };
  assert.equal(exampleQuestion(index,'world-record'),'Это самая старая скульптура в мире?');
  assert.equal(exampleQuestion(index,'wolf-selection'),'');
  assert.equal(exampleQuestion(index,'__proto__'),'');
  assert.equal(exampleQuestion({ ...index, localWorkspace:true },'world-record'),'');
  assert.equal(exampleQuestion({ demoCase:'terminal' },'world-record'),'');
});

test('Ссылки на новое дело сохраняют префикс сайта и переключают изолированное хранилище', () => {
  const url = caseURL('https://example.test/researcher/?workspace=old#lab',false,'shigir');
  assert.equal(url.href,'https://example.test/researcher/?case=shigir#ask');
  assert.equal(demoCase(url,library.catalog),'shigir');
  assert.equal(caseScope({demoCase:'shigir'}),'demo:shigir');
  assert.equal(caseURL(url,true,'shigir-idol').search,'?workspace=shigir-idol');
  assert.throws(() => demoCase(new URL('?case=unknown',url),library.catalog));
});

test('Дела открываются лениво, сохраняют прежний путь и не делят поиск, журнал или базу', t => {
  const { directory, catalog, config } = setup(t);
  const items = catalog.descriptors();
  assert.ok(items.some(x => x.id === 'shigir-idol' && x.seeded));
  assert.equal(existsSync(join(directory,'seeded')),false);
  const sh = catalog.open('shigir-idol');
  assert.ok(sh.recordSearch({query:'лиственниц'}).matches.length);
  assert.equal(sh.index.search({query:'эхинококк'}).length,0);
  assert.equal(existsSync(join(directory,'wolf-study')),false);
  const first = catalog.open();
  assert.equal(first.directory,join(directory,'wolf-study'));
  assert.notEqual(first.directory,sh.directory);
  assert.deepEqual(first.archiveSummary().queries,[]);
  assert.equal(first.index.search({query:'Шигир'}).length,0);
  const personal = catalog.create({title:'Документы о паромах',question:'Когда открылась переправа?'});
  assert.equal(catalog.open(personal.id).index.sources().length,0);
  catalog.close();
  const next = new WorkspaceCatalog(config);
  try {
    assert.equal(next.open('shigir-idol').archiveSummary().queries[0].query,'лиственниц');
    assert.equal(next.open().archiveSummary().queries.length,0);
    assert.equal(next.open(personal.id).study.claims().length,0);
  } finally { next.close(); }
});

test('Другая тема не может открыть уже привязанную базу или оставить в ней свои PDF', t => {
  const { catalog } = setup(t);
  const { directory } = catalog.open('shigir-idol');
  catalog.close();
  assert.throws(() => new LocalWorkspace({directory,corpus:library.seeds[0],artifacts:library.artifacts}),
    /другому исследованию/);
  assert.deepEqual(readdirSync(join(directory,'originals')),[]);
  assert.equal(catalog.open('shigir-idol').verify().ok,true);
});

test('Идол · класс сравнения меняет вывод. Серия AMS и пересказы исключаются вместе', t => {
  const { catalog } = setup(t);
  const sh = catalog.open('shigir-idol');
  const index = sh.index;
  index.study = sh.corpus.study;
  index.claims = () => sh.study.claims();
  const query = q => answerQuestion(index,q).claim;
  assert.equal(query('Это самая старая статуя в мире?').verdict,'refuted');
  assert.equal(query('Это самая старая деревянная скульптура в мире?').verdict,'limited');
  assert.equal(query('Это изображение древнего бога?').verdict,'unproven');
  assert.equal(query('Где нашли Шигирского идола на Марсе?'),null);
  const age = query('Сколько лет Шигирскому идолу?');
  const dossier = dossierFor(index,age.question,age);
  const ams = dependencies(dossier).find(r => r.root === 'dataset:shigir-ams-2014');
  assert.ok(ams.removed.includes('zhilin-2018/3') && ams.removed.includes('terberger-2021/3'));
  assert.ok(ams.removed.includes('sokm-2025/2'));
  assert.equal(ams.supports,0);
  assert.equal(dossier.sources.find(s => s.id === 'chairkina-2021').published,'2021');
  assert.ok(dossier.sources.every(s => s.passages.every(p => p.method === 'note' && p.url.startsWith('https://'))));
});

test('Лаборатория не превращает трактовку, первенство или датировку в установленный факт', async t => {
  const { catalog } = setup(t);
  const sh = catalog.open('shigir-idol');
  const { summary, run } = await runStudy(sh);
  assert.equal(summary.replayed,true);
  assert.equal(summary.targets.length,6);
  assert.equal(summary.steps,60);
  for (const design of ['interpretation','priority','chronology']) {
    const branch = run.packet.branches.find(b => b.plan.design === design);
    const input = contextFor(run.packet,branch,'arbiter',1);
    for (const a of input.annotations) a.stance = 'supports';
    assert.equal(assessment(input).verdict,'limited');
    assert.doesNotMatch(contextFor(run.packet,branch,'methodologist',1).instruction,/популяцию/);
  }
  assert.equal(sh.reports().length,0);
  assert.deepEqual(run.decisions,[]);
});

test('Восстановленное дело сохраняет историю, протокол и повтор запуска с новым ID базы', async t => {
  const { catalog } = setup(t);
  const sh = catalog.open('shigir-idol');
  const { summary, report } = await runStudy(sh,{ issue:true });
  assert.match(report.markdown,/Редакционная выписка/);
  assert.match(report.markdown,/10\.15184\/aqy\.2018\.48/);
  assert.ok(report.snapshot.runs.length > 0);
  const copy = catalog.open(catalog.restore(exportBackup(sh)).id);
  assert.notEqual(copy.workspaceId,sh.workspaceId);
  assert.deepEqual(copy.corpus.study.hypotheses,sh.corpus.study.hypotheses);
  assert.equal(copy.corpus.case.description,sh.corpus.case.description);
  assert.equal(copy.report(report.id).digest,report.digest);
  assert.equal((await copy.lab.replay(summary.run)).matched,true);
  assert.equal(copy.verify().ok,true);
  copy.recordSearch({query:'поиск в копии'});
  assert.notEqual(copy.archiveSummary().queries.length,sh.archiveSummary().queries.length);
});

test('Демо и приложение для Mac включают только перечисленные материалы и одинаковые данные', t => {
  const { directory } = setup(t);
  const browser = join(directory,'public'), native = join(directory,'mac');
  distributeLibrary(library,browser);
  distributeLibrary(library,native,{native:true});
  for (const dir of [browser,native]) {
    assert.deepEqual(readdirSync(dir).sort(),['artifacts','catalog.json',...library.entries.map(e => e.file)].sort());
    assert.deepEqual(JSON.parse(readFileSync(join(dir,'shigir.json'))),shigir.corpus);
  }
  const id = 'hoy-2022.pages.json';
  assert.ok(existsSync(join(native,'artifacts',id)));
  assert.equal(existsSync(join(browser,'artifacts',id)),false);
  assert.equal(JSON.parse(readFileSync(join(browser,'wolves.json'))).sources.find(s => s.artifact)
    .pages.filter(p => p.method === 'native').length,9);
});
