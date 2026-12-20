import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
import { sha } from '../../research-core/storage/primitives.mjs';
import { readLibrary } from '../../research-core/workspace/case-library.mjs';

const { version, macBuild } = JSON.parse(readFileSync('package.json'));
const checksum = process.argv[2] === '--checksum';
assert.deepEqual(process.argv.slice(2), checksum ? ['--checksum'] : []);

function inspectPackage(app) {
  const contents = join(app,'Contents');
  const resources = join(contents,'Resources');
  const plist = key => execFileSync('/usr/bin/plutil',[
    '-extract',key,'raw','-o','-',join(contents,'Info.plist')
  ], { encoding:'utf8' }).trim();
  assert.equal(plist('CFBundleShortVersionString'), version);
  assert.equal(plist('CFBundleVersion'), String(macBuild));
  const pkg = JSON.parse(readFileSync(join(resources,'package.json')));
  assert.equal(pkg.version, version);
  assert.equal(pkg.macBuild, macBuild);
  assert.deepEqual(readdirSync(resources).sort(), [
    'LICENSE','Researcher.icns','bin','data','dist','node_modules','package.json','research-core','scripts','src'
  ]);
  for (const entry of readdirSync(contents, { recursive:true, withFileTypes:true })) {
    assert.ok(!entry.isSymbolicLink() && !/^(?:\.|credentials\.json$)|\.(?:sqlite(?:-wal|-shm)?|log|pem|zip)$/i.test(entry.name),
      'Лишний файл в пакете · ' + entry.name);
  }
  const { catalog, entries } = readLibrary();
  assert.deepEqual(readLibrary(join(resources,'data')).catalog, catalog);
  const compiled = readLibrary(join(resources,'dist/data'));
  assert.deepEqual(compiled.catalog, catalog);
  const report = JSON.parse(readFileSync('reports/verification.json'));
  for (const entry of entries) {
    const expected = report.cases.find(item => item.key === entry.key);
    const contents = readFileSync(join(compiled.directory,entry.file));
    assert.equal(sha(contents), expected.dataSHA256, entry.key);
    assert.deepEqual(readFileSync(join(resources,'data',entry.file)),readFileSync(join('data',entry.file)));
  }
  assert.deepEqual(readFileSync(join(resources,'dist/vendor/THIRD_PARTY_NOTICES.txt')),
    readFileSync('THIRD_PARTY_NOTICES.md'));
}
const folder = mkdtempSync(join(tmpdir(),'mac-research-check-'));
let processHandle;
try {
  const zip = '.researcher/exports/Researcher-' + version + '-mac-arm64.zip';
  const digest = sha(readFileSync(zip));
  execFileSync('ditto',['-x','-k',zip,folder]);
  const app = join(folder,'Ресерчер.app');
  execFileSync('codesign',['--verify','--strict','--deep',app]);
  assert.deepEqual(readdirSync(folder),['Ресерчер.app']);
  inspectPackage(app);
  processHandle = spawn(join(app,'Contents/MacOS/Researcher'),['--self-test'],{stdio:['pipe','pipe','inherit']});
  const exit = once(processHandle,'exit');
  const controller = new AbortController();
  const watchdog = setTimeout(()=>controller.abort(),30000);
  const stdout = createInterface({input:processHandle.stdout});
  const ready = once(stdout,'line',{signal:controller.signal});
  const [origin] = await Promise.race([ready,exit]);
  clearTimeout(watchdog);
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+/);
  const call = async (path, body) => {
    const response = await fetch(origin + '/api/' + path,body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {});
    const result = await response.json();
    assert.ok(response.ok,result.error);
    return result;
  };
  assert.match(await (await fetch(origin)).text(), /researcher-mode/);
  assert.match(await (await fetch(origin + '/desk')).text(), /Пульт журналиста/);
  assert.equal((await call('v1/desk')).mode, 'local-demo');
  const studies = (await call('workspaces')).filter(row => row.seeded);
  assert.ok(studies.some(item => item.id === 'shigir-idol'));
  assert.ok(studies.some(item => item.id === 'wolf-moose-evidence'));
  let steps = 0;
  for (const study of studies) {
    const query = '?workspace=' + encodeURIComponent(study.id);
    const data = await call('workspace' + query);
    assert.equal(data.workspace.id,study.id);
    const run = await call('runs' + query,{});
    assert.equal(run.state,'completed',run.error);
    assert.equal(run.result.length,data.claimRows.length);
    assert.ok((await call('runs/' + run.id + '/replay' + query,{})).matched);
    steps += run.receipts.length;
  }
  const created = await call('workspaces',{ title:'Тест оригинала',question:'Читается ли PDF?' });
  const doc = await call('intake?workspace=' + created.id,{filename:'test.pdf',title:'Проверка',publisher:'Тест',published:'2022-01-01',
    original:readFileSync('data/artifacts/hoy-2022.pdf').toString('base64')});
  assert.equal(doc.manifest.total,9);
  if (process.env.RESEARCHER_UI_TEST) {
    const check = spawn(process.execPath,[process.env.RESEARCHER_UI_TEST],
      {env:{...process.env,QA_ORIGIN:origin},stdio:'inherit'});
    assert.equal((await once(check,'exit'))[0],0);
  }
  processHandle.stdin.end();
  assert.equal((await exit)[0],0);
  await assert.rejects(fetch(origin));
  assert.equal(sha(readFileSync(zip)), digest, 'ZIP изменился во время проверки');
  if (checksum) {
    writeFileSync(zip + '.sha256', digest + '  ' + basename(zip) + '\n');
    console.log(zip + '.sha256');
  }
  console.log('Mac · подпись, окно WebKit, вопрос со ссылками, исследований ' + studies.length + ', ' + steps + ' шагов, воспроизведение, 9 страниц PDF и остановка проверены.');
} finally {
  if (processHandle && processHandle.exitCode === null) processHandle.kill();
  rmSync(folder,{recursive:true,force:true});
}
