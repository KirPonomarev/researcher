import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha } from '../research-core/storage/primitives.mjs';
import { Editor } from '../bot/editor.mjs';
import { pages, reading, requestedFile, requestedPage } from '../bot/reading.mjs';
import { formatReport, verifyReport } from '../bot/research.mjs';
import { BotState, box } from '../bot/state.mjs';
import { telegram, deepseek, splitVoice, ServiceError } from '../bot/transport.mjs';
import { pollBatch } from '../bot/poll.mjs';

const key = Buffer.alloc(32, 54);
const sample = 'В начале месяца открылся выставочный зал.';
const updated = 'Выставочный зал переехал в другое здание.';
const code = 'a'.repeat(48);

test('Первичная настройка в отдельном HOME · проверка токенов, права и запуск без живой сети', t => {
  const home = mkdtempSync(join(tmpdir(), 'editor-setup-'));
  t.after(() => rmSync(home,{ recursive:true, force:true }));
  const boot = `
    globalThis.fetch = async (input, options) => {
      const path = new URL(input).pathname;
      if (path.endsWith('/getMe')) return Response.json({ ok:true,result:{ is_bot:true,id:123,username:'example_fixture_bot' } });
      if (path.endsWith('/getWebhookInfo')) return Response.json({ ok:true,result:{ url:'' } });
      if (path === '/user/balance') return Response.json({ is_available:true });
      if (path.endsWith('/getUpdates')) {
        process.kill(process.pid,'SIGTERM');
        return new Promise((resolve,reject) => options.signal.addEventListener('abort', reject));
      }
      throw new Error('unexpected network request');
    };
    await import('./bot/main.mjs');
  `;
  const invoke = args => spawnSync(process.execPath, ['--input-type=module','-e',boot,'test',...args], {
    env:{ ...process.env, HOME:home }, encoding:'utf8', timeout:10_000,
    input:'123:' + 'T'.repeat(35) + '\n' + 'K'.repeat(38) + '\n\n'
  });
  const setup = invoke(['setup']);
  assert.equal(setup.status, 0, setup.stderr);
  assert.match(setup.stdout, /https:\/\/t.me\/example_fixture_bot\?start=[a-f0-9]{48}/);
  assert.doesNotMatch(setup.stdout + setup.stderr, /T{12}|K{12}/);
  const credentials = join(home,'.config/researcher-bot/credentials.json');
  assert.equal(statSync(credentials).mode & 0o777, 0o600);
  const started = invoke([]);
  assert.equal(started.status,0,started.stderr);
  assert.match(started.stdout,/обработчик запущен/);
});
const chat = { id:123, type:'private' };
function message(text, id = 1, props = {}) {
  return { update_id:id, message:{ text, message_id:id, from:{ id:123 }, chat, ...props } };
}
function callback(data, id = 99, message_id = 1) {
  return { update_id:id, callback_query:{ data, id:String(id), from:{ id:123 }, message:{ chat, message_id } } };
}

function fixture(t, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'editor-test-'));
  const file = join(directory, 'test.sqlite');
  let now = 1_800_000_000_000;
  const sent = [], calls = [], docs = [], edits = [];
  let counter = 700;
  const tg = {
    async setCommands(owner, commands) {
      assert.equal(owner,123);
      this.menu = commands;
    },
    async prompt(owner, body) { return this.send(owner, body); },
    async send(owner, body, buttons, entities) {
      assert.equal(owner, 123);
      sent.push({ body, buttons, entities, id:++counter });
      return { message_id:counter };
    },
    async edit(owner,id,body,buttons) {
      assert.equal(owner,123);
      edits.push({ id, body, buttons });
    },
    async ack() {},
    async download() { return Buffer.from('audio'); },
    async document(owner, report) { assert.equal(owner, 123); docs.push(report); }
  };
  const page = { title:'Сообщение', url:'https://example.org/article?utm_medium=feed', content:sample };
  const ds = {
    async asr(b) { assert.equal(b.toString(),'audio'); return 'Голосовой вопрос'; },
    async search() { return [page, { ...page, url:'https://example.com/copy' }]; },
    async reason(task, input, signal, effort) {
      calls.push({ task, input, effort });
      if (task.includes('план проверки')) return { question:input.query, queries:['проверить'], mode:options.mode, answer:options.about };
      if (task.includes('Ты Ресерчер') && !task.includes('веб-проверки')) {
        return {answer:/интернет/i.test(input.query) ? 'Да, я могу сверить свежие данные в интернете.' : 'Помогу превратить ваши заметки в статью и проверить спорные места.'};
      }
      if (task.includes('без поиска') || task.includes('веб-проверки')) return { answer:'Диалог' };
      if (task.includes('notes')) return { notes:['Ограничение'] };
      return { summary:'Предварительная оценка', gaps:['Вопрос'], changed:true, delta:'Новое событие',
        claims:[{ id:1, quote:options.forged ? 'Придуманная цитата про выставку' : page.content, claim:'Факт' }] };
    }
  };
  function open() {
    const state = new BotState(file, key, () => now);
    return new Editor({ state, tg, ds, pairingHash:sha(code), channel:-500 });
  }
  let bot = open();
  if (!options.unpaired) bot.state.set('owner',123);
  t.after(() => { bot.state.db.close(); rmSync(directory,{ recursive:true, force:true }); });
  return { bot, sent, calls, page, docs, edits, file, advance(ms) { now += ms; },
    restart() { bot.state.db.close(); return bot = open(); } };
}

test('Привязка владельца только по секрету, чужие личные чаты и группы отсекаются до вызова API', async t => {
  const { bot, sent, calls } = fixture(t, { unpaired:true });
  await bot.accept(message('/start wrong'));
  await bot.accept(message('/start ' + code, 2, { chat:{ id:123, type:'group' } }));
  assert.equal(sent.length,0);
  await bot.accept(message('/start ' + code));
  assert.equal(bot.tg.menu.length,12);
  assert.deepEqual(bot.tg.menu[0],{command:'restart',description:'Перезапустить бота'});
  assert.ok(bot.tg.menu.some(item=>item.command==='archive'));
  await bot.accept(message('/search BILL',3,{ chat:{ id:234,type:'private' },from:{ id:234 } }));
  assert.equal(bot.state.get('owner'),123);
  assert.equal(sent.length,1);
  assert.equal(bot.state.recent().length,0);
  assert.equal(calls.length,0);
});

test('Меню относится только к личному чату, запрос требует явного ответа', async () => {
  const requests = [];
  const tg = telegram('dummy',async (url, opts) => {
    requests.push([url.split('/').at(-1), JSON.parse(opts.body)]);
    return Response.json({ ok:true,result:true });
  });
  await tg.setCommands(123,[]);
  await tg.prompt(123,'Вопрос');
  assert.deepEqual(requests,[
    ['setMyCommands',{ scope:{ type:'chat',chat_id:123 },commands:[] }],
    ['sendMessage',{ chat_id:123,text:'Вопрос',reply_markup:{ force_reply:true } }]
  ]);
});

test('Выбор режима сохраняется для ответа голосом после рестарта, посторонний текст не создаёт подписку', async t => {
  const { bot, sent, advance, restart } = fixture(t);
  await bot.accept(message('/watch'));
  assert.deepEqual(sent.at(-1).buttons.flat().map(b=>b.text),['5 мин','10 мин','15 мин','30 мин']);
  await bot.accept(callback(sent.at(-1).buttons[0][1].callback_data));
  const reply_to_message = { message_id:sent.at(-1).id };
  assert.equal(bot.state.recent().length,0);
  const next = restart();
  await next.accept(message('Отдельное сообщение',2));
  assert.equal(next.state.recent()[0].spec.kind,'auto');
  await next.accept(message(undefined,3,{ reply_to_message, voice:{ file_id:'clip',duration:12 } }));
  assert.equal(next.state.recent()[0].spec.kind,'watch');
  assert.equal(next.state.recent()[0].spec.voice.file,'clip');
  assert.equal(next.state.recent()[0].spec.interval,600_000);
  await next.accept(message('/search Другая тема',4,{ reply_to_message }));
  assert.equal(next.state.recent()[0].spec.kind,'search');
  advance(16 * 60_000);
  await next.accept(message('Поздний ответ',5,{ reply_to_message }));
  assert.equal(next.state.recent(true).length,1);
  assert.match(sent.at(-1).body,/ещё раз/);
});

test('Список источников связывает два тезиса с одной страницей и убирает параметры сбоя входа', () => {
  const source = { title:'Журнал', url:'https://example.org/issue?year=1869&code=test&error=cookies_not_supported', quote:sample };
  const report = { question:'Вопрос', summary:'Сводка', gaps:[], queries:[], claims:[
    { ...source, claim:'Тезис А' }, { ...source, claim:'Тезис Б', url:'https://example.org/issue?year=1869' },
    { ...source, claim:'Тезис В', url:'https://example.org/index?code=book' }
  ] };
  for (const full of [true,false]) {
    const text = formatReport(report,full);
    assert.equal(text.match(/example.org\/issue/g).length,1);
    assert.match(text,/\[1\] Тезис А/);
    assert.match(text,/\[1\] Тезис Б/);
    assert.match(text,/\[2\] Тезис В/);
    assert.ok(text.includes('?year=1869'));
    assert.ok(text.includes('?code=book'));
    assert.doesNotMatch(text,/cookies_not_supported|code=test/);
  }
});

test('Polling · повтор пакета, голос, продолжение диалога и отчёт с проверенной цитатой', async t => {
  const { bot, sent, docs, edits, calls, restart } = fixture(t);
  const poll = [];
  const voice = message(undefined, 20, { voice:{ file_id:'token', duration:12 } });
  bot.tg.poll = async offset => { poll.push(offset); return [voice]; };
  const signal = new AbortController().signal;
  await pollBatch(bot,signal);
  const next = restart();
  await pollBatch(next,signal);
  assert.deepEqual(poll,[undefined,21]);
  await next.work();
  await next.deliver();
  assert.equal(next.state.recent().length,1);
  assert.equal(calls[0].input.query,'Голосовой вопрос');
  const reply = sent.at(-1);
  assert.match(reply.body,/Источников · 1/);
  assert.deepEqual(reply.buttons.flat().map(b=>b.text),['Углубить','Оспорить','Полный отчёт','Следить']);
  assert.doesNotMatch(reply.body,/utm_medium/);
  assert.equal(calls.at(-1).input.documents.length,1);
  await next.accept(callback(reply.buttons[1][0].callback_data,100,reply.id));
  assert.equal(docs.length,0);
  assert.equal(edits.at(-1).id,reply.id);
  assert.match(edits.at(-1).body,/https:\/\/example.org\/article/);
  assert.ok(edits.at(-1).body.includes(sample));
  const expanded=edits.at(-1);
  assert.deepEqual(expanded.buttons.map(row=>row.map(b=>b.text)),[['Скачать PDF','Скачать TXT'],['Свернуть']]);
  await next.accept(callback(expanded.buttons[0][1].callback_data,101,reply.id));
  await next.accept(callback(expanded.buttons[1][0].callback_data,102,reply.id));
  assert.equal(edits.at(-1).body,reply.body);
  assert.equal(calls.length,5);
  assert.ok(docs[0].includes(sample));
  await next.accept(message('А когда?', 21, { reply_to_message:{ message_id:reply.id } }));
  await next.work();
  assert.equal(calls[5].input.prior.question,'Голосовой вопрос');
});

test('Углубить · три независимых читателя и арбитр. Повтор после сбоя продолжает с контрольной точки', async t => {
  const env = fixture(t);
  let bot = env.bot;
  const reason = bot.ds.reason;
  let failed = false;
  bot.ds.reason = async (task, ...args) => {
    if (task.includes('методику') && !failed) { failed = true; throw new Error('test'); }
    return reason(task, ...args);
  };
  await bot.accept(message('/research Подготовь отчёт'));
  await bot.work();
  assert.equal(bot.state.recent()[0].state,'ready');
  env.advance(2001);
  bot = env.restart();
  await bot.work();
  assert.equal(bot.state.recent()[0].state,'done');
  assert.equal(env.calls.length,5);
  assert.deepEqual(env.calls.map(c=>c.effort),Array(5).fill('max'));
  for (const { input } of env.calls.slice(1,4)) assert.equal(input.reviews, undefined);
  assert.deepEqual(Object.keys(env.calls.at(-1).input.reviews), ['researcher','skeptic','method']);
});

test('Быстрые команды и мониторинг идут на high, свободное исследование включает трёх рецензентов и max',async t => {
  for (const [command,expected] of [
    ['/chat',['high']], ['/check',['high','high']], ['/search',['high','high']],
    ['/watch',['high','high']], ['',['high','max','max','max','max']]
  ]) {
    const {bot,calls} = fixture(t);
    await bot.accept(message((command+' Выставка').trim()));
    await bot.work();
    assert.deepEqual(calls.map(c=>c.effort),expected,command);
  }
  const {bot,calls} = fixture(t,{mode:'deep'});
  await bot.accept(message(undefined,1,{voice:{file_id:'voice',duration:2}}));
  await bot.work();
  assert.deepEqual(calls.map(c=>c.effort),['high','max','max','max','max']);
  assert.equal(calls.at(-1).input.reviews.skeptic.length,1);
});

test('Углубить и Оспорить используют max от плана до арбитража и исправления цитат',async t => {
  for (const label of ['Углубить','Оспорить']) {
    const options = {};
    const { bot, calls, sent } = fixture(t,options);
    await bot.accept(message('/check Выставка'));
    await bot.work();
    await bot.deliver();
    const report = sent.at(-1);
    const button = report.buttons.flat().find(b=>b.text===label);
    options.forged = true;
    await bot.accept(callback(button.callback_data,2,report.id));
    await bot.work();
    const review = calls.slice(2);
    assert.deepEqual(review.map(c=>c.effort),Array(6).fill('max'),label);
    assert.deepEqual(Object.keys(review[4].input.reviews),['researcher','skeptic','method']);
    assert.match(review[5].task,/Исправь цитаты/);
  }
});

test('Поддельная цитата отклоняется после повторной сверки. Ошибка без содержимого документа', async t => {
  const { bot, sent } = fixture(t, { forged:true });
  await bot.accept(message('/check Выставка'));
  await bot.work();
  await bot.deliver();
  assert.equal(bot.state.recent()[0].state,'failed');
  assert.match(sent.at(-1).body,/проверка цитат/);
  assert.doesNotMatch(sent.at(-1).body,/Придуманная/);
});

test('Код цитаты привязан к документу и точному месту, пропуски нельзя склеить',()=>{
  const documents=[{id:1,text:sample,url:'https://example.org'},
    {id:2,text:sample+'\n[…]\n'+updated,url:'https://example.com',digest:'second'}];
  const verify=fields=>verifyReport({summary:'Ответ',claims:[{claim:'Дата',passage:'D2P2',...fields}],gaps:[]},documents);
  const [claim]=verify({}).claims;
  assert.equal(claim.quote,updated);
  assert.equal(claim.url,documents[1].url);
  assert.equal(claim.digest,'second');
  for (const fields of [{id:1},{quote:sample},{quote:sample+' '+updated},
    {passage:'D2P3'},{passage:'D999P1',id:1,quote:sample}]) {
    assert.throws(()=>verify(fields),ServiceError);
  }
});

test('Арбитр получает нумерованные отрывки, исправляет только по существующим источникам',async t=>{
  const {bot}=fixture(t);
  const reason=bot.ds.reason;
  let attempts=0;
  bot.ds.reason=async (prompt,input,...rest)=>{
    if (!input.reviews) return reason(prompt,input,...rest);
    attempts++;
    assert.equal(input.documents[0].text,'[D1P1] '+sample);
    if (attempts===2) assert.deepEqual(input.correction,[{position:1,claim:'Факт'}]);
    return {summary:'Вывод',claims:[{passage:attempts===1?'D1P2':'D1P1',claim:'Факт'}],gaps:[]};
  };
  await bot.accept(message('Выставка'));
  await bot.work();
  assert.equal(attempts,2);
  assert.equal(bot.state.recent()[0].result.claims[0].quote,sample);
});

test('При неполной сверке остаются оригиналы без непроверенной трактовки и ложной новости',async t=>{
  const {bot}=fixture(t);
  const reason=bot.ds.reason;
  bot.ds.reason=async (prompt,input,...rest)=>{
    if (!input.reviews) return reason(prompt,input,...rest);
    return {summary:'Выдуманный вывод',claims:[{passage:'D1P1',claim:'Выдуманное толкование'},
      {passage:'D1P78',claim:'Выдуманный факт'}],gaps:['Выдуманный пробел'],changed:true,delta:'Выдуманная новость'};
  };
  await bot.accept(message('Выставка'));
  await bot.work();
  const {result}=bot.state.recent()[0];
  assert.equal(result.partial,true);
  assert.equal(result.changed,false);
  assert.equal(result.claims.length,1);
  assert.equal(result.claims[0].quote,sample);
  assert.deepEqual(result.reviews,{});
  assert.doesNotMatch(formatReport(result,true),/Выдуман/);
  assert.match(formatReport(result,true),/Вывод отложен/);
});

test('Слежение хранит версию, не рассылает повторы, учитывает изменение и останавливается по кнопке', async t => {
  const env = fixture(t);
  const { bot, page, sent } = env;
  await bot.accept(message('/watch Выставка'));
  await bot.work();
  await bot.deliver();
  assert.equal(sent.length,2);
  env.advance(1800_000);
  await bot.work();
  await bot.deliver();
  assert.equal(sent.length,2);
  const [job] = bot.state.recent();
  assert.equal(bot.state.latest(job.id),0);
  page.content = updated;
  env.advance(1800_000);
  await bot.work();
  await bot.deliver();
  assert.equal(sent.length,3);
  assert.equal(bot.state.latest(job.id),2);
  assert.equal(bot.state.report(job.id,0).claims[0].quote, sample);
  await bot.accept(callback(sent.at(-1).buttons[1][1].callback_data));
  assert.equal(bot.state.job(job.id).state,'cancelled');
});

test('Необрезанный текст, личный диалог, хранение и удаление истории', async t => {
  const env = fixture(t, { mode:'chat' });
  const secret = 'CANARY_NOT_FOR_DISK_' + 'а'.repeat(3800);
  await env.bot.accept(message(secret));
  await env.bot.work();
  await env.bot.deliver();
  assert.equal(env.calls[0].input.query,secret);
  assert.equal(env.bot.state.recent()[0].result.chat,true);
  const bot = env.restart();
  assert.equal(readFileSync(env.file).includes(Buffer.from('CANARY_NOT_FOR_DISK')),false);
  assert.throws(() => box(key).decode('B',box(key).encode('A','test')));
  await bot.accept(message('/forget ПОДТВЕРЖДАЮ',6));
  assert.equal(bot.state.recent().length,0);
  assert.equal(bot.state.get('owner'),123);
});

test('Канал принимает только явную команду и отдаёт результат в личный чат',async t => {
  const { bot, sent } = fixture(t);
  const channel = (id,text) => ({ update_id:5,channel_post:{ message_id:5,chat:{ id,type:'channel' },text } });
  await bot.accept(channel(-501,'/check Новость'));
  await bot.accept(channel(-500,'Сообщение'));
  await bot.accept(channel(-500,'/watch Подписка'));
  assert.equal(sent.length,0);
  await bot.accept(channel(-500,'/check Новость'));
  assert.equal(sent.length,1);
});

test('Транспорты вызывают только ожидаемые методы и не пишут токен в ошибки',async () => {
  const efforts = [];
  const fetcher = async (url,opt) => {
    assert.equal(opt.redirect,'error');
    if (url.endsWith('getUpdates')) {
      assert.equal(JSON.parse(opt.body).offset,3);
      return Response.json({ ok:true,result:[] });
    }
    if (url.endsWith('chat/completions')) {
      const body = JSON.parse(opt.body);
      assert.equal(body.thinking.type,'enabled');
      efforts.push(body.reasoning_effort);
      assert.equal(body.max_tokens,undefined);
      return Response.json({ choices:[{ finish_reason:'stop', message:{ content:'{"answer":"ok"}' } }] });
    }
    if (url.endsWith('/asr')) {
      assert.equal(opt.body.get('file').type,'audio/ogg');
      return Response.json({ text:'Тест' });
    }
    if (url.endsWith('/search')) {
      assert.equal(JSON.parse(opt.body).need_content,true);
      return Response.json({ results:[] });
    }
    throw new Error(url + ' fake-secret');
  };
  const tg = telegram('fake-secret',fetcher);
  assert.deepEqual(await tg.poll(3),[]);
  await assert.rejects(tg.send(123,'тест'),e => e.permanent && !String(e).includes('fake-secret'));
  const ds = deepseek('fake-secret',fetcher);
  assert.equal((await ds.reason('test',{})).answer,'ok');
  assert.equal((await ds.reason('test',{},undefined,'max')).answer,'ok');
  await assert.rejects(ds.reason('test',{},undefined,'invalid'),TypeError);
  assert.deepEqual(efforts,['high','max']);
  assert.equal(await ds.asr(Buffer.from('ogg')),'Тест');
  assert.deepEqual(await ds.search('тест'),[]);
  await assert.rejects(ds.page('https://example.org'),ServiceError);
});

test('Пустой результат поиска не маскируется под проверенный факт', async t => {
  const { bot, calls, sent } = fixture(t);
  bot.ds.search = async () => [];
  await bot.accept(message('/search Тема'));
  await bot.work();
  await bot.deliver();
  assert.equal(calls.length, 1);
  assert.match(sent.at(-1).body,/Вывод отложен/);
});

test('История удаляется через 30 дней. Активная подписка и привязка сохраняются', async t => {
  const { bot, advance } = fixture(t);
  await bot.accept(message('/check Выставка',22));
  await bot.work();
  await bot.deliver();
  await bot.accept(message('/watch Выставка',23));
  await bot.work();
  advance(31 * 86400_000);
  bot.state.prune();
  assert.deepEqual(bot.state.recent().map(job => job.spec.kind), ['watch']);
  assert.equal(bot.state.get('owner'),123);
});

test('Сетевой сбой отправки оставляет доступную редакцию отчёта, повтор выполняется по команде', async t => {
  const { bot, calls, sent } = fixture(t);
  await bot.accept(message('/check Выставка'));
  await bot.work();
  const send = bot.tg.send;
  bot.tg.send = async () => { throw new ServiceError('Telegram','потеря подтверждения',true); };
  await bot.deliver();
  assert.equal(bot.state.snapshot().deliveries[0].state,'failed');
  bot.tg.send = send;
  await bot.accept(message('/history', 15));
  const retry = sent.at(-1).buttons.flat().find(b => b.text === 'Доставить');
  assert.ok(retry);
  await bot.accept(callback(retry.callback_data));
  await bot.deliver();
  assert.equal(calls.length,2);
  assert.equal(bot.state.snapshot().deliveries.length,0);
});

test('Остановка во время внешнего запроса не выпускает ответ и удаляет промежуточные материалы',async t => {
  const { bot } = fixture(t);
  let release;
  const started = new Promise(resolve => {
    bot.ds.search = async () => new Promise(done => { release = done; resolve(); });
  });
  await bot.accept(message('/check Выставка'));
  const progress = bot.work();
  await started;
  const job = bot.state.recent()[0];
  await bot.accept(message('/stop ' + job.id.slice(0,6),4));
  release([]);
  await progress;
  assert.equal(bot.state.job(job.id).state,'cancelled');
  assert.equal(bot.state.db.selectValue("SELECT count(*) FROM cells WHERE name GLOB 'step/*'"),0);
  assert.equal(bot.state.db.selectValue('SELECT count(*) FROM outbox'),0);
});

test('FFmpeg · реальный Ogg Opus 131 секунду разбивается на две части для ASR',async t => {
  const binary = process.env.RESEARCHER_FFMPEG || 'ffmpeg';
  const audio = spawnSync(binary,['-loglevel','error','-f','lavfi','-i','sine=frequency=300:duration=131',
    '-c:a','libopus','-b:a','16k','-f','ogg','pipe:1'], { maxBuffer:4_000_000 });
  if (audio.error?.code === 'ENOENT' && !process.env.RESEARCHER_FFMPEG) return t.skip('Нет FFmpeg');
  assert.equal(audio.status,0);
  const parts = [];
  for await (const chunk of splitVoice(audio.stdout,131,undefined,binary)) parts.push(chunk);
  assert.equal(parts.length,2);
  for (const part of parts) {
    assert.equal(part.subarray(0,4).toString(),'OggS');
    assert.ok(part.length < 8 * 1024 * 1024);
  }
});

test('Приветствие показывает шесть функций подряд без перечня стека, кнопок и вызова модели',async t => {
  const {bot,sent,calls} = fixture(t);
  await bot.accept(message('/start'));
  assert.equal(sent.at(-1).buttons,undefined);
  assert.equal(calls.length,0);
  const intro = sent.at(-1).body;
  const labels = ['Web Intelligence','Scientific Search','Document Intelligence',
    'Multi-Agent Reasoning','Evidence Verification','Continuous Monitoring'];
  const blocks = intro.split('\n\n');
  assert.equal(blocks.length,5);
  assert.match(blocks[0],/^Ресерчер\nМногоагентная система/);
  assert.match(blocks[1],/Задайте вопрос текстом или голосом.*ссылку, фото или PDF/);
  const [heading,...lines] = blocks[2].split('\n');
  assert.equal(heading,'Исследовательская архитектура');
  assert.deepEqual(lines.map(line=>line.split(' · ')[0]),labels.map(name=>'— '+name));
  assert.match(blocks[3],/^До 32 документов за одно исследование\.\n.*углубить или оспорить.*PDF и TXT/);
  assert.match(blocks[3],/5, 10, 15 или 30 минут.*новых фактах/);
  assert.match(blocks[3],/\/archive/);
  assert.match(blocks[4],/DeepSeek.*Не присылайте конфиденциальные данные/);
  assert.doesNotMatch(intro,/технологический стек|Crawlee|Playwright|Chromium|Readability|Tesseract|PDF\.js|SQLite|AES-256|Landlock|\*\*|\n{3}/i);
  assert.deepEqual(sent.at(-1).entities.map(({type,offset,length}) => {
    assert.equal(type,'bold');
    assert.ok(offset>=0 && length>0);
    return intro.slice(offset,offset+length);
  }),['Ресерчер',heading,...labels,'До 32 документов за одно исследование.']);
});

test('Перезапуск из меню повторяет приветствие без вызова модели, изменения истории и остановки наблюдения',async t=>{
  const {bot,sent,calls}=fixture(t);
  await bot.accept(message('/start'));
  await bot.accept(message('/watch 15 Открытие выставки',2));
  await bot.work();
  await bot.deliver();
  const jobs=bot.state.recent();
  const requests=calls.length;
  assert.equal(jobs[0].state,'ready');
  assert.ok(jobs[0].result);
  const before=sent.length;
  await bot.accept(message('/restart@EditorialResearcherBot',3));
  assert.equal(sent.length,before+1);
  assert.equal(sent.at(-1).body,sent[0].body);
  assert.deepEqual(sent.at(-1).entities,sent[0].entities);
  assert.equal(sent.at(-1).buttons,undefined);
  assert.equal(calls.length,requests);
  assert.deepEqual(bot.state.recent(),jobs);
  assert.equal(bot.state.recent(true).length,1);
});

test('Справка без кнопок, интервал выбирается отдельно',async t => {
  const {bot,sent} = fixture(t);
  await bot.accept(message('/help',2));
  assert.equal(sent.at(-1).buttons,undefined);
  assert.match(sent.at(-1).body,/PDF и TXT/);
  assert.match(sent.at(-1).body,/Не передавайте конфиденциальные данные/);
  await bot.accept(message('/watch 2 минут Новости',3));
  assert.match(sent.at(-1).body,/Выберите/);
  assert.equal(bot.state.recent().length,0);
  await bot.accept(message('/watch 15 Новости',4));
  assert.equal(bot.state.recent()[0].spec.interval,900_000);
  assert.equal(bot.state.recent()[0].spec.query,'Новости');
});

test('Один номер от приёма до отчёта, истории и остановки. Повтор и рестарт сохраняют его',async t => {
  const {bot,sent,edits,restart} = fixture(t);
  const update = message('Проверь новость');
  await bot.accept(update);
  await bot.accept(update);
  assert.equal(sent.length,1);
  assert.equal(sent[0].body,'Запрос № 9001\nИсследую тему. Это займёт время.');
  const next = restart();
  await next.work();
  await next.deliver();
  const report = sent.at(-1);
  assert.match(report.body,/^№ 9001 · /);
  await next.accept(callback(report.buttons[1][0].callback_data,2,report.id));
  assert.match(edits.at(-1).body,/^№ 9001 · Подробно/);
  await next.accept(message('/watch 10 Событие',3));
  assert.equal(sent.at(-1).body,'Запрос № 9002\nСлежу за темой. Интервал — 10 мин.');
  const watch = next.state.recent(true)[0];
  await next.accept(message('/history',4));
  assert.match(sent.at(-1).body,/№ 9002 · ожидает.*\n№ 9001 · готово/);
  await next.accept(message('/stop № 9002',5));
  assert.equal(next.state.job(watch.id).state,'cancelled');
  await next.accept(message('/forget ПОДТВЕРЖДАЮ',6));
  assert.equal(next.state.number(watch.id),undefined);
  await next.accept(message('/search Новости',7));
  assert.match(sent.at(-1).body,/^Запрос № 9003\nИщу источники/);
  await next.accept(message('/stop 9003',8));
  assert.equal(next.state.recent()[0].state,'cancelled');
});

test('Старые задания получают номера по порядку, конфликт со старым префиксом безопасен',t => {
  const {bot,restart} = fixture(t);
  const s = bot.state;
  s.db.exec('DROP TRIGGER number_new_job; DROP TABLE request_numbers');
  const first = '123456' + 'a'.repeat(14), second = 'b'.repeat(20);
  s.create(first,{kind:'check'});
  s.create(second,{kind:'watch'});
  const db = restart().state;
  assert.equal(db.number(first),9001);
  assert.equal(db.number(second),9002);
  assert.equal(db.resolveNumber('123456'),first);
  db.write('UPDATE request_numbers SET seq=? WHERE job=?',123456-9000,second);
  assert.equal(db.resolveNumber('123456'),undefined);
  assert.equal(db.resolveNumber('№ 123456'),second);
  assert.equal(db.resolveNumber(first),first);
});

test('Голосовой ответ получает уведомление только после распознавания нового вопроса',async t => {
  const {bot,sent} = fixture(t);
  await bot.accept(message('/check Выставка'));
  await bot.work();
  await bot.deliver();
  const voice = {voice:{file_id:'voice',duration:1},reply_to_message:{message_id:sent.at(-1).id}};
  const count = sent.length;
  bot.ds.asr = async () => 'Покажи подробнее';
  await bot.accept(message(undefined,2,voice));
  await bot.work();
  assert.equal(sent.length,count);
  bot.ds.asr = async () => 'А в каком году?';
  await bot.accept(message(undefined,3,voice));
  assert.equal(sent.length,count);
  await bot.work();
  assert.equal(sent.length,count+1);
  const number = bot.state.number(bot.state.recent()[0].id);
  assert.equal(sent.at(-1).body,'Запрос № ' + number + '\nИсследую тему. Это займёт время.');
  await bot.deliver();
  assert.ok(sent.at(-1).body.startsWith('№ ' + number + ' · '));
});

test('PDF по кнопке, текстом и голосом выдаёт выбранный выпуск без повторного исследования',async t => {
  const {bot,sent,edits,docs,calls,page,advance} = fixture(t);
  await bot.accept(message('/watch Выставка'));
  await bot.work();
  await bot.deliver();
  const first = sent.at(-1);
  const reply_to_message = {message_id:first.id};
  await bot.accept(callback(first.buttons[1][0].callback_data,2,first.id));
  const key = edits.at(-1).buttons.flat().find(b=>b.text === 'Скачать PDF').callback_data;
  page.content = updated;
  advance(1800_000);
  await bot.work();
  await bot.deliver();
  const second = sent.at(-1);
  const requests = calls.length;
  bot.pdf = async report => Buffer.from(report.claims[0].quote);
  await bot.accept(callback(key,3,second.id));
  await bot.accept(callback(key,4,9999));
  assert.equal(docs.length,0);
  await bot.accept(callback(key,5,first.id));
  await bot.accept(message('Пришли PDF',6,{reply_to_message}));
  bot.ds.asr = async () => 'Скачать ПДФ, пожалуйста.';
  await bot.accept(message(undefined,7,{voice:{file_id:'voice',duration:1},reply_to_message}));
  await bot.work();
  await bot.accept(message('Отправь отчёт в PDF',8,{reply_to_message:{message_id:second.id}}));
  assert.deepEqual(docs.map(b=>b.toString()),[sample,sample,sample,updated]);
  assert.equal(bot.state.recent().length,1);
  assert.equal(calls.length,requests);
  assert.equal(requestedFile('Как устроен формат PDF?'),undefined);
  assert.equal(requestedFile('Пришли TXT!'),'txt');
});

test('Ошибка PDF не раскрывает детали и не мешает скачать TXT. Удаление блокирует выдачу в процессе',async t => {
  const {bot,sent,docs} = fixture(t);
  await bot.accept(message('/check Выставка'));
  await bot.work();
  await bot.deliver();
  const reply_to_message = {message_id:sent.at(-1).id};
  bot.pdf = async () => { throw new Error('PRIVATE'); };
  await bot.accept(message('PDF',2,{reply_to_message}));
  assert.match(sent.at(-1).body,/Скачать TXT/);
  assert.doesNotMatch(sent.at(-1).body,/PRIVATE/);
  await bot.accept(message('Пришли TXT',3,{reply_to_message}));
  assert.ok(docs[0].includes(sample));
  bot.pdf = async () => { bot.state.erase(); return Buffer.from('PRIVATE'); };
  await bot.accept(message('Пришли PDF',4,{reply_to_message}));
  assert.equal(docs.length,1);
});

test('sendDocument сохраняет бинарный PDF, фиксированные имена и TXT по умолчанию',async () => {
  const uploads = [];
  const tg = telegram('dummy',async (url,{body}) => {
    assert.ok(url.endsWith('/sendDocument'));
    assert.equal(body.get('chat_id'),'123');
    const doc = body.get('document');
    uploads.push([doc.name,doc.type,Buffer.from(await doc.arrayBuffer())]);
    return Response.json({ok:true,result:true});
  });
  const bytes = Buffer.from([37,80,68,70,45,0,255,128]);
  await tg.document(123,bytes,'pdf');
  await tg.document(123,sample);
  assert.deepEqual(uploads,[
    ['research.pdf','application/pdf',bytes],
    ['research.txt','text/plain;charset=utf-8',Buffer.from(sample)]
  ]);
});

test('Один выпуск можно развернуть, свернуть голосом, вернуть из истории и читать после перезапуска',async t => {
  const {bot,sent,edits,calls,docs,restart} = fixture(t);
  await bot.accept(message('/research Вопрос'));
  await bot.work();
  await bot.deliver();
  const original = sent.at(-1);
  const reply_to_message = {message_id:original.id};
  const requests = calls.length;
  const next = restart();
  await next.accept(message('Покажи подробнее!',2,{reply_to_message}));
  assert.match(edits.at(-1).body,/Критика/);
  assert.match(edits.at(-1).body,/Методология/);
  next.ds.asr = async () => 'Сверни отчёт.';
  await next.accept(message(undefined,3,{voice:{file_id:'voice',duration:1},reply_to_message}));
  await next.work();
  assert.equal(edits.at(-1).id,original.id);
  assert.equal(edits.at(-1).body,original.body);
  assert.equal(next.state.recent().length,1);
  assert.equal(sent.length,2);
  assert.equal(calls.length,requests);
  assert.equal(docs.length,0);
  await next.accept(message('/history',4));
  const history = sent.at(-1);
  await next.accept(callback(history.buttons[0][0].callback_data,5,history.id));
  assert.equal(edits.at(-1).body,original.body);
  await next.accept(callback(edits.at(-1).buttons.at(-1)[0].callback_data,6,history.id));
  assert.equal(edits.at(-1).body,history.body);
  assert.equal(edits.at(-1).id,history.id);
  assert.equal(requestedPage('Подробнее об этой статье'),undefined);
  assert.equal(requestedPage('Дальше',1),2);
});

test('Длинный отчёт сохраняет абзацы, эмодзи и последнюю страницу без обрезки',() => {
  const long = 'а'.repeat(3199) + '🐺' + ' Следующий абзац.\n\n'.repeat(275) + 'Финал';
  const pieces = pages(long);
  assert.equal(pieces.join(''),long);
  assert.ok(pieces.every(s => s.length <= 3200 && s.isWellFormed()));
  const meta = {id:'a'.repeat(20),version:999999999};
  const report = {chat:true,summary:long};
  assert.ok(reading(report,meta).text.length<930);
  const count = pages(formatReport(report,true)).length;
  for (let page=1; page<=count; page++) {
    const view=reading(report,{...meta,page});
    assert.ok(view.text.length<=4096 && view.text.isWellFormed());
    assert.ok(view.buttons.flat().every(b=>Buffer.byteLength(b.callback_data)<=64));
    if (page === count) assert.match(view.text,/Финал$/);
  }
  assert.equal(reading(report,{...meta,page:count+1}),undefined);
});

test('Интервалы 5, 10, 15 и 30 минут. Первая проверка по сроку, нет дубликатов, чтение строго по версии',async t => {
  for (const minutes of [5,10,15,30]) {
    const {bot,sent,edits,calls,advance,page,restart} = fixture(t);
    await bot.accept(message('/check Выставка'));
    await bot.work();
    await bot.deliver();
    const original = sent.at(-1);
    const count = calls.length;
    await bot.accept(callback(original.buttons[1][1].callback_data,2,original.id));
    const picker = edits.at(-1);
    assert.equal(picker.id,original.id);
    assert.equal(bot.state.recent(true).length,0);
    const start = picker.buttons.flat().find(b=>b.text===minutes+' мин').callback_data;
    await bot.accept(callback(start,3,original.id));
    await bot.accept(callback(start,4,original.id));
    assert.equal(bot.state.recent(true).length,1);
    const job=bot.state.recent(true)[0];
    assert.equal(job.spec.interval,minutes*60_000);
    assert.equal(job.result.claims[0].quote,sample);
    const next = restart();
    advance(minutes*60_000-1);
    await next.work();
    assert.equal(calls.length,count);
    page.content=updated;
    advance(1);
    await next.work();
    await next.deliver();
    const revision=sent.at(-1);
    assert.equal(next.state.latest(job.id),1);
    await next.accept(callback(revision.buttons[1][0].callback_data,5,revision.id));
    assert.ok(edits.at(-1).body.includes(updated));
    await next.accept(callback(original.buttons[1][0].callback_data,6,original.id));
    assert.ok(edits.at(-1).body.includes(sample));
    const n=edits.length;
    await next.accept(callback(revision.buttons[1][0].callback_data,7,original.id));
    assert.equal(edits.length,n);
  }
});

test('Telegram редактирует сообщение по id, повторное нажатие без изменений допустимо',async () => {
  const buttons = [[{text:'Свернуть',callback_data:'test'}]];
  const tg = telegram('dummy',async (url,options) => {
    assert.ok(url.endsWith('/editMessageText'));
    assert.deepEqual(JSON.parse(options.body),{chat_id:123,message_id:7,text:'Подробнее',
      link_preview_options:{is_disabled:true},reply_markup:{inline_keyboard:buttons}});
    return Response.json({ok:false,description:'Bad Request: message is not modified'},{status:400});
  });
  assert.equal(await tg.edit(123,7,'Подробнее',buttons),true);
});

const photo = [{file_id:'telegram-large',width:1200,height:800},{file_id:'telegram-small',width:100,height:75}];
const caption = 'найди первоисточник фото';
const archiveUrl = 'https://example.net/archive';
const inspection = { text:'Надпись на фасаде музея', searched:true, matches:[
  {url:archiveUrl+'?utm_source=feed',title:'Коллекция'},{url:archiveUrl},{url:'http://127.0.0.1/x'}
], pages:[] };

test('Фото с подписью проходит от Telegram до сверки и экспорта. Первая версия без мнимых изменений',async t => {
  const {bot,sent,calls,file,restart} = fixture(t,{mode:'chat'});
  await bot.accept(message(undefined,1,{caption,photo}));
  assert.match(sent[0].body,/Проверяю снимок/);
  const next = restart();
  next.tg.download = async id => { assert.equal(id,'telegram-large'); return Buffer.from('mock'); };
  next.ds.inspect = async (q,b,signal,web) => {
    assert.equal(q,caption); assert.equal(b.toString(),'mock'); assert.equal(web,true);
    return inspection;
  };
  next.ds.page = async url => { assert.equal(url,archiveUrl); return {content:sample}; };
  await next.work();
  await next.deliver();
  const report = next.state.recent()[0].result;
  assert.equal(report.question,caption);
  assert.equal(report.claims[0].url,archiveUrl);
  assert.equal(report.delta,'');
  assert.match(sent.at(-1).body,/Поиск по снимку.*1/);
  assert.doesNotMatch(sent.at(-1).body,/Что изменилось/);
  assert.match(formatReport(report,true),/Страницы для визуальной сверки/);
  assert.equal(calls[0].input.visual.text,inspection.text);
  assert.equal(calls.length,5);
  assert.doesNotMatch(JSON.stringify({report,calls}),/telegram-large|127\.0\.0\.1/);
  assert.equal(readFileSync(file).includes(Buffer.from('telegram-large')),false);
  await next.accept(callback(sent.at(-1).buttons[0][0].callback_data,100,sent.at(-1).id));
  assert.equal(next.state.recent()[0].spec.photo.file,'telegram-large');
});

test('Запрос без снимка, затем ответ изображением. Голос без объекта не запускает веб-поиск',async t => {
  const {bot,calls,sent} = fixture(t);
  await bot.accept(message(caption));
  assert.match(sent.at(-1).body,/Пришлите сам снимок/);
  assert.equal(bot.state.recent().length,0);
  bot.ds.asr = async () => 'Кто автор этой фотографии?';
  await bot.accept(message(undefined,2,{voice:{file_id:'ask',duration:2}}));
  await bot.work(); await bot.deliver();
  assert.match(sent.at(-1).body,/Пришлите фото/);
  assert.equal(calls.length,0);
  await bot.accept(message(undefined,3,{reply_to_message:{message_id:sent[0].id},document:{
    file_id:'original.png',mime_type:'image/png'
  }}));
  assert.equal(bot.state.recent()[0].spec.query,caption);
  assert.equal(bot.state.recent()[0].spec.photo.file,'original.png');
  await bot.accept(message('Как найти первоисточник фото?',4));
  assert.equal(bot.state.recent()[0].spec.photo,undefined);
});

test('Фото отдельно привязывается к вопросу в течение пяти минут или явно через ответ. Чужой снимок не подставляется',async t => {
  const {bot,sent,advance} = fixture(t);
  await bot.accept(message(undefined,1,{photo}));
  assert.match(sent.at(-1).body,/Что проверить/);
  await bot.accept(message(caption,2));
  assert.equal(bot.state.recent()[0].spec.photo.file,'telegram-large');
  await bot.accept(message(undefined,3,{photo}));
  advance(301_000);
  await bot.accept(message(caption,4));
  assert.match(sent.at(-1).body,/Пришлите сам/);
  const replied = message(undefined,3,{photo}).message;
  await bot.accept(message(caption,5,{reply_to_message:{...replied,chat:{id:99}}}));
  assert.match(sent.at(-1).body,/Пришлите сам/);
  await bot.accept(message(caption,6,{reply_to_message:replied}));
  assert.equal(bot.state.recent()[0].spec.photo.file,'telegram-large');
  await bot.accept(message(undefined,7,{caption:'/forget ПОДТВЕРЖДАЮ',photo}));
  assert.equal(bot.state.recent().length,2);
  await bot.accept(message(undefined,8,{caption,document:{file_id:'big',mime_type:'image/jpeg',file_size:21*1024*1024}}));
  assert.match(sent.at(-1).body,/20 МБ/);
  assert.equal(bot.state.recent().length,2);
});

test('Не выдаёт описание или результат визуального поиска за проверенный источник',async t => {
  for (const searched of [true,false]) {
    const {bot,sent} = fixture(t);
    bot.ds.inspect = async () => ({ ...inspection,searched });
    bot.ds.page = async () => { throw new ServiceError('DeepSeek',404,true); };
    bot.ds.search = async () => [];
    await bot.accept(message(undefined,1,{caption,photo}));
    await bot.work(); await bot.deliver();
    const report = bot.state.recent()[0].result;
    assert.deepEqual(report.claims,[]);
    assert.doesNotMatch(sent.at(-1).body,/Источников ·/);
    if (!searched) assert.match(sent.at(-1).body,/по самому снимку не выполнен/);
    else assert.ok(formatReport(report,true).includes(archiveUrl));
  }
});

test('DeepSeek получает байты, серверные результаты и текст не смешиваются. /chat обходится без сети поиска',async () => {
  const bytes = Buffer.from('89504e470d0a1a0a0000000d','hex');
  let web = true;
  const ds = deepseek('test',async (_url,{body}) => {
    const input = JSON.parse(body);
    const [q,image] = input.messages[1].content;
    assert.equal(q.text,caption);
    assert.equal(image.image_url.url,'data:image/png;base64,' + bytes.toString('base64'));
    assert.equal(input.response_format,undefined);
    assert.deepEqual(input.tools,web ? [{type:'deepseek_web_search'}] : undefined);
    assert.equal(input.reasoning_effort,web?'max':'high');
    const call = (kind,status,url) => ({type:'deepseek_web_search',kind,status,sources:[
      {url,title:'Страница',snippet:'not evidence',image_url:'not the page'}
    ]});
    return Response.json({choices:[{finish_reason:'stop',message:{content:'Описание',server_tool_calls:web ? [
      {reasoning_content:'private',calls:[call('deep_image_search','completed',archiveUrl),
        call('image_search','failed','ignore'),call('deep_search','completed','https://example.org/')]}
    ]:[]}}]});
  });
  const result = await ds.inspect(caption,bytes);
  assert.equal(result.searched,true);
  assert.equal(result.matches.length,1);
  assert.equal(result.matches[0].url,archiveUrl);
  assert.equal(result.pages.length,1);
  assert.doesNotMatch(JSON.stringify(result),/ignore|private|not evidence|not the page/);
  web = false;
  assert.equal((await ds.inspect(caption,bytes,undefined,false)).searched,false);
  await assert.rejects(ds.inspect(caption,Buffer.from('<html>broken</html>')),ServiceError);
});

test('Рецензенты могут расширить поиск. Цитата после 9000 символов проходит, склейка фрагментов отклоняется',async t => {
  const {bot,calls} = fixture(t);
  const searched = [];
  const original = bot.ds.reason;
  const quote = 'Дневник экспедиции опровергает датировку.';
  bot.ds.reason = async (task,input,...args) => {
    if (task.includes('план проверки')) return { question:input.query, mode:'check',
      queries:['основа','архив','сравнение','версии','история','анализ'] };
    if (task.includes('опровержения')) return {notes:['Искать дневник'],followUp:'дневник экспедиции'};
    if (input.reviews) {
      assert.equal(input.documents.length,2);
      assert.ok(input.documents[1].text.includes(quote));
      return { summary:'Появилось возражение',claims:[{id:2,quote,claim:'Спорная дата'}],gaps:[] };
    }
    return original(task,input,...args);
  };
  bot.ds.search = async (q,sig,count) => {
    assert.equal(count,12); searched.push(q);
    return q.includes('дневник') ? [{url:archiveUrl,content:'Пример '.repeat(4000)+quote}]
      : [{url:'https://example.org/'+q,content:sample}];
  };
  await bot.accept(message('Проверь датировку'));
  await bot.work();
  assert.equal(searched.length,7);
  assert.equal(calls[0].input.documents.length,1);
  assert.equal(bot.state.recent()[0].result.claims[0].quote,quote);
  assert.throws(() => verifyReport({summary:'Ответ',claims:[{id:1,quote:'древняя […] летопись',claim:'Версия'}],
    gaps:[]},[{id:1,text:'древняя\n[…]\nлетопись'}]),ServiceError);
});

test('При наблюдении обновляются страницы, сам снимок повторно не передаётся', async t => {
  const {bot,advance,sent} = fixture(t);
  let downloads = 0;
  bot.tg.download = async () => { downloads++; return Buffer.from('mock'); };
  bot.ds.inspect = async () => ({text:'Выставка',searched:true,matches:[],pages:[]});
  await bot.accept(message(undefined,1,{caption:'/watch 5 '+caption,photo}));
  await bot.work(); await bot.deliver();
  advance(300_001);
  await bot.work(); await bot.deliver();
  assert.equal(downloads,1);
  assert.equal(sent.length,2);
  assert.equal(bot.state.recent()[0].cursor,2);
});

test('Отмена загрузки снимка не оставляет задачи поиска и не отправляет файл в модель',async t => {
  const {bot,calls} = fixture(t);
  let unblock, inspected = false;
  const started = new Promise(resolve => {
    bot.tg.download = () => new Promise(done => { unblock=done; resolve(); });
  });
  bot.ds.inspect = async () => { inspected=true; };
  await bot.accept(message(undefined,1,{caption,photo}));
  const work = bot.work();
  await started;
  await bot.accept(message('/stop 9001',2));
  unblock(Buffer.from('mock'));
  await work;
  assert.equal(inspected,false);
  assert.equal(calls.length,0);
  assert.equal(bot.state.recent()[0].state,'cancelled');
});

test('Прямая подписка читает ленту даже без изменений, но не повторяет платный запрос',async t=>{
  const {bot,advance,calls,sent,page}=fixture(t);
  const url='https://example.net/feed.xml';
  let reads=0;
  bot.ds.search=bot.ds.page=async()=>{ throw Error('unexpected search'); };
  bot.collector={harvest:async options=>{
    assert.deepEqual(options.urls,[url]);
    assert.ok(options.watch);
    reads++;
    return [{url,title:'Культура',content:page.content,via:'RSS / Atom'}];
  }};
  await bot.accept(message('/watch 5 '+url));
  await bot.work();
  await bot.deliver();
  assert.equal(calls.length,1);
  assert.match(sent.at(-1).body,/Предварительная/);
  const first=sent.length;
  advance(300001);
  await bot.work();
  await bot.deliver();
  assert.equal(reads,2);
  assert.equal(calls.length,1);
  assert.equal(sent.length,first);
  page.content=updated;
  advance(300001);
  await bot.work();
  await bot.deliver();
  assert.equal(calls.length,2);
  assert.equal(sent.length,first+1);
});

test('Архив содержит только зашифрованные фрагменты, переживает рестарт и очищается по /forget',async t=>{
  const {bot,sent,calls,restart}=fixture(t);
  await bot.accept(message('Выставка'));
  await bot.work();
  const rows=bot.state.db.selectObjects('SELECT * FROM library');
  assert.equal(rows.length,1);
  assert.ok(!JSON.stringify(rows).includes('выставочный'));
  const billed=calls.length;
  const next=restart();
  await next.accept(message('/archive выставоч',2));
  assert.match(sent.at(-1).body,/выставочный зал/);
  assert.equal(billed,calls.length);
  await next.accept(message('/forget ПОДТВЕРЖДАЮ',3));
  await next.accept(message('/archive выставоч',4));
  assert.match(sent.at(-1).body,/совпадений нет/);
});

test('PDF с подписью проходит сверку цитат, файл исключён из веб-архива', async t=>{
  const {bot,calls}=fixture(t);
  bot.ds.search=async()=>[];
  bot.collector={harvest:async()=>[],extract:async(bytes,op)=>{
    assert.equal(op,'pdf');
    return {content:'[стр. 1 · OCR] '+sample,via:'PDF + OCR'};
  }};
  await bot.accept(message(undefined,1,{caption:'Проверь отчёт',document:{file_id:'my-doc',mime_type:'application/pdf'}}));
  await bot.work();
  const report=bot.state.recent()[0].result;
  assert.equal(calls.at(-1).input.documents[0].upload,true);
  assert.ok(report?.claims[0].upload);
  const txt=formatReport(report,true);
  assert.match(txt,/SHA-256 файла · [a-f0-9]{64}/);
  assert.doesNotMatch(txt,/attachment:|my-doc/);
  assert.equal(bot.state.db.selectObjects('SELECT * FROM library').length,0);
});

test('Похожие публикации отмечаются, общие короткие фразы не делают тексты копиями',async()=>{
  const {compareDocuments}=await import('../bot/sources.mjs');
  const text=Array.from({length:80},(_,i)=>'слово'+i).join(' ');
  assert.deepEqual(compareDocuments([{id:1,text},{id:2,text:text+' в конце'},
    {id:3,text:text.slice(0,40)},{id:4,text:text.replaceAll('слово','пример')}]),[[1,2]]);
});

test('О возможностях отвечает сама модель, один раз и без поискового отчёта', async t=>{
  const {bot,sent,calls}=fixture(t,{mode:'chat'});
  bot.collector={harvest:async()=>assert.fail('unexpected crawl')};
  bot.ds.search=async()=>assert.fail('unexpected search');
  const questions=['что ты умеешь?', 'Есть ли у тебя доступ к интернету?', 'А ты можешь искать в интернете?',
    'Привет, что ты можешь делать?', '/chat Какие у тебя возможности?', 'У тебя есть интернет?', 'Ты всё умеешь?'];
  for(const [i,q] of questions.entries()) {
    await bot.accept(message(q,i+1));
    await bot.accept(message(q,i+1));
    assert.equal(sent.length,i);
    await bot.work();
    await bot.deliver();
    assert.equal(sent.length,i+1);
    assert.equal(calls.length,i+1);
    assert.equal(calls[i].input.query,q.replace(/^\/chat /,''));
    assert.match(calls[i].task,/отдельный поисковый модуль/);
    assert.match(calls[i].task,/Читаешь PDF и сканы/);
    assert.match(sent.at(-1).body,/интернет/i.test(q) ? /свежие данные/ : /превратить ваши заметки/);
    assert.doesNotMatch(sent.at(-1).body,/волки|ракет|\/watch|Исследую тему|веб-проверки/);
    assert.equal(sent.at(-1).buttons,undefined);
  }
  assert.equal(bot.state.recent().length,0);
});

test('Сбой модели или ложное обещание не возвращают старую справку и не запускают повторный запрос',async t=>{
  for(const answer of ['Я умею всё!', 'У меня нет доступа в интернет.', 'Команды /watch и /chat.',
    'У бота есть отдельный поисковый модуль.', 'Да, я могу абсолютно всё.', null]) {
    const {bot,sent}=fixture(t);
    let attempts=0;
    bot.ds.reason=async prompt=>{
      attempts++;
      assert.doesNotMatch(prompt,/Читаешь PDF и сканы/);
      if(!answer) throw new ServiceError('DeepSeek',503);
      return {answer};
    };
    await bot.accept(message('Есть ли у тебя интернет?'));
    await bot.work();
    await bot.deliver();
    assert.equal(attempts,1);
    assert.match(sent.at(-1).body,/^Да, я могу искать в интернете/);
    assert.equal(bot.state.recent().length,0);
  }
});

test('Ответ на голосовой вопрос о функциях сохраняется до доставки при перезапуске',async t=>{
  const {bot,sent,calls,restart}=fixture(t);
  bot.ds.asr=async()=>'Что ты умеешь?';
  await bot.accept(message(undefined,1,{voice:{file_id:'voice',duration:1}}));
  await bot.work();
  const next=restart();
  await next.deliver();
  assert.match(sent.at(-1).body,/превратить ваши заметки/);
  assert.equal(sent.at(-1).buttons,undefined);
  assert.equal(calls.length,1);
  assert.equal(calls[0].input.query,'Что ты умеешь?');
  assert.equal(next.state.recent().length,0);
});

test('Просьба найти новость доходит до веб-поиска даже при ошибке классификации',async t=>{
  for(const [mode,q] of [['chat','Что ты умеешь? Найди последние новости о музее.'],
    ['about','Проверь дату открытия музея'],['chat','Какие свежие новости о выставке?'],
    ['about','Можешь ли ты найти первоисточник заявления музея?']]) {
    const {bot}=fixture(t,{mode});
    await bot.accept(message(q));
    await bot.work();
    const result=bot.state.recent()[0].result;
    assert.equal(result.queries.length,1);
    assert.equal(result.claims[0].quote,sample);
    assert.ok(result.reviews.skeptic);
  }
});

test('На уточнение о функциях отвечает планировщик, явный /chat остаётся без поиска',async t=>{
  const about='Да, могу подготовить вопросы для интервью с учёным.';
  const {bot,calls,sent}=fixture(t,{mode:'about',about});
  await bot.accept(message('А с подготовкой интервью с учёным поможешь?'));
  await bot.work();
  await bot.deliver();
  assert.equal(calls.length,1);
  assert.equal(sent.at(-1).body,about);
  assert.equal(sent.at(-1).buttons,undefined);
  await bot.accept(message('/chat Обсудим последние новости',2));
  await bot.work();
  await bot.deliver();
  assert.equal(calls.length,2);
  assert.match(calls[1].task,/отдельный поисковый модуль/);
  assert.match(sent.at(-1).body,/Диалог без веб-проверки/);
});

test('Прямая просьба о редактуре получает результат работы, без справки и поиска',async t=>{
  const {bot,sent,calls}=fixture(t,{mode:'chat'});
  const query='Можешь сократить заголовок «Состоялось торжественное открытие музея»?';
  const reason=bot.ds.reason;
  bot.ds.reason=async (task,input,...args)=>{
    if(task.includes('план проверки')) return reason(task,input,...args);
    assert.match(task,/Выполни задачу/);
    assert.equal(input.query,query);
    return {answer:'Музей открылся'};
  };
  bot.ds.search=async()=>assert.fail('unexpected search');
  await bot.accept(message(query));
  await bot.work();
  await bot.deliver();
  assert.match(calls[0].task,/редактуры/);
  assert.match(sent.at(-1).body,/Музей открылся/);
});

test('Развёрнутое объяснение стека использует активные инструменты и сохраняет абзацы',async t=>{
  const {bot,sent}=fixture(t);
  bot.collector={};
  const text='Научная проверка\n\n'+('Проверяю библиографию, возражения и цитаты.\n'.repeat(12))+'Crossref и OpenAlex';
  bot.ds.reason=async (prompt,input)=>{
    assert.match(prompt,/Crawlee.*Playwright/);
    assert.match(prompt,/Crossref и OpenAlex/);
    assert.match(prompt,/Tesseract OCR/);
    assert.match(prompt,/SHA-256/);
    assert.match(prompt,/критик и методолог/);
    assert.match(prompt,/SQLite FTS5/);
    assert.match(prompt,/Следи каждые 15 минут/);
    assert.doesNotMatch(prompt,/260 знаков/);
    return {answer:text};
  };
  await bot.accept(message('Покажи весь свой стек'));
  await bot.work();
  await bot.deliver();
  assert.equal(sent.length,1);
  assert.equal(sent[0].body,text);
});

test('Самостоятельные действия привязаны к доставленной версии после рестарта без нового поиска',async t=>{
  const f=fixture(t);
  await f.bot.accept(message('Проверь открытие музея'));
  await f.bot.work();
  await f.bot.deliver();
  const count=f.calls.length;
  const bot=f.restart();
  bot.pdf=async report=>Buffer.from(report.question);
  await bot.accept(message('А теперь сделай PDF',2));
  assert.equal(f.docs[0].toString(),'Проверь открытие музея');
  await bot.accept(message('Покажи источники',3));
  assert.match(f.sent.at(-1).body,/https:\/\/example.org\/article/);
  assert.ok(f.sent.at(-1).body.includes(sample));
  await bot.accept(message('Как ты это проверил?',4));
  assert.match(f.sent.at(-1).body,/Исключено повторов — 1/);
  assert.match(f.sent.at(-1).body,/критик и методолог/);
  await bot.accept(message('Что дальше?',5));
  assert.match(f.sent.at(-1).body,/Оспорь вывод/);
  await bot.accept(message('Покажи полный отчёт',6));
  assert.match(f.sent.at(-1).body,/Основания/);
  await bot.accept(message('Найди в моём архиве: выставочный',7));
  assert.match(f.sent.at(-1).body,/выставочный зал/);
  assert.equal(count,f.calls.length);
  f.advance(3600_001);
  await bot.accept(message('Пришли TXT',8));
  assert.match(f.sent.at(-1).body,/history/);
  assert.equal(f.docs.length,1);
  await bot.accept(message('Пришли TXT',9,{reply_to_message:{message_id:f.sent[1].id}}));
  assert.equal(f.docs.length,2);
  assert.ok(f.docs[1].includes(sample));
  await bot.accept(message('/forget ПОДТВЕРЖДАЮ',10));
  await bot.accept(message('Пришли TXT',11));
  assert.equal(f.docs.length,2);
});

test('Уточнение, критика и научный поиск работают с предыдущей темой и не переносят её в новый вопрос',async t=>{
  const {bot,calls,sent}=fixture(t);
  const runs=[];
  bot.collector={harvest:async options=>{runs.push(options);return [];}};
  for (const [i,q] of ['Открытие музея','Оспорь свой вывод','Найди научные статьи','А теперь объясни это проще','Расписание поездов'].entries()) {
    await bot.accept(message(q,i+1));
    await bot.work();
    await bot.deliver();
    if (i===1) {
      assert.equal(calls.at(-1).input.prior.question,'Открытие музея');
      assert.match(calls.at(-1).input.goal,/возражения/);
    }
    if (i===2) {
      assert.equal(runs.at(-1).academic,'проверить');
      assert.match(calls.at(-1).input.goal,/дизайн/);
      assert.deepEqual(bot.state.recent()[0].result.discovery.requested,['Crossref','OpenAlex']);
    }
    if (i===3) assert.equal(calls.at(-1).input.prior.question,'Открытие музея');
  }
  assert.equal(calls.at(-1).input.prior,undefined);
  assert.match(sent.at(-1).body,/Расписание поездов/);
});

test('Следить по тексту можно с интервалом или через выбор. Просмотр не оформляет лишнюю подписку',async t=>{
  const {bot,calls,sent,advance}=fixture(t);
  await bot.accept(message('Когда открывается музей?'));
  await bot.work();
  await bot.deliver();
  const count=calls.length;
  await bot.accept(message('Следи за этой темой каждые 15 минут',2));
  await bot.accept(message('Следи каждые пятнадцать минут',3));
  assert.equal(bot.state.recent(true).length,1);
  const job=bot.state.recent(true)[0];
  assert.equal(job.spec.query,'Когда открывается музей?');
  assert.equal(job.spec.interval,900000);
  assert.ok(job.result.claims.length);
  advance(899999);
  await bot.work();
  assert.equal(calls.length,count);
  await bot.accept(message('Останови наблюдение № '+bot.state.number(job.id),4));
  assert.equal(bot.state.recent(true).length,0);
  await bot.accept(message('Следи за новостями о космосе',5));
  const picker=sent.at(-1);
  assert.equal(bot.state.recent(true).length,0);
  await bot.accept(callback(picker.buttons[0][1].callback_data,6,picker.id));
  const watch=bot.state.recent(true)[0];
  assert.equal(watch.spec.interval,600000);
  assert.match(watch.spec.query,/космос/);
  await bot.accept(message('Следи за другой темой каждые 2 минуты',7));
  assert.equal(bot.state.recent(true).length,1);
  assert.match(sent.at(-1).body,/интервал/);
});

test('Голосом без Reply можно получить TXT и поставить наблюдение ровно один раз',async t=>{
  const {bot,calls,docs,advance,restart}=fixture(t);
  await bot.accept(message('/check Выставка'));
  await bot.work();
  await bot.deliver();
  const voice={file_id:'voice',duration:1};
  const count=calls.length;
  bot.ds.asr=async()=>'Пришли TXT.';
  await bot.accept(message(undefined,2,{voice}));
  await bot.work();
  assert.equal(docs.length,1);
  assert.ok(docs[0].includes(sample));
  bot.ds.asr=async()=>'Следи каждые десять минут.';
  const update=message(undefined,3,{voice});
  await bot.accept(update);
  await bot.work();
  const next=restart();
  await next.accept(update);
  assert.equal(next.state.recent(true).length,1);
  const watch=next.state.recent(true)[0];
  assert.equal(watch.spec.interval,600000);
  assert.equal(watch.spec.query,'Выставка');
  assert.equal(watch.spec.voice,undefined);
  assert.equal(calls.length,count);
  advance(600001);
  await next.work();
  assert.ok(calls.length>count);
});

test('Глубокая проверка и доставка PDF — одна команда, отправка из сохранённой версии',async t=>{
  const f=fixture(t);
  await f.bot.accept(message('Проверь открытие выставки и пришли PDF'));
  await f.bot.work();
  const next=f.restart();
  next.pdf=async report=>Buffer.from(report.question);
  await next.deliver();
  assert.match(f.sent.at(-1).body,/Предварительная/);
  await next.deliver();
  await next.deliver();
  assert.equal(f.docs.length,1);
  assert.equal(f.docs[0].toString(),'Проверь открытие выставки');
  assert.equal(f.calls.length,5);
});

test('Оспаривание с экспортом использует исходный запрос и PDF новой версии',async t=>{
  const {bot,docs,calls}=fixture(t);
  bot.pdf=async report=>Buffer.from(report.claims[0].quote);
  await bot.accept(message('Выставка'));
  await bot.work();
  await bot.deliver();
  await bot.accept(message('Оспорь вывод и пришли PDF',2));
  await bot.work();
  await bot.deliver();
  await bot.deliver();
  assert.equal(calls.at(-1).input.query,'Выставка');
  assert.match(calls.at(-1).input.goal,/возражения/);
  assert.equal(docs[0].toString(),sample);
  assert.equal(bot.state.recent()[0].result.requestedFile,'pdf');
  assert.equal(bot.state.recent()[1].result.requestedFile,undefined);
});

test('Профиль без отчёта, новая тема и неоднозначное расписание не запускают наблюдение',async t=>{
  const {bot,sent,calls}=fixture(t);
  await bot.accept(message('Что ты можешь запустить дальше?'));
  assert.match(sent.at(-1).body,/Найди научные статьи/);
  assert.doesNotMatch(sent.at(-1).body,/Crawlee|OpenAlex|Tesseract/);
  await bot.accept(message('Тема выставки',2));
  await bot.work();
  await bot.deliver();
  await bot.accept(message('А теперь расскажи о поездах',3));
  await bot.work();
  await bot.deliver();
  assert.equal(calls.at(-1).input.prior,undefined);
  await bot.accept(message('Следи за этой темой каждые 10 минут или каждые 15 минут',4));
  assert.match(sent.at(-1).body,/интервал/);
  await bot.accept(message('Бро, можешь следить за этой темой каждые 10 минут?',5));
  await bot.work();
  await bot.deliver();
  assert.equal(bot.state.recent(true).length,0);
});

test('Планировщик выбирает каталоги и просмотр, не может запускать подписку или экспорт',async t=>{
  const {bot,docs,sent}=fixture(t);
  let sources;
  bot.collector={harvest:async options=>{sources=options;return [];}};
  const reason=bot.ds.reason;
  let plan={mode:'deep',question:'Проверка',tools:['science','wayback','watch','pdf'],academic:'museum studies',queries:['museum']};
  bot.ds.reason=async (task,...args)=>task.includes('план проверки')?plan:reason(task,...args);
  await bot.accept(message('/search Открытие выставки'));
  await bot.work();
  await bot.deliver();
  assert.equal(sources.academic,'museum studies');
  assert.equal(sources.archive,true);
  plan={mode:'report',read:'sources'};
  await bot.accept(message('На какие материалы ты опирался?',2));
  await bot.work();
  await bot.deliver();
  assert.ok(sent.at(-1).body.includes(sample));
  plan={mode:'report',read:'pdf',watch:true,queries:['новости']};
  await bot.accept(message('Можно ли отслеживать события?',3));
  await bot.work();
  await bot.deliver();
  assert.equal(bot.state.recent(true).length,0);
  assert.equal(docs.length,0);
});
