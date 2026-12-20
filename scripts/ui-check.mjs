// Run against an isolated, disposable workspace only.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtempSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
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
  page.on('pageerror', e => { failures.push(e.message); console.error(e.stack); });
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
      const clipped = await page.evaluate(() => [...document.querySelectorAll('.app-main,.tray,.paper,.app-header,.finder,.record-list,.sheet,#rail,.space,main')]
        .filter(box => box.clientWidth && box.scrollWidth > box.clientWidth + 1)
        .map(box => [box.id || box.className,box.scrollWidth,box.clientWidth]));
      assert.deepEqual(clipped,[], 'Переполнение панелей · ' + name + ' · ' + width + ' · ' + JSON.stringify(clipped));
      if (name.startsWith('ask')) {
        assert.ok(await el('#question').isVisible());
        assert.equal(await el('.sidebar').isVisible(),false);
        assert.ok(await el(width<=775 ? '.ask-fold' : '.ask-menu').isVisible());
        await page.waitForFunction(() => {
          const field = document.getElementById('question');
          return field.scrollHeight <= field.clientHeight + 1;
        });
      } else if (width <= 720 && !name.startsWith('desk')) {
        assert.ok(await el('#mobile-nav').isVisible());
        assert.equal(await el('#mobile-nav').inputValue(),new URL(page.url()).hash.slice(1).split('/')[0]);
        assert.equal(await el('.navigation').isVisible(),false);
      }
      if (width === 390 || width === 1440) await capture(name + '-' + width);
    }
  }

  async function checkCaseSwitch(portable) {
    const param = portable ? 'case' : 'workspace';
    const original = new URL(page.url()).searchParams.get(param);
    const target = portable ? 'shigir' : 'shigir-idol';
    const switchTo = async id => {
      await click(`#ask-nav [data-action="select-workspace"][data-id="${id}"]`);
      await page.waitForURL(url => url.searchParams.get(param) === id);
      await el('#question').waitFor();
      assert.equal(await el('#workspace-picker').inputValue(),id);
    };
    await switchTo(target);
    assert.equal(await page.locator('[data-ask="recall"]').count(),0);
    const ask = async (text, expected) => {
      await el('#question').fill(text);
      await el('#question').press('Enter');
      await el('#answer-title').filter({ hasText:expected }).waitFor();
    };
    await ask('Сколько лет Шигирскому идолу?','Ограниченные основания');
    assert.match(await el('#ask-answer').innerText(),/9600.*10 100/);
    await click('.ask-citations button');
    await el('.source-text').filter({hasText:'9600'}).waitFor();
    assert.equal(await el('.source-footer a').getAttribute('href'),'https://doi.org/10.15184/aqy.2018.48');
    await page.keyboard.press('Escape');
    await checkLayout('ask-shigir');
    await ask('Это изображение древнего бога?','Недостаточно данных');
    await ask('Это самая старая скульптура в мире?','Опровергнуто');
    assert.match(await el('#ask-answer').innerText(),/Человекольва/);
    await ask('Это самая старая деревянная скульптура в мире?','Ограниченные основания');
    await page.setViewportSize({width:1272,height:798});
    await el('#view-root').focus();
    await page.mouse.move(1260,30);
    await capture(portable ? 'static-shigir' : 'shigir');
    await switchTo(original);
    assert.equal(await page.locator('[data-ask="recall"]').count(),0);
    await switchTo(target);
    assert.equal(await page.locator('.ask-under [data-ask="recall"]').count(),4);
    await switchTo(original);
    await page.setViewportSize({width:1440,height:990});
  }

  async function checkInquiry(portable) {
    await el('#question').waitFor();
    const question = 'Каких лосей волки выбирают чаще?';
    const submit = async text => {
      await el('#question').fill(text);
      await el('#question').press('Enter');
      await el('#answer-title').waitFor();
      assert.ok(!decodeURI(page.url()).includes(text));
    };
    if (portable) {
      assert.equal(new URL(page.url()).searchParams.get('case'),'wolves');
      assert.equal(await page.locator('#ask-nav [data-view="lab"]').count(),0);
    }
    await submit('Что выяснили о волках Йеллоустона?');
    await submit('Может ли эхинококк управлять поведением волка?');
    await submit('Легче ли волку поймать заражённого лося?');
    await submit('Улучшают ли волки здоровье популяции лосей?');
    await submit(question);
    assert.equal(await page.locator('#ask-nav [data-ask="recall"]').count(),5);
    assert.equal(await page.locator('.ask-citations > div').count(),1);
    assert.equal(await page.locator('.ask-locations button').count(),3);
    await page.locator('.ask-locations button').nth(1).click();
    await el('.source-text').waitFor();
    assert.equal(await el('.source-pager select').inputValue(),'2');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-ask="challenge"]').count(),portable ? 0 : 1);
    await page.setViewportSize({width:1272,height:734});
    await el('#view-root').focus();
    await page.mouse.move(1260,31);
    await capture(portable?'static-wolves':'reading');
    await click('[data-ask="strength"]');
    await el('#ask-panel').filter({hasText:'исчезли'}).waitFor();
    await click('.ask-actions [data-ask="report"]');
    assert.equal(await page.locator('.ask-passage').count(),3);
    const exported = page.waitForEvent('download');
    await click('[data-ask="json"]');
    const file = await exported;
    const packet = JSON.parse(readFileSync(await file.path(),'utf8'));
    assert.equal(packet.schema,'researcher.dossier/1');
    assert.equal(packet.assessment.id,'wolf-selection');
    assert.equal(packet.sources[0].passages.length,3);
    await click('.ask-citations button');
    await el('.source-text').waitFor();
    assert.equal(await el('.source-text').textContent(),packet.sources[0].passages[0].text);
    if (portable) {
      const url = await el('.source-footer a').getAttribute('href');
      assert.equal(new URL(url).pathname,'/data/artifacts/hoy-2022.pdf');
      assert.equal((await page.request.get(url)).status(),200);
    }
    await page.keyboard.press('Escape');
    await page.reload();
    await el('.ask-under [data-ask="recall"]').waitFor();
    if (!portable) await capture('history');
    assert.equal(await el('.ask-under [data-ask="recall"]').getAttribute('data-text'),question);
    await click('[data-ask="history"]');
    await el('#history-filter').fill('лосей волки');
    assert.equal(await page.locator('.ask-history li:visible').count(),1);
    await el('#history-filter').fill('');
    assert.equal(await page.locator('.ask-history li:visible').count(),5);
    await click('[data-ask="forget"]');
    await page.locator('.ask-history li').nth(4).waitFor({state:'detached'});
    assert.equal(await page.locator('.ask-history li').count(),4);
    await click('[data-ask="pause"]');
    await el('[data-ask="pause"]').filter({hasText:'Возобновить'}).waitFor();
    await submit('Запрос в режиме паузы');
    await page.reload();
    await click('[data-ask="history"]');
    assert.equal(await page.locator('.ask-history li').count(),4);
    assert.ok(!(await el('.ask-history').innerText()).includes('режиме паузы'));
    await click('[data-ask="pause"]');
    await el('[data-ask="pause"]').filter({hasText:'Приостановить'}).waitFor();
    await click('[data-ask="purge"]');
    await click('[data-ask="erase"]');
    await el('.ask-history').filter({hasText:'Здесь появятся'}).waitFor();
    await page.reload();
    await el('#question').waitFor();
    assert.equal(await page.locator('[data-ask="recall"]').count(),0);
    await page.setViewportSize({width:1440,height:990});
  }

  await page.goto(origin);
  await el('#question').waitFor();
  await page.setViewportSize({width:1140,height:780});
  await page.mouse.move(1100,10);
  await capture('mac-search');
  await checkLayout('ask');
  await click('.ask-theme');
  assert.equal(await el('html').getAttribute('data-theme'),'dark');
  await capture('ask-dark');
  await click('.ask-theme');
  assert.equal(await el('html').getAttribute('data-theme'),'light');
  await checkInquiry(false);
  await checkCaseSwitch(false);
  await click('[data-ask="example"]');
  assert.match(await el('#answer-title').textContent(),/определения/);
  await click('.ask-citations button');
  await el('.source-text').waitFor();
  await page.keyboard.press('Escape');
  await click('[data-ask="deepen"]');
  await el('#ask-panel [data-action="open-plan"]').waitFor();
  const ask = async text => {
    await el('#question').fill(text);
    await el('#question').press('Enter');
    await el('#answer-title').waitFor();
    assert.ok(!page.url().includes(encodeURIComponent(text)));
  };
  await ask('Становится ли заражённый лось более доступной добычей?');
  await el('.ask-citations button').filter({hasText:'Ролф Петерсон'}).waitFor();
  await page.locator('.ask-citations button').filter({hasText:'Поправка'}).waitFor();
  await checkLayout('ask-answer');
  await click('[data-ask="report"]');
  await el('#ask-panel .ask-fragments button').waitFor();
  await checkLayout('ask-report');
  const saved = page.waitForEvent('download');
  await click('[data-ask="save"]');
  assert.equal((await saved).suggestedFilename(),'researcher.txt');
  await click('[data-ask="challenge"]');
  await el('[data-ask="run"]').waitFor();
  await checkLayout('ask-challenge');
  await click('[data-ask="run"]');
  await el('.lab-runbar').waitFor();
  await click('.navigation [data-view="ask"]');
  await el('[data-ask="run"]').waitFor();
  await click('[data-ask="watch"]');
  await el('#ask-watch input').fill('эхинококк');
  await click('#ask-watch button');
  await el('#watch-status').filter({hasText:'включено'}).waitFor();
  await checkLayout('ask-watch');
  await click('#ask-watch button');
  await el('#watch-status').filter({hasText:'Уже отслеживается'}).waitFor();
  await click('.ask-new');
  assert.equal(await el('#question').inputValue(),'');
  await ask('остеоартроз');
  await el('.ask-fragments button').waitFor();
  assert.equal(await page.locator('[data-ask="challenge"]').count(),0);
  await ask('Какова масса Нептуна?');
  await el('#answer-title').filter({hasText:'совпадений нет'}).waitFor();
  await click('[data-ask="claim"]');
  assert.equal(await el('#claim-form [name=question]').inputValue(),'Какова масса Нептуна?');
  await page.keyboard.press('Escape');
  await click('[data-ask="discover"]');
  await el('.lab-query').waitFor();
  assert.equal(await el('.lab-query [name=query]').inputValue(),'Какова масса Нептуна?');
  assert.equal(await el('[name=consent]').isChecked(),false);
  assert.ok(await el('[name=consent]').isVisible());
  await page.goto(origin+'/#lab');
  await el('.lab-branch').waitFor();
  await click('.brand-line [data-shell="rail"]');
  assert.equal(await el('.sidebar').isVisible(),false);
  await click('.open-rail');
  await el('[data-in-list]').fill('зараженный');
  assert.equal(await page.locator('.lab-branch').count(),1);
  await click('[data-list-action="reset"]');
  await click('[data-mark="claim:lung-parasite"]');
  await click('[data-list-action="filters"]');
  await click('[data-saved-only]');
  assert.equal(await page.locator('.lab-branch').count(),1);
  await click('[data-saved-only]');
  await click('[data-list-action="filters"]');
  await click('[data-list-action="expand"]');
  assert.equal(await el('.paper').isVisible(),false);
  await task('branch','lung-parasite');
  assert.equal(new URL(page.url()).hash,'#lab/lung-parasite');
  await click('button[data-theme="dark"]');
  await page.reload();
  await el('.lab-reading').waitFor();
  assert.equal(await el('html').getAttribute('data-theme'),'dark');
  assert.equal(await el('.result-go[aria-pressed=true]').getAttribute('data-id'),'lung-parasite');
  assert.equal(await el('[data-mark="claim:lung-parasite"]').getAttribute('aria-pressed'),'true');
  await capture('lab-dark');
  await click('button[data-theme="light"]');
  await click('[data-view="saved"]');
  await click('[data-action="jump"]');
  await el('#claim-detail').waitFor();
  assert.equal(await el('.result-go[aria-pressed=true]').getAttribute('data-id'),'lung-parasite');
  await checkLayout('evidence');
  await click('[data-action="open-plan"]');
  await el('.lab-reading').waitFor();
  await page.keyboard.press('Control+k');
  await el('#quick-query').fill('Источники');
  await el('#quick-query').press('Enter');
  await el('[data-list="sources"]').waitFor();
  await checkLayout('sources');
  await click('.record-list .result-go');
  await click('.sheet .citation-action');
  assert.equal(await el('.navigation [data-view="dossier"] small').textContent(),'1');
  await click('.sheet .citation-action');
  await click('[data-view="entities"]');
  await el('[data-list="entities"]').waitFor();
  await click('.record-list .result-go');
  await click('[data-action="show-graph"]');
  await el('.graph').waitFor();
  for (const section of ['search','timeline','journal','integrations','dossier']) {
    await click('.navigation [data-view="'+section+'"]');
    await el('.navigation [data-view="'+section+'"][aria-current="page"]').waitFor();
    await checkLayout(section);
  }
  await click('.quick');
  await el('#quick-query').fill('заражённый лось');
  await el('#quick-items button').first().click();
  await el('#claim-title').filter({hasText:'заражённый лось'}).waitFor();
  await click('[data-action="open-plan"]');
  await el('.lab-reading').waitFor();
  await page.setViewportSize({width:390,height:850});
  await click('[data-list-action="back"]');
  assert.equal(await el('.paper').isVisible(),false);
  await task('branch','lung-parasite');
  assert.equal(await el('.tray').isVisible(),false);
  await page.setViewportSize({width:1440,height:990});
  await click('[data-mark="claim:lung-parasite"]');
  assert.equal(await el('[data-mark="claim:lung-parasite"]').getAttribute('aria-pressed'),'false');
  await page.reload();
  await el('.lab-reading').waitFor();
  assert.equal(await el('[data-mark="claim:lung-parasite"]').getAttribute('aria-pressed'),'false','Закладка снята после перезагрузки');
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
  await el('.ask-hint').waitFor();
  assert.equal(await el('#question').inputValue(),'');
  await ask('Когда открылась переправа?');
  await el('#answer-title').filter({hasText:'совпадений нет'}).waitFor();
  await click('#ask-form [data-action=import]');
  await el('#import-form [name=file]').setInputFiles({name:'Дневник.txt',mimeType:'text/plain',
    buffer:Buffer.from('Переправа открылась 29 мая. Движение было разрешено с восьми утра.')});
  await click('#import-form [type=submit]');
  await el('.source-text').waitFor();
  await page.keyboard.press('Escape');
  await el('.ask-fragments').filter({hasText:'29 мая'}).waitFor();
  assert.equal(await el('#question').inputValue(),'Когда открылась переправа?');
  await click('.ask-new');
  await page.setViewportSize({width:390,height:850});
  await click('.ask-fold');
  await click('.ask-menu');
  await el('#quick-query').fill('Волк — санитар леса');
  await el('#quick-items button').filter({hasText:'Перейти к делу'}).waitFor();
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:1440,height:990});
  await click('.ask-menu');
  await el('#quick-query').fill('Лаборатория');
  await el('#quick-query').press('Enter');
  await task('draft','1');
  assert.equal(await el('#claim-form [name=question]').inputValue(),'Когда открылась переправа?');
  await click('[data-action="close-dialog"]');
  // Inspect the form while the first response is still in flight, even
  // on a fast local server. An early voice click used to be discarded.
  let deskLoading;
  await page.route('**/api/v1/desk', async route => {
    try {
      deskLoading = {
        status:await el('#loading').isVisible(),
        voice:await el('#voice').isVisible(),
        examples:await el('#examples').isVisible()
      };
    } finally { await route.continue(); }
  }, { times:1 });
  await click('a[href="/desk"]');
  await el('[data-kind="check"][aria-pressed=true]').waitFor();
  assert.deepEqual(deskLoading, { status:true, voice:false, examples:false });
  assert.equal(await el('#loading').isVisible(),false);
  assert.ok(await el('#query').inputValue());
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
  // Check both other entry points without reusing the research archive.
  async function checkEntry(empty) {
    const child = spawn(process.execPath,['scripts/serve.mjs',...(empty ? ['--research'] : [])],{
      env:{ ...process.env, RESEARCHER_HOME:join(directory,'empty'), RESEARCHER_PORT:'0',
        RESEARCHER_EMPTY:'1', RESEARCHER_WORKSPACE:undefined }, stdio:['ignore','pipe','inherit']
    });
    const stopped = once(child,'exit');
    try {
      const [line] = await once(createInterface({input:child.stdout}),'line',{signal:AbortSignal.timeout(15000)});
      origin = line.split(' · ')[1];
      assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
      if (!empty) {
        const example = origin + '/?case=shigir#ask/';
        await page.goto(example + 'world-record');
        await el('#answer-title').filter({ hasText:'Опровергнуто' }).waitFor();
        assert.equal(await el('#question').inputValue(),'Это самая старая скульптура в мире?');
        await page.goto(example + 'wood-record');
        await el('#answer-title').filter({ hasText:'Ограниченные основания' }).waitFor();
        await page.reload();
        await el('#answer-title').filter({ hasText:'Ограниченные основания' }).waitFor();
        assert.equal(await page.locator('[data-ask="recall"]').count(),0);
        await click('[data-ask="clear"]');
        assert.equal(new URL(page.url()).hash,'#ask');
        await page.goto(example + 'wolf-selection');
        await el('#question').waitFor();
        assert.equal(await el('#question').inputValue(),'');
        assert.equal(new URL(page.url()).hash,'#ask');
        await page.goto(origin);
        await checkInquiry(true);
        await checkCaseSwitch(true);
        await el('#question').fill('Волк — санитар леса?');
        await el('#question').press('Enter');
        await click('#ask-nav [data-action="select-workspace"][data-id="terminal"]');
        await el('#question').waitFor();
        assert.equal(new URL(page.url()).searchParams.get('case'),'terminal');
        assert.equal(await page.locator('[data-ask="recall"]').count(),0);
      }
      await page.goto(origin+'/#search');
      if (empty) {
        await click('.welcome-view [data-action="create-workspace"]');
        await el('#workspace-form').waitFor();
        await el('#workspace-form [name=title]').fill('Чистая база');
        await el('#workspace-form [name=question]').fill('Что изменилось?');
        await click('#workspace-form button[type=submit]');
        await el('.ask-hint').waitFor();
        assert.equal(await el('.navigation [data-view=saved] small').textContent(),'');
        return;
      }
      await el('[data-list="search"] .result-go').waitFor();
      await checkLayout('demo');
      await el('.search-input').fill('терминал');
      await click('#search-form button');
      await click('.sheet .citation-action');
      await click('[data-view="dossier"]');
      await click('#dossier-form button');
      await el('[data-action="export"]').waitFor();
      await click('.quick');
      await el('#quick-query').fill('терминал');
      await click('#quick-items button:last-child');
      await el('.source-text').waitFor();
      await page.keyboard.press('Escape');
    } finally {
      child.kill();
      await stopped;
    }
  }
  if (!process.env.QA_ORIGIN) {
    await checkEntry(false);
    await checkEntry(true);
  }
  assert.deepEqual(failures,[]);
  console.log('Chrome · лаборатория и пульт, шесть ширин, все три сценария и поиск прошли без внешних запросов.');
} finally {
  if (browser) await browser.close();
  if (server) { server.kill(); await serverExit; }
  rmSync(directory,{recursive:true,force:true});
}
