import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';

const version = JSON.parse(readFileSync('package.json')).version;
const folder = mkdtempSync(join(tmpdir(),'mac-research-check-'));
let processHandle;
try {
  const zip = '.researcher/exports/Researcher-' + version + '-mac-arm64.zip';
  execFileSync('ditto',['-x','-k',zip,folder]);
  const app = join(folder,'Ресерчер.app');
  execFileSync('codesign',['--verify','--strict','--deep',app]);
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
  console.log('Mac · подпись, окно WebKit, вопрос со ссылками, исследований ' + studies.length + ', ' + steps + ' шагов, воспроизведение, 9 страниц PDF и остановка проверены.');
} finally {
  if (processHandle && processHandle.exitCode === null) processHandle.kill();
  rmSync(folder,{recursive:true,force:true});
}
