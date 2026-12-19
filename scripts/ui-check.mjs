// Run against an isolated, disposable workspace only.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const directory = mkdtempSync(join(tmpdir(),'researcher-ui-'));
const images = process.env.RESEARCHER_SCREENSHOTS;
const failures = [];
let server, browser, serverExit;
const timeout = AbortSignal.timeout(20000);
try {
  let origin = process.env.QA_ORIGIN;
  if (!origin) {
    server = spawn(process.execPath,['scripts/serve.mjs','--research'], {
      env:{ ...process.env, RESEARCHER_HOME:directory, RESEARCHER_PORT:'0', RESEARCHER_EMPTY:'0', RESEARCHER_WORKSPACE:undefined },
      stdio:['ignore','pipe','inherit']
    });
    serverExit = once(server,'exit');
    const reader = createInterface({input:server.stdout});
    const [line] = await once(reader,'line',{signal:timeout});
    origin = line.split(' · ')[1];
  }
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  browser = await chromium.launch({ channel:process.env.BROWSER_CHANNEL || 'chrome' });
  const page = await browser.newPage({viewport:{width:1440,height:990},locale:'ru-RU'});
  const el = selector => page.locator(selector).first();
  const click = selector => el(selector).click();
  const task = (task,id) => click('[data-lab="' + task + '"]' + (id ? '[data-id="' + id + '"]' : ''));
  const capture = async name => {
    if (!images) return;
    mkdirSync(images,{recursive:true});
    await page.screenshot({path:join(images,name + '.png')});
  };
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => failures.push(e.message));
  page.on('response', r => { if (r.status() >= 400) failures.push(r.status() + ' ' + r.url()); });
  page.on('console', m => { if (m.type()==='error') failures.push(m.text()); });
  page.on('request', req => {
    if (req.url().startsWith('http') && new URL(req.url()).origin!==origin) failures.push('external: ' + req.url());
  });
  async function checkLayout(name) {
    for (const width of [320,390,768,930,1280,1440]) {
      await page.setViewportSize({width,height:990});
      const overflow = await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
      assert.equal(overflow,0,'Горизонтальная прокрутка · ' + name + ' · ' + width);
      if (width <= 720 && !name.startsWith('desk')) {
        assert.ok(await el('#mobile-nav').isVisible());
        assert.equal(await el('#mobile-nav').inputValue(),page.url().split('#')[1]);
        assert.equal(await el('.navigation').isVisible(),false);
      }
      if (width === 390 || width === 1440) await capture(name + '-' + width);
    }
  }

  await page.goto(origin+'/#lab');
  await el('.lab-branch').waitFor();
  await task('branch','lung-parasite');
  await checkLayout('lab');
  await task('tab','stress');
  const select = el('[data-lab-field="exclude"]');
  const index = (await select.locator('option').allTextContents()).findIndex(v=>v.includes('Жоли'));
  await select.selectOption({index});
  assert.equal(await page.locator('.lab-impact.affected').count(),2);
  await checkLayout('sensitivity');
  await task('launch');
  await click('[data-labform="launch"] button');
  await el('.lab-runbar').waitFor();
  await checkLayout('review');
  await task('replay');
  await el('#toast').filter({hasText:'совпали'}).waitFor();
  await task('role','researcher');
  await click('.lab-step[open] .lab-ref');
  await el('#dialog-title').waitFor();
  await click('[data-action="close-dialog"]');
  await task('accept');
  await el('[name=actor]').fill('Проверка UI');
  await el('[name=note]').fill('Проверены цитаты и ограничения.');
  await click('[data-labform="accept"] button');
  await el('.lab-approved').waitFor();
  const report = await (await page.request.post(origin+'/api/reports',{data:{}})).json();
  assert.equal(report.snapshot.reviews.length,1);
  await task('derive');
  await el('#claim-form [name=question]').fill('Чем различаются районы?');
  await click('#claim-form button[type=submit]');
  await page.locator('.lab-reading h2').filter({hasText:'Чем различаются районы?'}).waitFor();
  await task('protocol');
  await el('[data-labform="protocol"] [name=title]').fill('Сравнение районов');
  await click('[data-labform="protocol"] button');
  await page.locator('.lab-branch').filter({hasText:'Сравнение районов'}).waitFor();

  await click('[data-view="monitor"]');
  await el('.lab-query').waitFor();
  await el('[name="query"]').fill('волк');
  await click('.lab-query button');
  await el('.monitor-grid aside .lab-ref').waitFor();
  await checkLayout('monitor');
  await click('.lab-fold summary');
  await el('[name="feed"]').setInputFiles({name:'research.xml',mimeType:'application/xml',
    buffer:Buffer.from('<rss><channel><item><title>Статья о лосях</title><link>https://example.org/1</link>' +
      '<description>Ограничение.</description></item></channel></rss>')});
  await click('[data-labform="feed"] button');
  await task('screen');
  await el('[name="reason"]').fill('Для проверки');
  await click('[data-labform="screen"] button');
  await el('dialog').waitFor({state:'hidden'});
  await click('[data-view="sources"]');
  await el('.record-list').filter({hasText:'Статья о лосях'}).waitFor();
  await click('[data-action="create-workspace"]');
  await el('#workspace-form [name="title"]').fill('Проверка переправы');
  await el('#workspace-form [name="question"]').fill('Когда приняли решение? Когда открылась переправа?');
  await click('#workspace-form button[type="submit"]');
  await el('.claim-empty').waitFor();
  await click('[data-view="lab"]');
  await task('draft','1');
  assert.equal(await el('#claim-form [name=question]').inputValue(),'Когда открылась переправа?');
  await click('[data-action="close-dialog"]');
  await click('a[href="/desk"]');
  await el('#query').waitFor();
  await checkLayout('desk');
  await click('#voice');
  await el('#plan input').waitFor();
  await click('#plan input');
  await click('[data-action="submit"]');
  await el('#result .verdict').waitFor();
  assert.equal(await page.locator('#result .verdict').count(),4);
  await click('#result summary');
  await click('#result details details summary');
  await el('blockquote').waitFor();
  await checkLayout('desk-check');
  await click('[data-example="watch"]');
  await click('#prepare');
  await click('[data-action="submit"]');
  await click('[data-action="next"]');
  await el('#result').filter({ hasText:'повторов 3' }).waitFor();
  assert.equal(await page.locator('.reply').count(),1);
  await click('[data-action="next"]');
  await el('#result').filter({hasText:'изменил пресс-релиз'}).waitFor();
  await checkLayout('desk-watch');
  await click('[data-action="cancel"]');
  await el('#result').filter({hasText:'Остановлено'}).waitFor();
  await click('[data-example="isolated"]');
  await click('#prepare');
  await click('[data-action="submit"]');
  await el('[data-action="approve"]').waitFor();
  assert.equal(await page.locator('.reply').count(),0);
  await checkLayout('desk-review');
  await click('[data-action="approve"]');
  await el('.reply').waitFor();
  assert.equal(await page.locator('.reply').count(),1);
  await click('#new');
  await click('[data-kind="search"]');
  await click('#prepare');
  await click('[data-action="submit"]');
  await el('#result summary').waitFor();
  assert.deepEqual(failures,[]);
  console.log('Chrome · лаборатория и пульт, шесть ширин, все три сценария и поиск прошли без внешних запросов.');
} finally {
  if (browser) await browser.close();
  if (server) { server.kill(); await serverExit; }
  rmSync(directory,{recursive:true,force:true});
}
